import {
  BROKER_COMMISSION_USD,
  CAT_FEE_PER_EQUIVALENT_SHARE,
  FINRA_TAF_PER_SHARE,
  HALF_SPREAD_BPS,
  PRICE_TICK_USD,
  SEC_SECTION_31_RATE,
  SLIPPAGE_BPS,
} from "./config";
import type { TradeAction } from "./decision-schema";

/**
 * TRANSACTION-COST MODEL
 *
 * A single, pure, deterministic function that answers "what will this order
 * actually cost me?" -- including the costs that never appear on a commission
 * line. Every number here is derived from the compile-time policy in
 * `config.ts`, so neither the LLM nor a config file can talk the cost down.
 *
 * Why this module exists separately from the risk middleware: the same model
 * must be usable by the live gate (R5) AND by the backtest. If the backtest
 * used a different cost assumption than production, the backtest would be
 * measuring a strategy nobody can actually run. One implementation, two
 * callers, no drift.
 *
 * All arithmetic is in integer micro-dollars (1e-6 USD) internally to avoid
 * float accumulation across many tiny per-order costs, then rounded once at
 * the boundary.
 */

const MICROS_PER_USD = 1_000_000;

/** Convert dollars to integer micro-dollars, rounding to the nearest micro. */
function toMicros(usd: number): number {
  return Math.round(usd * MICROS_PER_USD);
}

function fromMicros(micros: number): number {
  return micros / MICROS_PER_USD;
}

/** Round a price to the broker's fill granularity. */
export function roundToTick(priceUsd: number): number {
  if (priceUsd <= 0) return 0;
  return Math.round(priceUsd / PRICE_TICK_USD) * PRICE_TICK_USD;
}

export interface CostModelInputs {
  readonly side: Exclude<TradeAction, "HOLD">;
  readonly notionalUsd: number;
  /**
   * Reference price for the instrument. Needed because the TAF is per SHARE
   * and the SEC fee is a rate on gross proceeds, both of which require a
   * share count rather than a dollar amount.
   */
  readonly priceUsd: number;
}

export type CostComponentName =
  | "commission"
  | "spread"
  | "slippage"
  | "secSection31"
  | "finraTaf"
  | "cat"
  | "tickRounding";

export interface CostComponent {
  readonly name: CostComponentName;
  readonly usd: number;
}

export interface CostEstimate {
  /** Every component, including zeros, so the audit trail shows what was considered. */
  readonly components: readonly CostComponent[];
  /** Total cost of entering the position, in USD. */
  readonly entryUsd: number;
  /**
   * Total cost of the ROUND TRIP enter-then-exit. This is the number that
   * actually matters: a cost is only recovered once the position is closed.
   */
  readonly roundTripUsd: number;
  /** roundTripUsd / notional, i.e. the hurdle the trade must clear. */
  readonly roundTripPctOfNotional: number;
  /** Gross exposure before costs (the notional itself). */
  readonly notionalUsd: number;
  /** Number of shares implied by notional / price. < 1 for fractional shares. */
  readonly shares: number;
}

/**
 * Compute the full cost of a hypothetical order.
 *
 * Fail-closed: a non-finite or non-positive notional/price yields an infinite
 * cost, so R5 rejects rather than silently treating an unmodellable order as
 * free.
 */
export function estimateCost(inputs: CostModelInputs): CostEstimate {
  const { side, notionalUsd, priceUsd } = inputs;

  const unmodellable: CostEstimate = {
    components: [],
    entryUsd: Number.POSITIVE_INFINITY,
    roundTripUsd: Number.POSITIVE_INFINITY,
    roundTripPctOfNotional: Number.POSITIVE_INFINITY,
    notionalUsd,
    shares: 0,
  };
  if (
    !Number.isFinite(notionalUsd) ||
    notionalUsd <= 0 ||
    !Number.isFinite(priceUsd) ||
    priceUsd <= 0
  ) {
    return unmodellable;
  }

  const notionalMicros = toMicros(notionalUsd);
  const shares = notionalUsd / priceUsd;

  // Per-side proportional costs. Applied to notional rather than to price so
  // the result is stable for fractional quantities.
  const spreadMicros = Math.round((notionalMicros * HALF_SPREAD_BPS) / 10_000);
  const slippageMicros = Math.round((notionalMicros * SLIPPAGE_BPS) / 10_000);

  // Regulatory fees. SEC Section 31 and the FINRA TAF are assessed on SALE
  // proceeds only; CAT is assessed on both sides. Rates come from Alpaca's own
  // Brokerage Fee Schedule, not from the generic FINRA/SEC headline rates.
  const isSell = side === "SELL";
  const secMicros = isSell ? Math.round(notionalMicros * SEC_SECTION_31_RATE) : 0;
  const tafMicros = isSell ? toMicros(shares * FINRA_TAF_PER_SHARE) : 0;
  // 1 NMS share = 1 executed equivalent share, so shares can be used directly.
  const catMicros = toMicros(shares * CAT_FEE_PER_EQUIVALENT_SHARE);

  // Tick rounding: the difference between the theoretical fill and the
  // achievable one, on a single share. For sub-cent fractional fills this is
  // the dominant modelled "fee" on small notional, which is exactly the effect
  // a naive backtest omits.
  const tickErrorUsd = Math.min(PRICE_TICK_USD, Math.max(0, roundToTick(priceUsd) - priceUsd));
  // Only count half a tick on average: rounding is equally likely up or down.
  const tickMicros = Math.round(toMicros(tickErrorUsd * 0.5) * Math.min(shares, 1));

  const commissionMicros = toMicros(BROKER_COMMISSION_USD);

  // Entry leg: spread + slippage + tick, plus any fees that apply on this side
  // (CAT always; SEC and TAF when selling).
  const entryMicros =
    spreadMicros + slippageMicros + tickMicros + catMicros +
    (isSell ? secMicros + tafMicros : 0) + commissionMicros;

  // Exit leg: the same market-structure costs, plus sell-side fees. Regulatory
  // fees therefore appear exactly once per round trip (on whichever side is
  // the sell), and CAT twice -- which is correct, it is charged both ways.
  const exitMicros =
    spreadMicros + slippageMicros + tickMicros + catMicros + secMicros + tafMicros + commissionMicros;

  const components: readonly CostComponent[] = [
    { name: "commission", usd: fromMicros(commissionMicros) },
    { name: "spread", usd: fromMicros(spreadMicros) },
    { name: "slippage", usd: fromMicros(slippageMicros) },
    { name: "secSection31", usd: fromMicros(secMicros) },
    { name: "finraTaf", usd: fromMicros(tafMicros) },
    { name: "cat", usd: fromMicros(catMicros) },
    { name: "tickRounding", usd: fromMicros(tickMicros) },
  ];

  const roundTripMicros = entryMicros + exitMicros;

  return {
    components,
    entryUsd: fromMicros(entryMicros),
    roundTripUsd: fromMicros(roundTripMicros),
    roundTripPctOfNotional: notionalMicros === 0 ? Number.POSITIVE_INFINITY : roundTripMicros / notionalMicros,
    notionalUsd,
    shares,
  };
}

/**
 * Minimum expected gross return (as a fraction of notional) that justifies a
 * round trip, given the modelled cost and the required edge-to-cost ratio.
 *
 * This is the number R5 compares the model's conviction against, and the
 * number a backtest must show a strategy clearing.
 */
export function requiredEdgePct(cost: CostEstimate, edgeToCostRatio: number): number {
  if (!Number.isFinite(cost.roundTripPctOfNotional)) return Number.POSITIVE_INFINITY;
  return cost.roundTripPctOfNotional * edgeToCostRatio;
}
