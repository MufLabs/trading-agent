import "server-only";

import { randomUUID } from "node:crypto";
import { createAlpacaPaperAdapter } from "../adapters/alpaca-sdk";
import type { AlpacaPaperAdapter } from "../adapters/alpaca-paper";
import { SupabaseAuditSink } from "../adapters/supabase-audit";
import { PeakEquityAccountState } from "../adapters/peak-equity";
import {
  SupabaseControlPlane,
  disengageKillSwitch,
  engageKillSwitch,
  readControlState,
  recordLiquidationResult,
  touchLastCycle,
} from "../adapters/supabase-control";
import type { AgentStatus, CycleResponse, KillResponse, ResumeResponse } from "../lib/api-contract";
import type { LiquidationResult } from "../lib/ports";
import { loadEnv, measuredEdgePct } from "../lib/env";
import { safeErrorMessage } from "../lib/errors";
import { HttpError } from "../lib/http";
import { createAdminSupabaseClient } from "../lib/supabase/admin";
import { createReasoningClient, reasoningTimeoutMs } from "../worker/createReasoningClient";
import { runTradingCycle } from "../worker/runTradingCycle";
import type { CycleResult } from "../worker/runTradingCycle";

/**
 * ===========================================================================
 * SERVER COMPOSITION / APPLICATION SERVICE
 * ===========================================================================
 *
 * The ONLY place where concrete Step 2 adapters are wired into the Step 1
 * worker. `runTradingCycle()` is imported unchanged: ports, not SDKs.
 *
 *   reasoning : OpenAI / Ollama / Tauric / mock -> ReasoningClient
 *              (Tauric = HTTP to the Python TradingAgents + NVIDIA NIM bridge)
 *   account   : AlpacaPaperAdapter       -> AccountStateProvider (TRUSTED state)
 *   control   : SupabaseControlPlane     -> ControlPlane (persisted kill switch)
 *   broker    : AlpacaPaperAdapter       -> BrokerGateway
 *   audit     : SupabaseAuditSink        -> AuditSink (trades + snapshots)
 *
 * Every function here is called from a Route Handler, so `loadEnv()` and the
 * service-role client are resolved lazily at request time, never at build.
 */

function summarise(
  result: CycleResult,
  dryRun: boolean,
  durationMs: number,
): CycleResponse {
  const base = {
    cycleId: result.cycleId,
    dryRun,
    durationMs,
    stage: null,
    reasons: [] as string[],
    error: null,
    orderTicker: null,
    orderNotionalUsd: null,
  };

  switch (result.status) {
    case "EXECUTED":
      return {
        ...base,
        status: "EXECUTED",
        orderTicker: result.order.ticker,
        orderNotionalUsd: result.order.notionalUsd,
      };
    case "NO_OP":
      return { ...base, status: "NO_OP", reasons: [result.reason] };
    case "CANCELLED":
      return {
        ...base,
        status: "CANCELLED",
        stage: result.stage,
        reasons: [...result.reasons],
      };
    case "FAILED":
      return { ...base, status: "FAILED", error: result.error };
    default: {
      const exhaustive: never = result;
      throw new Error(`Unhandled cycle result: ${String(exhaustive)}`);
    }
  }
}

function skipped(reason: string, dryRun: boolean, startedAt: number): CycleResponse {
  return {
    status: "SKIPPED",
    cycleId: null,
    stage: null,
    reasons: [reason],
    error: null,
    orderTicker: null,
    orderNotionalUsd: null,
    dryRun,
    durationMs: Date.now() - startedAt,
  };
}

/** One autonomous decision cycle. Used by Vercel Cron and by the manual route. */
export async function runProductionCycle(): Promise<CycleResponse> {
  const startedAt = Date.now();
  const env = loadEnv();
  const dryRun = env.AGENT_DRY_RUN === "true";

  const admin = createAdminSupabaseClient();
  const audit = new SupabaseAuditSink(admin);

  // MANDATORY PREFLIGHT: an unlogged autonomous trade is unacceptable. If the
  // audit DB is down, no LLM call and no broker call happen at all.
  await audit.assertWritable();

  const alpaca = createAlpacaPaperAdapter(env);

  if (env.MARKET_HOURS_ONLY === "true" && !(await alpaca.isMarketOpen())) {
    const reason = "US market is closed (or clock unavailable); cycle skipped.";
    const cycleId = `cycle-skip-${startedAt}-${randomUUID().slice(0, 8)}`;
    try {
      await audit.record({
        at: new Date().toISOString(),
        cycleId,
        kind: "CYCLE_CANCELLED",
        detail: { stage: "MARKET_CLOSED", reasons: [reason] },
      });
    } catch (error: unknown) {
      console.warn("[cycle] could not log skipped cycle:", safeErrorMessage(error));
    }
    return skipped(reason, dryRun, startedAt);
  }

  const result = await runTradingCycle({
    reasoning: createReasoningClient(env),
    // Wrapped, not replaced: the adapter reports the broker's truth, the
    // decorator adds the high-water mark R6 needs. Without the wrap the guard
    // cannot measure a drawdown and refuses every order -- which is the correct
    // failure, and the reason this line is load-bearing rather than cosmetic.
    accountState: new PeakEquityAccountState(alpaca, admin),
    control: new SupabaseControlPlane(admin),
    broker: alpaca,
    audit,
    // R5 input. Undefined until a strategy has been measured, which makes R5
    // reject with an explanation instead of assuming an edge. This is the
    // production path, so it must never carry a hardcoded guess.
    expectedEdgePct: measuredEdgePct(env),
    // Step 3: a multi-agent Python run needs a longer deadline than a single
    // OpenAI tool call. All other gates, schemas and adapters are unchanged.
    config: { llmTimeoutMs: reasoningTimeoutMs(env) },
  });

  await touchLastCycle(admin);
  return summarise(result, dryRun, Date.now() - startedAt);
}

function failedLiquidation(dryRun: boolean, message: string): LiquidationResult {
  return {
    status: "FAILED",
    dryRun,
    cancelledOrders: 0,
    closedPositions: 0,
    remainingSymbols: [],
    failures: [message],
    completedAt: new Date().toISOString(),
  };
}

/**
 * KILL SWITCH -- strict ordering is the safety invariant:
 *   1. persist `halted = true` (so Gate 0 blocks every future cron cycle);
 *   2. cancel all open orders, then close all positions (best effort);
 *   3. record the outcome + a post-liquidation snapshot for the dashboard.
 *
 * A failure in steps 2 or 3 NEVER rolls back step 1. The agent stays stopped.
 */
export async function engageKillSwitchFlow(
  reason: string,
  by: string,
): Promise<KillResponse> {
  const env = loadEnv();
  const dryRun = env.AGENT_DRY_RUN === "true";
  const admin = createAdminSupabaseClient();
  const audit = new SupabaseAuditSink(admin);
  const cycleId = `kill-${Date.now()}-${randomUUID().slice(0, 8)}`;

  // STEP 1 -- halt first, unconditionally.
  await engageKillSwitch(admin, reason, by);

  // Constructing the broker can fail (missing credentials). That must not
  // prevent the halt from being persisted or reported.
  let alpaca: AlpacaPaperAdapter | null = null;
  let constructionError: string | null = null;
  try {
    alpaca = createAlpacaPaperAdapter(env);
  } catch (error: unknown) {
    constructionError = safeErrorMessage(error);
  }

  // STEP 2 -- best-effort liquidation.
  let liquidation: LiquidationResult;
  if (alpaca === null) {
    liquidation = failedLiquidation(
      dryRun,
      `Broker unavailable; positions NOT liquidated: ${constructionError ?? "unknown error"}`,
    );
  } else {
    try {
      liquidation = await alpaca.liquidateAll();
    } catch (error: unknown) {
      liquidation = failedLiquidation(
        dryRun,
        `Liquidation threw: ${safeErrorMessage(error)}. Positions may still be open.`,
      );
    }
  }

  // STEP 3 -- persist the honest outcome (PARTIAL/FAILED are never "success").
  await recordLiquidationResult(admin, liquidation);
  await audit.recordLiquidation(cycleId, liquidation);

  if (alpaca !== null) {
    try {
      const after = await alpaca.getSnapshot();
      await audit.record({
        at: new Date().toISOString(),
        cycleId,
        kind: "PORTFOLIO_SNAPSHOT",
        detail: {
          asOf: after.asOf,
          buyingPowerUsd: after.buyingPowerUsd,
          equityUsd: after.equityUsd,
          positions: after.positions,
        },
      });
    } catch (error: unknown) {
      console.warn("[kill] post-liquidation snapshot unavailable:", safeErrorMessage(error));
    }
  }

  // The port exposes readonly arrays (immutability by design); the API DTO is
  // a plain JSON value, so hand over fresh mutable copies.
  return {
    halted: true,
    cycleId,
    liquidation: {
      ...liquidation,
      remainingSymbols: [...liquidation.remainingSymbols],
      failures: [...liquidation.failures],
    },
  };
}

/** Authenticated re-arm. Warns if the previous liquidation was not clean. */
export async function resumeAgentFlow(by: string): Promise<ResumeResponse> {
  const admin = createAdminSupabaseClient();
  const before = await readControlState(admin);
  await disengageKillSwitch(admin, by);

  const status = before?.liquidation_status ?? "NOT_REQUESTED";
  const warning =
    status === "PARTIAL" || status === "FAILED"
      ? "Previous liquidation was PARTIAL/FAILED: verify open positions in Alpaca before resuming."
      : status === "DRY_RUN"
        ? "Previous kill switch was a DRY RUN: no positions were actually closed."
        : null;

  return { halted: false, warning };
}

/** Status endpoint payload, derived from the persisted singleton row. */
export async function getAgentStatus(): Promise<AgentStatus> {
  const env = loadEnv();

  // FAIL-CLOSED: a control plane we cannot read is NOT a running agent. Missing
  // credentials, an unreachable database or a malformed singleton row must not
  // surface as an opaque 500 (nor as a reassuring `halted: false`). Report an
  // explicit 503 that tells the caller to treat the agent as HALTED.
  let control: Awaited<ReturnType<typeof readControlState>>;
  try {
    const admin = createAdminSupabaseClient();
    control = await readControlState(admin);
  } catch (error: unknown) {
    throw new HttpError(
      503,
      "CONTROL_STATE_UNAVAILABLE",
      `Control plane unreadable; treat the agent as HALTED: ${safeErrorMessage(error)}. ` +
        "Check NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY and apply the migrations.",
    );
  }

  if (control === null) {
    throw new HttpError(
      503,
      "CONTROL_STATE_UNAVAILABLE",
      "agent_control row is missing or invalid. Apply the Supabase migrations.",
    );
  }
  return {
    halted: control.halted,
    haltReason: control.halt_reason,
    haltedAt: control.halted_at,
    haltedBy: control.halted_by,
    liquidationStatus: control.liquidation_status,
    liquidationDetail: control.liquidation_detail,
    lastCycleAt: control.last_cycle_at,
    updatedAt: control.updated_at,
    dryRun: env.AGENT_DRY_RUN === "true",
    marketHoursOnly: env.MARKET_HOURS_ONLY === "true",
  };
}
