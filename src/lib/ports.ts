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
}

export interface AccountSnapshot {
  readonly asOf: string;
  readonly currency: "USD";
  readonly buyingPowerUsd: number;
  readonly equityUsd: number;
  readonly positions: readonly PositionSnapshot[];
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
