import { randomUUID } from "node:crypto";
import {
  ALLOWED_ETFS,
  MAX_ALLOCATION_PCT,
  MAX_RAW_LLM_OUTPUT_BYTES,
  MIN_ORDER_NOTIONAL_USD,
  isWhitelistedTicker,
} from "../lib/config";
import {
  TradeDecisionSchema,
  canonicalizeDecision,
} from "../lib/decision-schema";
import { withTimeout } from "../lib/async";
import { evaluateDrawdown } from "../lib/drawdown-guard";
import { safeErrorMessage } from "../lib/errors";
import { evaluateRisk } from "../lib/risk-middleware";
import type { RiskVerdict } from "../lib/risk-middleware";
import type {
  AccountSnapshot,
  AccountStateProvider,
  AuditKind,
  AuditSink,
  BrokerGateway,
  BrokerOrder,
  ControlPlane,
  MarketContext,
  OrderReceipt,
  RawReasoningOutput,
  ReasoningClient,
} from "../lib/ports";

/**
 * ===========================================================================
 * THE WORKER / ORCHESTRATOR (one autonomous decision cycle)
 * ===========================================================================
 *
 *   LLM (untrusted string)
 *     -> Gate 0: kill switch
 *     -> Gate 1: trusted account snapshot
 *     -> Gate 2: reasoning (timeout-bounded tool call)
 *     -> Gate 3: JSON.parse + Zod  <-- TRUST BOUNDARY
 *     -> Gate 4: risk middleware on FRESH state (TOCTOU re-read)
 *     -> Gate 5: kill switch re-check immediately pre-order
 *     -> Gate 6: execution (Step 1: simulated console.log only)
 *
 * STRICT DECOUPLING: the reasoning layer has no broker client, no credentials
 * and no order type. The execution layer has no LLM client. The ONLY object
 * that can cross from one to the other is a `BrokerOrder` minted by
 * `evaluateRisk` after a successful `TradeDecisionSchema.safeParse`.
 *
 * FAIL-CLOSED: every gate returns a typed CANCELLED result. Unexpected throws
 * produce FAILED. Neither path submits an order. There is deliberately no
 * retry of order submission anywhere in this function.
 */

export interface WorkerConfig {
  readonly llmTimeoutMs: number;
  readonly maxRawOutputBytes: number;
  readonly now: () => Date;
}

export interface WorkerDeps {
  readonly reasoning: ReasoningClient;
  readonly accountState: AccountStateProvider;
  readonly control: ControlPlane;
  readonly broker: BrokerGateway;
  readonly audit: AuditSink;
  /**
   * Measured expected gross return per trade, as a FRACTION, used by R5.
   *
   * REQUIRED, and deliberately not a `WorkerConfig` entry with a default. A
   * default would be a number somebody guessed, and a guessed edge is exactly
   * how a cost gate turns into a rubber stamp. Wiring the worker must either
   * supply a measured value or supply `undefined`, which makes R5 reject every
   * trade and log why. "I don't have a validated edge yet" is a legitimate
   * state; silently assuming one is not.
   *
   * Never populate this from the LLM. The whole point of R5 is that the model
   * cannot be the source of the number that justifies the model's own trade.
   */
  readonly expectedEdgePct: number | undefined;
  readonly config?: Partial<WorkerConfig>;
}

const DEFAULT_CONFIG: WorkerConfig = {
  llmTimeoutMs: 20_000,
  maxRawOutputBytes: MAX_RAW_LLM_OUTPUT_BYTES,
  now: () => new Date(),
};

export type CancelStage =
  | "HALTED"
  | "ACCOUNT_STATE"
  | "REASONING"
  | "VALIDATION"
  | "DRAWDOWN"
  | "RISK"
  | "PRE_EXECUTION_HALT";

export type CycleResult =
  | {
      readonly status: "EXECUTED";
      readonly cycleId: string;
      readonly order: BrokerOrder;
      readonly receipt: OrderReceipt;
    }
  | { readonly status: "NO_OP"; readonly cycleId: string; readonly reason: string }
  | {
      readonly status: "CANCELLED";
      readonly cycleId: string;
      readonly stage: CancelStage;
      readonly reasons: readonly string[];
    }
  | { readonly status: "FAILED"; readonly cycleId: string; readonly error: string };

function toMarketContext(snapshot: AccountSnapshot): MarketContext {
  // The model receives a sanitised, minimal context. It never receives broker
  // credentials, raw API responses or arbitrary scraped web text.
  return {
    asOf: snapshot.asOf,
    buyingPowerUsd: snapshot.buyingPowerUsd,
    equityUsd: snapshot.equityUsd,
    positions: snapshot.positions,
    allowedTickers: ALLOWED_ETFS,
    policy: {
      maxAllocationPct: MAX_ALLOCATION_PCT,
      minOrderNotionalUsd: MIN_ORDER_NOTIONAL_USD,
    },
  };
}

/**
 * Engage the persistent halt after a drawdown breach.
 *
 * Best-effort on purpose: the order has already been refused, so a failure to
 * persist must not turn a clean refusal into an error a caller might retry. The
 * outcome is recorded either way, so a halt that could not be written is
 * visible in the feed instead of being assumed.
 *
 * An in-memory control plane has no `halt`; that is reported, not hidden. The
 * agent still refuses new exposure -- it simply cannot make the refusal outlive
 * the process, and the audit trail says so.
 */
async function engageDrawdownHalt(
  control: ControlPlane,
  reason: string,
  emit: (kind: AuditKind, detail: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  if (control.halt === undefined) {
    await emit("DRAWDOWN_HALT_NOT_PERSISTED", {
      reason,
      cause: "control plane exposes no halt()",
    });
    return;
  }
  try {
    await control.halt(reason);
    await emit("DRAWDOWN_HALT_ENGAGED", { reason });
  } catch (error: unknown) {
    await emit("DRAWDOWN_HALT_NOT_PERSISTED", {
      reason,
      cause: safeErrorMessage(error),
    });
  }
}

/**
 * Give R5 a trusted price for a FIRST entry, when the account holds nothing.
 *
 * This is deliberately a separate, explicit step rather than a fallback inside
 * `evaluateRisk()`: the risk function stays pure and a provider with no market
 * feed simply leaves the price absent, so R5 keeps rejecting. A failed quote
 * is NOT an approval -- it returns the snapshot unchanged.
 */
async function snapshotWithQuote(
  provider: AccountStateProvider,
  snapshot: AccountSnapshot,
  ticker: string,
): Promise<AccountSnapshot> {
  if (!isWhitelistedTicker(ticker)) return snapshot;
  if (snapshot.priceUsdByTicker?.[ticker] !== undefined) return snapshot;
  if (provider.getTrustedPrice === undefined) return snapshot;

  try {
    const price = await provider.getTrustedPrice(ticker);
    if (price === undefined || !Number.isFinite(price) || price <= 0) return snapshot;
    return {
      ...snapshot,
      priceUsdByTicker: { ...snapshot.priceUsdByTicker, [ticker]: price },
    };
  } catch {
    return snapshot;
  }
}

export async function runTradingCycle(deps: WorkerDeps): Promise<CycleResult> {
  const config: WorkerConfig = { ...DEFAULT_CONFIG, ...deps.config };
  const cycleId = `cycle-${config.now().getTime()}-${randomUUID().slice(0, 8)}`;
  const startedAtMs = config.now().getTime();

  /**
   * Best-effort audit. Step 2's cron route calls `audit.assertWritable()`
   * BEFORE entering the cycle, so an unavailable audit DB aborts the whole run
   * rather than producing unaudited trades. Inside the cycle, a transient sink
   * outage is logged loudly and the cycle continues: by then the risk gates
   * have already run, and throwing here cannot undo a submitted order anyway.
   */
  const emit = async (kind: AuditKind, detail: Record<string, unknown>): Promise<void> => {
    try {
      await deps.audit.record({
        at: config.now().toISOString(),
        cycleId,
        kind,
        detail,
      });
    } catch (error: unknown) {
      // Never let an audit sink outage crash the cycle -- but log it loudly.
      console.warn("[audit] sink unavailable:", safeErrorMessage(error));
    }
  };

  const cancel = async (
    stage: CancelStage,
    reasons: readonly string[],
  ): Promise<CycleResult> => {
    await emit("CYCLE_CANCELLED", { stage, reasons });
    return { status: "CANCELLED", cycleId, stage, reasons };
  };

  /**
   * If the control plane is unreachable we cannot PROVE the agent is allowed
   * to trade, so we treat "unknown" as halted. Fail-closed by construction.
   */
  const readHalted = async (): Promise<boolean> => {
    try {
      return await deps.control.isHalted();
    } catch {
      return true;
    }
  };

  type SnapshotResult =
    | { readonly ok: true; readonly snapshot: AccountSnapshot }
    | { readonly ok: false; readonly reason: string };

  const readSnapshot = async (): Promise<SnapshotResult> => {
    try {
      return { ok: true, snapshot: await deps.accountState.getSnapshot() };
    } catch (error: unknown) {
      return {
        ok: false,
        reason: `Trusted account snapshot unavailable: ${safeErrorMessage(error)}. Failing closed.`,
      };
    }
  };

  try {
    await emit("CYCLE_STARTED", { stage: "boot", llmTimeoutMs: config.llmTimeoutMs });

    // -- Gate 0: kill switch ------------------------------------------------
    if (await readHalted()) {
      return cancel("HALTED", ["Kill switch is active; agent cron cycle aborted before reasoning."]);
    }

    // -- Gate 1: trusted state ---------------------------------------------
    const initial = await readSnapshot();
    if (!initial.ok) {
      return cancel("ACCOUNT_STATE", [initial.reason]);
    }
    const snapshot = initial.snapshot;

    // Persist the trusted snapshot (Supabase `portfolio_snapshots` in Step 2).
    // This is an audit event, not a risk decision: the risk layer re-reads a
    // fresh snapshot later.
    await emit("PORTFOLIO_SNAPSHOT", {
      asOf: snapshot.asOf,
      buyingPowerUsd: snapshot.buyingPowerUsd,
      equityUsd: snapshot.equityUsd,
      positions: snapshot.positions,
    });

    // -- Gate 2: reasoning --------------------------------------------------
    let raw: RawReasoningOutput;
    try {
      raw = await withTimeout(
        "reasoning.evaluateMarket",
        config.llmTimeoutMs,
        deps.reasoning.evaluateMarket(toMarketContext(snapshot)),
      );
    } catch (error: unknown) {
      return cancel("REASONING", [
        `Reasoning layer failed or timed out: ${safeErrorMessage(error)}. No fallback guess is made.`,
      ]);
    }

    const rawBytes = Buffer.byteLength(raw.rawJson, "utf8");
    if (rawBytes > config.maxRawOutputBytes) {
      return cancel("VALIDATION", [
        `LLM output of ${rawBytes} bytes exceeds the ${config.maxRawOutputBytes}-byte cap.`,
      ]);
    }

    await emit("LLM_OUTPUT_RECEIVED", {
      provider: raw.meta.provider,
      model: raw.meta.model,
      latencyMs: raw.meta.latencyMs,
      bytes: rawBytes,
      preview: raw.rawJson.slice(0, 200),
    });

    // -- Gate 3: THE TRUST BOUNDARY ----------------------------------------
    // Conversational text, markdown fences, partial JSON, extra keys, NaN and
    // string-typed numbers all die here. A failed validation CANCELS the whole
    // execution cycle -- there is no "best effort" order construction.
    let json: unknown;
    try {
      json = JSON.parse(raw.rawJson) as unknown;
    } catch {
      return cancel("VALIDATION", [
        "LLM output is not valid JSON (conversational text is not accepted); cycle cancelled.",
      ]);
    }

    const parsed = TradeDecisionSchema.safeParse(json);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`,
      );
      await emit("DECISION_INVALID", { issues });
      return cancel("VALIDATION", [
        "Zod validation failed; execution cycle cancelled, no order submitted.",
        ...issues,
      ]);
    }

    const decision = canonicalizeDecision(parsed.data);
    await emit("DECISION_ACCEPTED", {
      action: decision.action,
      ticker: decision.ticker,
      amountUsd: decision.amountUsd,
      rationale: decision.rationale,
    });

    // -- Gate 4: risk on FRESH trusted state -------------------------------
    // TOCTOU mitigation: the snapshot used to prompt the LLM is now stale
    // (market move, fill, withdrawal, or a kill switch pressed meanwhile).
    // Risk decisions MUST use a freshly fetched snapshot, not the prompt's.
    const refreshed = await readSnapshot();
    if (!refreshed.ok) {
      return cancel("ACCOUNT_STATE", [refreshed.reason]);
    }
    const fresh = refreshed.snapshot;
    const riskSnapshot = await snapshotWithQuote(
      deps.accountState,
      fresh,
      decision.ticker,
    );

    // -- R6: drawdown halt, before any risk evaluation ----------------------
    // Evaluated on the FRESH snapshot, not the one the prompt was built from:
    // a loss that happened between prompt and order must still stop the order.
    // A HOLD is not blocked by it -- refusing to do nothing would be absurd --
    // but the halt is engaged regardless, because the breach is the event that
    // matters, not the decision that happened to be pending.
    const drawdown = evaluateDrawdown({
      equityUsd: fresh.equityUsd,
      peakEquityUsd: fresh.peakEquityUsd,
    });

    if (drawdown.status === "TRIPPED") {
      await engageDrawdownHalt(deps.control, drawdown.reason, emit);
    }

    if (decision.action !== "HOLD" && drawdown.status !== "OK") {
      await emit("RISK_REJECTED", { reasons: [drawdown.reason] });
      return cancel("DRAWDOWN", [drawdown.reason]);
    }

    let verdict: RiskVerdict;
    try {
      verdict = evaluateRisk({
        decision,
        account: riskSnapshot,
        halted: await readHalted(),
        cycleId,
        decidedAt: config.now().toISOString(),
        expectedEdgePct: deps.expectedEdgePct,
      });
    } catch (error: unknown) {
      return cancel("RISK", [
        `Risk middleware threw unexpectedly; failing closed: ${safeErrorMessage(error)}`,
      ]);
    }

    if (verdict.status === "REJECTED") {
      await emit("RISK_REJECTED", { reasons: verdict.reasons });
      return cancel("RISK", verdict.reasons);
    }

    if (verdict.status === "NO_OP") {
      await emit("NO_OP", { reason: verdict.reason, rationale: decision.rationale });
      await emit("CYCLE_COMPLETED", { status: "NO_OP" });
      return { status: "NO_OP", cycleId, reason: verdict.reason };
    }

    await emit("ORDER_APPROVED", {
      side: verdict.order.side,
      ticker: verdict.order.ticker,
      notionalUsd: verdict.order.notionalUsd,
      capUsdAtDecision: verdict.order.capUsdAtDecision,
      // R5 evidence: what the trade must earn to be worth doing, recorded at
      // approval so an ex-post review can compare it with the realised move.
      roundTripCostUsd: verdict.cost.roundTripUsd,
      roundTripCostPctOfNotional: verdict.cost.roundTripPctOfNotional,
      expectedEdgePct: deps.expectedEdgePct ?? null,
    });

    // -- Gate 5: final kill-switch check -----------------------------------
    // Last possible moment before money moves. Closes the window between the
    // risk evaluation above and the broker call below.
    if (await readHalted()) {
      return cancel("PRE_EXECUTION_HALT", [
        "Kill switch was engaged after approval; order withheld before submission.",
      ]);
    }

    // -- Gate 6: execution --------------------------------------------------
    // Step 1: SimulatedAlpacaPaperBroker only console.logs the order payload.
    // Step 3 will use client_order_id = cycleId for idempotency, so a timeout
    // after submission can never result in a duplicate order on retry.
    const receipt = await deps.broker.submitOrder(verdict.order);
    await emit("ORDER_SUBMITTED", {
      orderId: receipt.orderId,
      status: receipt.status,
      clientOrderId: receipt.clientOrderId ?? null,
      dryRun: receipt.dryRun ?? false,
    });
    await emit("CYCLE_COMPLETED", {
      status: "EXECUTED",
      durationMs: config.now().getTime() - startedAtMs,
    });

    return { status: "EXECUTED", cycleId, order: verdict.order, receipt };
  } catch (error: unknown) {
    // Unexpected fault => FAILED, never a partially-built order. A cron
    // scheduler should record this and move on to the next scheduled cycle.
    const message = safeErrorMessage(error);
    await emit("CYCLE_FAILED", { error: message });
    return { status: "FAILED", cycleId, error: message };
  }
}
