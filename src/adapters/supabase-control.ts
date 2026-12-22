import "server-only";

import { z } from "zod";
import type { ControlPlane, LiquidationResult } from "../lib/ports";
import { safeErrorMessage } from "../lib/errors";
import { createAdminSupabaseClient } from "../lib/supabase/admin";
import { AgentControlRowSchema, parseRow } from "../lib/supabase/schema";
import type { AgentControlRow } from "../lib/supabase/schema";

type AdminClient = ReturnType<typeof createAdminSupabaseClient>;

/**
 * ===========================================================================
 * PERSISTED CONTROL PLANE (kill switch) -- Supabase `agent_control`
 * ===========================================================================
 *
 * Replaces Step 1's EnvControlPlane. The dashboard and the cron worker now
 * share ONE source of truth, so pressing the red button in the browser really
 * does stop the next scheduled cycle.
 *
 * FAIL-CLOSED CONTRACT: `isHalted()` throws on ANY error (DB down, missing
 * singleton row, malformed data). The worker's `readHalted()` catches that and
 * returns `true`, i.e. "unknown => halted". There is deliberately no
 * `catch { return false }` anywhere in this file.
 *
 * Writes use the SERVICE ROLE client (server-only). RLS grants the browser
 * SELECT only, so the anon key cannot disarm the agent.
 */
export class SupabaseControlPlane implements ControlPlane {
  private readonly client: AdminClient;

  public constructor(client: AdminClient) {
    this.client = client;
  }

  public async isHalted(): Promise<boolean> {
    const { data, error } = await this.client
      .from("agent_control")
      .select("halted")
      .eq("id", 1)
      .maybeSingle();

    if (error !== null) {
      throw new Error(`Control plane read failed: ${safeErrorMessage(error.message)}`);
    }
    if (data === null) {
      throw new Error("Control plane singleton row is missing -> fail closed.");
    }
    const parsed = z.object({ halted: z.boolean() }).safeParse(data);
    if (!parsed.success) {
      throw new Error("Control plane row failed validation -> fail closed.");
    }
    return parsed.data.halted;
  }

  /**
   * R6 -- engage the persistent halt WITHOUT requesting liquidation.
   *
   * Deliberately not `engageKillSwitch()`: that one also sets
   * `liquidation_status = PENDING`, which flattens the book. A drawdown breach
   * means "stop adding risk", not "sell everything at the bottom". Conflating
   * the two would turn a risk limit into a mechanism that locks in the loss it
   * was meant to prevent.
   *
   * Resuming is a separate, human act (`disengageKillSwitch`). There is no
   * automatic clear: the entire value of this halt is that it requires someone
   * to look at what happened.
   */
  public async halt(reason: string): Promise<void> {
    const { error } = await this.client
      .from("agent_control")
      .update({
        halted: true,
        halt_reason: reason,
        halted_at: new Date().toISOString(),
        halted_by: "system:R6-drawdown",
        updated_at: new Date().toISOString(),
        updated_by: "system:R6-drawdown",
      })
      .eq("id", 1);

    if (error !== null) {
      throw new Error(`Failed to persist drawdown halt: ${safeErrorMessage(error.message)}`);
    }
  }
}

/** Read the full singleton row for the dashboard / status endpoint. */
export async function readControlState(client: AdminClient): Promise<AgentControlRow | null> {
  const { data, error } = await client
    .from("agent_control")
    .select("*")
    .eq("id", 1)
    .maybeSingle();
  if (error !== null) {
    throw new Error(`Control plane read failed: ${safeErrorMessage(error.message)}`);
  }
  return parseRow(AgentControlRowSchema, data);
}

/**
 * STEP 1 OF THE KILL SWITCH -- persist `halted = true` FIRST.
 *
 * Ordering is a safety invariant: liquidation is slow and can fail. If we tried
 * to close positions before setting the flag, the cron could fire in between
 * and open NEW exposure while we were flattening the old. Persisting the halt
 * first means every subsequent cycle aborts at Gate 0, regardless of what
 * happens to the liquidation call.
 */
export async function engageKillSwitch(
  client: AdminClient,
  reason: string,
  by: string,
): Promise<void> {
  const { error } = await client.from("agent_control").upsert(
    {
      id: 1,
      halted: true,
      halt_reason: reason,
      halted_at: new Date().toISOString(),
      halted_by: by,
      liquidation_status: "PENDING",
      liquidation_detail: {},
      updated_by: by,
    },
    { onConflict: "id" },
  );
  if (error !== null) {
    throw new Error(`Failed to persist kill switch: ${safeErrorMessage(error.message)}`);
  }
}

/** Best-effort bookkeeping; never allowed to fail a completed cycle. */
export async function touchLastCycle(client: AdminClient): Promise<void> {
  try {
    const { error } = await client
      .from("agent_control")
      .update({ last_cycle_at: new Date().toISOString() })
      .eq("id", 1);
    if (error !== null) {
      console.warn("[control] last_cycle_at not updated:", safeErrorMessage(error.message));
    }
  } catch (error: unknown) {
    console.warn("[control] last_cycle_at not updated:", safeErrorMessage(error));
  }
}

/**
 * STEP 3 OF THE KILL SWITCH -- record the OUTCOME.
 * A PARTIAL / FAILED liquidation is persisted as such; it NEVER clears the
 * halt. Operators see the failure on the dashboard and can retry manually.
 */
export async function recordLiquidationResult(
  client: AdminClient,
  result: LiquidationResult,
): Promise<void> {
  const { error } = await client
    .from("agent_control")
    .update({
      liquidation_status: result.status,
      liquidation_detail: {
        dryRun: result.dryRun,
        cancelledOrders: result.cancelledOrders,
        closedPositions: result.closedPositions,
        remainingSymbols: result.remainingSymbols,
        failures: result.failures,
        completedAt: result.completedAt,
      },
      updated_by: "kill-switch",
    })
    .eq("id", 1);
  if (error !== null) {
    // Do NOT throw here: the halt is already persisted and must remain even if
    // this bookkeeping write fails. Log loudly so the operator can inspect.
    console.error(
      "[control] CRITICAL: liquidation result could not be persisted:",
      safeErrorMessage(error.message),
    );
  }
}

/**
 * Deliberate, authenticated re-arm. Requires the admin secret at the Route
 * Handler layer. It resets liquidation bookkeeping but leaves `trades` history
 * untouched (audit trail is immutable).
 */
export async function disengageKillSwitch(client: AdminClient, by: string): Promise<void> {
  const { error } = await client
    .from("agent_control")
    .update({
      halted: false,
      halt_reason: null,
      halted_at: null,
      halted_by: by,
      liquidation_status: "NOT_REQUESTED",
      liquidation_detail: {},
      updated_by: by,
    })
    .eq("id", 1);
  if (error !== null) {
    throw new Error(`Failed to disarm kill switch: ${safeErrorMessage(error.message)}`);
  }
}
