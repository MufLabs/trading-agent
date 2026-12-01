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
