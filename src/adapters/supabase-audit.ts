import "server-only";

import { z } from "zod";
import { safeErrorMessage } from "../lib/errors";
import type { AuditEvent, AuditSink, LiquidationResult } from "../lib/ports";
import { createAdminSupabaseClient } from "../lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminSupabaseClient>;
type Patch = Record<string, unknown>;

const SnapshotDetailSchema = z.object({
  asOf: z.string().min(1),
  buyingPowerUsd: z.number().finite().nonnegative(),
  equityUsd: z.number().finite().nonnegative(),
  positions: z
    .array(
      z.object({
        ticker: z.string().min(1).max(12),
        quantity: z.number().finite(),
        marketValueUsd: z.number().finite().nonnegative(),
      }),
    )
    .max(500)
    .catch([]),
});

function readString(detail: AuditEvent["detail"], key: string): string | null {
  const value = detail[key];
  return typeof value === "string" ? value : null;
}

function readNumber(detail: AuditEvent["detail"], key: string): number | null {
  const value = detail[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readBoolean(detail: AuditEvent["detail"], key: string): boolean {
  return detail[key] === true;
}

function readStrings(detail: AuditEvent["detail"], key: string): string[] {
  const value = detail[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Maps each audit event to a PARTIAL `trades` row patch.
 *
 * `upsert(..., { onConflict: "cycle_id" })` performs INSERT on the first event
 * and UPDATE only the supplied columns on every later event, so one cycle
 * produces exactly ONE row that accumulates state as the gates run. This is
 * what makes the console feed show rejected / cancelled / no-op decisions too,
 * not just filled orders.
 *
 * Nothing from `detail` is trusted: every value is type-checked before use.
 */
function toTradePatch(event: AuditEvent): Patch | null {
  const d = event.detail;

  switch (event.kind) {
    case "CYCLE_STARTED":
      return { status: "STARTED", decided_at: event.at, rationale: "" };

    case "LLM_OUTPUT_RECEIVED":
      return {
        model_provider: readString(d, "provider"),
        model_name: readString(d, "model"),
        raw_output_bytes: readNumber(d, "bytes"),
      };

    case "DECISION_ACCEPTED":
      return {
        action: readString(d, "action"),
        ticker: readString(d, "ticker"),
        amount_usd: readNumber(d, "amountUsd"),
        rationale: readString(d, "rationale"),
      };

    case "DECISION_INVALID":
      return { rejection_reasons: readStrings(d, "issues") };

    case "RISK_REJECTED":
      return { rejection_reasons: readStrings(d, "reasons") };

    case "NO_OP":
      return { status: "NO_OP", rationale: readString(d, "rationale") };

    case "ORDER_APPROVED":
      return {
        status: "APPROVED",
        notional_usd: readNumber(d, "notionalUsd"),
        cap_usd_at_decision: readNumber(d, "capUsdAtDecision"),
        // R5 evidence, so a rejection-free approval can still be audited later.
        round_trip_cost_usd: readNumber(d, "roundTripCostUsd"),
        round_trip_cost_pct: readNumber(d, "roundTripCostPctOfNotional"),
        expected_edge_pct: readNumber(d, "expectedEdgePct"),
      };

    case "ORDER_SUBMITTED":
      return {
        status: "SUBMITTED",
        alpaca_order_id: readString(d, "orderId"),
        client_order_id: readString(d, "clientOrderId"),
        dry_run: readBoolean(d, "dryRun"),
      };

    case "CYCLE_CANCELLED":
      return {
        status: "CANCELLED",
        stage: readString(d, "stage"),
        rejection_reasons: readStrings(d, "reasons"),
      };

    case "CYCLE_FAILED": {
      const error = readString(d, "error");
      return { status: "FAILED", rejection_reasons: error === null ? [] : [error] };
    }

    // CYCLE_COMPLETED carries only a duration / repeat of NO_OP. The terminal
    // status was already written by NO_OP or ORDER_SUBMITTED; do NOT regress it.
    case "CYCLE_COMPLETED":
      return null;

    // Snapshots are a separate immutable table, handled in record() below.
    case "PORTFOLIO_SNAPSHOT":
      return null;

    // R6 drawdown halts are cycle-level events, not trades. They patch the feed
    // row with the reason so the dashboard shows WHY the agent stopped, and
    // deliberately set no status: the RISK_REJECTED that follows owns the
    // terminal state, and a halt event must not race it to the row.
    case "DRAWDOWN_HALT_ENGAGED":
    case "DRAWDOWN_HALT_NOT_PERSISTED": {
      const reason = readString(d, "reason");
      const cause = readString(d, "cause");
      return {
        stage: event.kind,
        rejection_reasons: [reason, cause].filter((value): value is string => value !== null),
      };
    }

    default: {
      const exhaustive: never = event.kind;
      throw new Error(`Unhandled audit kind: ${String(exhaustive)}`);
    }
  }
}

/**
 * ===========================================================================
 * PERSISTENT AUDIT SINK -- Supabase `trades` + `portfolio_snapshots`
 * ===========================================================================
 *
 * Replaces Step 1's ConsoleAuditSink WITHOUT touching the worker: it implements
 * the same `AuditSink` port. Writes go through the service-role client because
 * RLS deliberately gives the browser no INSERT/UPDATE/DELETE policy.
 */
export class SupabaseAuditSink implements AuditSink {
  private readonly client: AdminClient;

  public constructor(client: AdminClient) {
    this.client = client;
  }

  /**
   * Mandatory preflight called by the cron route BEFORE any reasoning or order.
   * If the audit DB is unreachable the cycle must not run at all -- an
   * unlogged autonomous trade is unacceptable. Read-only probe: proves
   * connectivity + credentials without creating junk rows.
   */
  public async assertWritable(): Promise<void> {
    const { error } = await this.client.from("trades").select("cycle_id").limit(1);
    if (error !== null) {
      throw new Error(`Audit sink preflight failed: ${safeErrorMessage(error.message)}`);
    }
  }

  public async record(event: AuditEvent): Promise<void> {
    if (event.kind === "PORTFOLIO_SNAPSHOT") {
      await this.recordSnapshot(event);
      return;
    }

    const patch = toTradePatch(event);
    if (patch === null) return;

    const { error } = await this.client
      .from("trades")
      .upsert({ cycle_id: event.cycleId, ...patch }, { onConflict: "cycle_id" });
    if (error !== null) {
      throw new Error(
        `Audit write failed (${event.kind}): ${safeErrorMessage(error.message)}`,
      );
    }
  }

  private async recordSnapshot(event: AuditEvent): Promise<void> {
    const parsed = SnapshotDetailSchema.safeParse(event.detail);
    if (!parsed.success) {
      // A malformed snapshot is logged, not fatal: the risk layer re-reads a
      // fresh trusted snapshot from Alpaca anyway and does not depend on this.
      console.warn("[audit] portfolio snapshot detail failed validation; skipped.");
      return;
    }
    const { error } = await this.client.from("portfolio_snapshots").insert({
      as_of: parsed.data.asOf,
      buying_power_usd: parsed.data.buyingPowerUsd.toFixed(2),
      equity_usd: parsed.data.equityUsd.toFixed(2),
      currency: "USD",
      positions: parsed.data.positions,
      source: "alpaca-paper",
      cycle_id: event.cycleId,
    });
    if (error !== null) {
      throw new Error(`Snapshot write failed: ${safeErrorMessage(error.message)}`);
    }
  }

  /**
   * Kill-switch events are cycles too: write one feed row so the dashboard
   * shows WHY the agent stopped and whether liquidation actually succeeded.
   */
  public async recordLiquidation(
    cycleId: string,
    result: LiquidationResult,
  ): Promise<void> {
    const rationale =
      `KILL SWITCH: halted agent and attempted full liquidation. ` +
      `status=${result.status}, cancelledOrders=${result.cancelledOrders}, ` +
      `closedPositions=${result.closedPositions}` +
      (result.remainingSymbols.length > 0
        ? `, remaining=${result.remainingSymbols.join(",")}`
        : "") +
      (result.failures.length > 0 ? `, failures=${result.failures.join(" | ")}` : "") +
      ".";

    const { error } = await this.client.from("trades").upsert(
      {
        cycle_id: cycleId,
        action: "LIQUIDATE",
        status: result.status === "FAILED" ? "FAILED" : "LIQUIDATED",
        rationale: rationale.slice(0, 1000),
        stage: "KILL_SWITCH",
        rejection_reasons: result.failures,
        dry_run: result.dryRun,
        decided_at: result.completedAt,
      },
      { onConflict: "cycle_id" },
    );
    if (error !== null) {
      console.error(
        "[audit] CRITICAL: kill-switch event could not be recorded:",
        safeErrorMessage(error.message),
      );
    }
  }
}
