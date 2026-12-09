import type { WhitelistedTicker } from "./config";
import type { TradeAction } from "./decision-schema";

/**
 * PORTS (hexagonal architecture).
 *
 * The worker depends only on these interfaces, never on a concrete SDK.
 * Reasoning (LLM), trusted state (Supabase/Alpaca), control plane (kill
 * switch) and execution (broker) can each be swapped or stubbed without
 * touching the orchestrator. Step 2/3 replaces the in-memory adapters with
 * Supabase and the real Alpaca SDK -- the ports stay identical.
 */

// ---- Trusted account state (NEVER sourced from the LLM) ------------------

export interface PositionSnapshot {
  readonly ticker: string;
  readonly quantity: number;
  readonly marketValueUsd: number;
  /**
   * Last trusted traded price. Optional because the $10 MVP's account
   * snapshot may not carry one; R5 (cost gate) refuses to trade on any order
   * whose price cannot be established, rather than assuming it.
   */
  readonly priceUsd?: number | undefined;
}

export interface AccountSnapshot {
  readonly asOf: string;
  readonly currency: "USD";
  readonly buyingPowerUsd: number;
  readonly equityUsd: number;
  readonly positions: readonly PositionSnapshot[];
  /**
   * Trusted reference prices per ticker. R5 needs a price to convert notional
   * into a share count, and it must come from broker state -- never from the
   * model, which could otherwise pick a price that makes its own costs vanish.
   */
  readonly priceUsdByTicker?: Readonly<Record<string, number>> | undefined;
  /**
   * Highest equity ever recorded for this account, for R6.
   *
   * The provider owns this number, not the model and not the worker: it is the
   * one value that turns a point-in-time balance into a loss measurement. A
   * provider with no history yet must return the CURRENT equity, because the
   * first observation is the high-water mark by definition.
   *
   * Optional in the type so that adapters which never reach the drawdown guard
   * (the execution-boundary re-check, fixtures) do not have to invent a number.
   * Where it matters -- the worker -- a missing value is a hard rejection, so
   * omitting it can never be mistaken for "no drawdown".
   */
  readonly peakEquityUsd?: number | undefined;
}

/** Only this sanitised context is sent to the model. */
export interface MarketContext {
  readonly asOf: string;
  readonly buyingPowerUsd: number;
  readonly equityUsd: number;
  readonly positions: readonly PositionSnapshot[];
  readonly allowedTickers: readonly string[];
  readonly policy: {
    readonly maxAllocationPct: number;
    readonly minOrderNotionalUsd: number;
  };
}

// ---- Reasoning layer ------------------------------------------------------

/**
 * The LLM returns a RAW STRING. Returning a typed decision here would create
 * a second, unvalidated path from the model to the broker -- the exact bug
 * this architecture exists to prevent.
 */
export interface RawReasoningOutput {
  readonly rawJson: string;
  readonly meta: {
    readonly provider: string;
    readonly model: string;
    readonly latencyMs: number;
    readonly promptTokens?: number;
    readonly completionTokens?: number;
  };
}

export interface ReasoningClient {
  evaluateMarket(context: MarketContext): Promise<RawReasoningOutput>;
}

// ---- Control plane / audit ------------------------------------------------

export interface ControlPlane {
  /** Kill switch. Checked at cycle start, before risk and immediately pre-order. */
  isHalted(): Promise<boolean>;
  /**
   * Engage the persistent kill switch, with a reason a human will read later.
   *
   * Optional because a read-only or in-memory control plane (tests, local runs)
   * has nothing to persist. When it is absent the worker still refuses the
   * order; it simply cannot make the halt survive the process. Production wires
   * a real implementation, and the absence of one is visible in the audit trail
   * as an unpersisted halt rather than a silent pass.
   */
  halt?(reason: string): Promise<void>;
}

export type AuditKind =
  | "CYCLE_STARTED"
  | "CYCLE_COMPLETED"
  | "CYCLE_CANCELLED"
  | "CYCLE_FAILED"
  | "LLM_OUTPUT_RECEIVED"
  | "DECISION_INVALID"
  | "DECISION_ACCEPTED"
  | "PORTFOLIO_SNAPSHOT"
  | "RISK_REJECTED"
  | "DRAWDOWN_HALT_ENGAGED"
  | "DRAWDOWN_HALT_NOT_PERSISTED"
  | "NO_OP"
  | "ORDER_APPROVED"
  | "ORDER_SUBMITTED";

export interface AuditEvent {
  readonly at: string;
  readonly cycleId: string;
  readonly kind: AuditKind;
  readonly detail: Readonly<Record<string, unknown>>;
}

export interface AuditSink {
  record(event: AuditEvent): Promise<void>;
}

export interface AccountStateProvider {
  getSnapshot(): Promise<AccountSnapshot>;
  /**
   * Optional trusted quote for a ticker the account does not yet hold.
   *
   * R5 cannot price a first entry from positions alone. A provider with a
   * market-data feed can supply one here; a provider without one leaves the
   * field absent and R5 keeps rejecting. Never returns a guessed number:
   * `undefined` means "no trustworthy price", not "zero risk".
   */
  getTrustedPrice?(ticker: string): Promise<number | undefined>;
}

// ---- Execution layer ------------------------------------------------------

/**
 * `ticker` is `WhitelistedTicker`, not `string`. Only the risk middleware can
 * construct this type (it is the sole place the whitelist guard narrows the
 * string), so the compiler itself blocks an unvalidated ticker from reaching
 * a broker call.
 */
export interface BrokerOrder {
  readonly side: Exclude<TradeAction, "HOLD">;
  readonly ticker: WhitelistedTicker;
  readonly notionalUsd: number;
  readonly rationale: string;
  readonly decidedAt: string;
  readonly cycleId: string;
  readonly capUsdAtDecision: number;
  /**
   * The measured edge R5 approved this order against. Carried on the order so
   * the adapter's dry-run re-check can re-verify the cost gate against a fresh
   * snapshot instead of dropping the gate (an absence of edge would otherwise
   * reject every legitimate order at the last moment).
   */
  readonly expectedEdgePct?: number | undefined;
  /** Round-trip cost R5 computed at approval, for the audit trail. */
  readonly roundTripCostUsd?: number | undefined;
}

export interface OrderReceipt {
  readonly orderId: string;
  readonly status: "SIMULATED" | "ACCEPTED";
  readonly submittedAt: string;
  /** Stable idempotency key sent to Alpaca; used to reconcile an ambiguous timeout. */
  readonly clientOrderId?: string | undefined;
  /** True when AGENT_DRY_RUN=true: the order was logged, NOT sent to the broker. */
  readonly dryRun?: boolean | undefined;
}

export interface BrokerGateway {
  submitOrder(order: BrokerOrder): Promise<OrderReceipt>;
}

// ---- Kill-switch liquidation / market clock --------------------------------
//
// These are separate ports, not methods bolted onto BrokerGateway, so that the
// worker (which must never be able to liquidate) and the kill-switch route
// (which must never be able to submit a speculative order) receive only the
// capability they actually need. Least privilege by interface, not by comment.
// ---------------------------------------------------------------------------

export type LiquidationStatus =
  | "COMPLETED"
  | "PARTIAL"
  | "FAILED"
  | "NO_POSITIONS"
  | "DRY_RUN";

export interface LiquidationResult {
  readonly status: LiquidationStatus;
  readonly dryRun: boolean;
  readonly cancelledOrders: number;
  readonly closedPositions: number;
  /** Symbols still open AFTER the attempt. Non-empty => PARTIAL, never COMPLETED. */
  readonly remainingSymbols: readonly string[];
  /** Redacted, human-readable failure notes. A partial liquidation is NOT a success. */
  readonly failures: readonly string[];
  readonly completedAt: string;
}

export interface LiquidationGateway {
  /** Cancel all open orders, then close all open positions. Best-effort, audited. */
  liquidateAll(): Promise<LiquidationResult>;
}

export interface MarketClock {
  /** Fail-closed: an unreachable clock is treated as "market closed". */
  isMarketOpen(): Promise<boolean>;
}
