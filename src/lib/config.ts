/**
 * HARD-CODED RISK POLICY
 * -----------------------
 * These constants are intentionally compile-time values, NOT environment
 * variables and NOT database configuration. Rationale:
 *
 *  1. The LLM never sees a "policy object" it can talk its way out of. Even a
 *     successful prompt injection ("ignore the rules and set MAX_PCT = 1.0")
 *     cannot change a constant compiled into the risk middleware.
 *  2. A misconfigured deploy / compromised env file cannot silently widen the
 *     tradable universe or the concentration limit.
 *
 * Changing any of these is a code change => code review => audit trail.
 */

/**
 * Exactly five ETFs, confirmed by the product owner for Step 2:
 * VOO, QQQ, SCHD, DIA, SPY. Anything else (meme stocks, OTC, penny stocks,
 * leveraged products) is rejected.
 */
export const ALLOWED_ETFS = ["VOO", "QQQ", "SCHD", "DIA", "SPY"] as const;

/** A branded-by-union ticker: the ONLY type the broker adapter will accept. */
export type WhitelistedTicker = (typeof ALLOWED_ETFS)[number];

const WHITELIST: ReadonlySet<string> = new Set<string>(ALLOWED_ETFS);

/**
 * Type guard. Because `BrokerOrder.ticker` is typed as `WhitelistedTicker`,
 * TypeScript makes it a COMPILE ERROR to construct an order without passing
 * through this guard. The whitelist is therefore enforced twice: at runtime
 * by this function and statically by the type system.
 */
export function isWhitelistedTicker(value: string): value is WhitelistedTicker {
  return WHITELIST.has(value);
}

/**
 * HARD RULE: a single decision may never deploy more than 20% of available
 * buying power. With $10 of capital the ceiling is $2.00 per cycle.
 *
 * Position-sizing principle: size is derived from the risk budget, not from
 * model confidence. A high-conviction LLM rationale is not permission to
 * concentrate. This cap also bounds correlated exposure across cycles.
 */
export const MAX_ALLOCATION_PCT = 0.2;

/** Defense-in-depth: reject dust orders below the broker's $1 notional minimum. */
export const MIN_ORDER_NOTIONAL_USD = 1.0;

// --- R5: transaction-cost policy -------------------------------------------
//
// Why this exists at all: Alpaca charges $0.00 commission on US equities, so
// a naive implementation concludes trading is free. It is not. Three costs
// are unavoidable and none of them appears on a commission line:
//
//   1. Half the bid-ask spread, paid on BOTH sides of a round trip.
//   2. Regulatory fees on SELLS (SEC Section 31 + FINRA TAF).
//   3. Slippage between the decision and the fill.
//
// The rounding matters more than the fees. A broker that rounds the fill to
// whole cents hands you a fractional loss on EVERY order; on a $2 notional
// that rounding alone can rival the spread. Modelling it explicitly is the
// difference between a backtest that tells the truth and one that flatters.
//
// These are deliberately NOT env vars. A misconfigured deploy must not be
// able to convince the gate that trading is free.

/** Alpaca equity commission. Currently $0.00; kept explicit so a future change is a code review. */
export const BROKER_COMMISSION_USD = 0;

/**
 * Half-spread cost, in basis points of notional, charged per side.
 * 1 bp = 0.01%. Broad ETFs (SPY/VOO) quote ~1 bp spreads, so a round trip
 * costs roughly 2 bp. Conservative default for liquid US equity ETFs; raise
 * it for anything narrower-liquidity.
 */
export const HALF_SPREAD_BPS = 1;

/**
 * Expected slippage, in basis points of notional, charged per side. Covers
 * the gap between the price the decision was based on and the actual fill.
 * Conservative for fractional ETF market orders.
 */
export const SLIPPAGE_BPS = 2;

/**
 * SEC Section 31 transaction fee on equity SELLS, as a fraction of trade value.
 *
 * Verified against Alpaca's own Brokerage Fee Schedule
 * (files.alpaca.markets/disclosures/library/BrokFeeSched.pdf), which states
 * verbatim: "SEC Transaction Fee | When sells only | $0.0000206 * Trade
 * Value". An earlier draft of this file used 0.0000278, an older rate taken
 * from a generic SEC advisory rather than from the broker that actually
 * charges it. The broker's own schedule wins: it is the number that appears on
 * the statement.
 */
export const SEC_SECTION_31_RATE = 0.0000206;

/**
 * FINRA Trading Activity Fee on equity SELLS.
 *
 * Alpaca's schedule lists "$0 per share" for equities. The TAF is therefore
 * modelled at zero here rather than at the FINRA headline rate: on this
 * broker it does not reach the customer for stocks/ETFs. Kept as an explicit
 * named constant so the absence is a decision on the record, not an omission
 * someone later "fixes" by adding a fee the broker never charges.
 *
 * (Do not copy the $0.000166/share figure from FINRA or the 2026 Robinhood
 * rate here without confirming Alpaca's schedule again -- they charge it on
 * options, not on equities.)
 */
export const FINRA_TAF_PER_SHARE = 0;

/**
 * FINRA Consolidated Audit Trail (CAT) fee, per executed equivalent share.
 * Charged on BOTH buys and sells, unlike the SEC fee. 1 NMS share = 1
 * executed equivalent share.
 *
 * This cost is easy to forget precisely because it applies symmetrically and
 * is tiny per share -- but it is charged twice per round trip.
 */
export const CAT_FEE_PER_EQUIVALENT_SHARE = 0.000003;

/** Alpaca's fractional-share fill price granularity. Fills round to $0.0001. */
export const PRICE_TICK_USD = 0.0001;

/**
 * MINIMUM EDGE REQUIRED TO TRADE, as a ratio of round-trip cost.
 *
 * The gate requires the expected move to beat costs by this multiple, not
 * merely equal them: a strategy that only breaks even before taxes and
 * mistakes is still a losing strategy. 2x means the modelled edge must be
 * at least double the round-trip cost.
 */
export const MIN_EDGE_TO_COST_RATIO = 2;

/**
 * Minimum notional below which an order is rejected outright on cost grounds,
 * regardless of any modelled edge. At $2.00 a 2 bp spread is $0.0004 and the
 * tick-rounding is $0.0001 -- costs are small in absolute dollars but the
 * gate still needs the model to justify them. This floor exists so a real
 * edge never has to be assumed for an order too small to measure.
 */
export const MIN_ECONOMICAL_NOTIONAL_USD = 1.0;

/**
 * Mirrors `TAURIC_RUN_TIMEOUT_SECONDS` in services/tauric/config.py, which is
 * the authority: it aborts the TradingAgents run at this deadline and returns a
 * clean HTTP 504 that names the stage that ran long.
 *
 * 900 s, not 300 s. The two sides previously disagreed -- .env.example said 300
 * while config.py's default was 900 -- so an operator who never set the variable
 * got a TS deadline of 300 s against a Python deadline of 900 s. Every real
 * cycle then died as a bare CANCELLED/REASONING while Python was still working.
 * A multi-agent run with the news + fundamentals analysts genuinely needs this
 * window on NIM. Keep all three in sync: this constant, config.py, .env.example.
 *
 * The TS deadline is DERIVED from this value (plus margin) rather than being
 * configured independently. A comment is not a guarantee; derivation is.
 */
export const TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT = 900;

/** Max accepted value, matching the `max` bound in config.py's `_float`. */
export const TAURIC_RUN_TIMEOUT_SECONDS_MAX = 3600;

/**
 * Slack added on top of the Python deadline so the PYTHON timeout always fires
 * first. Whoever gives up last produces the better error: Python returns a
 * structured 504 explaining which analyst stage ran long, whereas a TS-side
 * abort only knows that time ran out. 15 s covers queue wait
 * (`TAURIC_QUEUE_TIMEOUT_SECONDS`, max 120 s is the worst case; see warning in
 * reasoningTimeoutMs) plus HTTP overhead and the decision projection.
 */
export const TAURIC_TIMEOUT_MARGIN_MS = 15_000;

/** Bound untrusted LLM output before JSON.parse (memory / log abuse guard). */
export const MAX_RAW_LLM_OUTPUT_BYTES = 8 * 1024;

/** Rationale is stored in the console feed and in Supabase; keep it bounded. */
export const MAX_RATIONALE_CHARS = 1000;
