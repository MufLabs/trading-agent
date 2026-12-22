/**
 * R6 -- AUTOMATIC DRAWDOWN HALT
 * ===========================================================================
 *
 * The system already has a kill switch, but it is MANUAL: a human has to notice
 * the loss and press it. That is a fine control for a person watching a
 * dashboard and a poor one for an agent that runs unattended on a schedule. The
 * failure mode this rule addresses is specific and common: the account bleeds
 * slowly, nobody is looking, and by the time someone looks the capital is gone.
 *
 * WHY THIS IS NOT INSIDE `evaluateRisk()`
 * ===========================================================================
 * Every other rule asks a question about a single point in time: is this ticker
 * allowed, is this notional under the cap, does this edge clear the cost. R6
 * asks a question about a SERIES -- how far has equity fallen from its high.
 *
 * `evaluateRisk()` is deliberately pure and takes one `AccountSnapshot`. Teaching
 * it to remember a peak would make it stateful, and a stateful risk function is
 * one whose verdict depends on history the caller cannot see. Keeping R6 as its
 * own pure function over (equity, peak) preserves both properties: still
 * deterministic, still trivially testable, and the history-dependent part is
 * explicit in the signature instead of hidden in a closure.
 *
 * WHY IT HALTS RATHER THAN JUST SKIPS THE ORDER
 * ===========================================================================
 * A per-cycle rejection would resume trading by itself on the next cycle, which
 * is the wrong behaviour after a breach: the whole point is that something
 * abnormal happened and a human should look. R6 therefore reports `TRIPPED` and
 * the worker engages the persistent kill switch, which survives restarts and is
 * visible on the dashboard. There is NO automatic resume. Clearing it is a
 * deliberate human act, and that is the design.
 *
 * WHY 10%
 * ===========================================================================
 * The threshold has to be larger than normal noise and smaller than ruin. Daily
 * broad-ETF moves are on the order of 1%; a 10% fall from the peak is not noise,
 * it is a regime the strategy was not built for. On this account ($10) it is
 * $1.00 -- small in absolute terms and still the largest single loss the account
 * can absorb while remaining able to trade.
 *
 * It is also honest about the evidence: the validation slice of the backtest
 * showed a 9.7% strategy drawdown against 18.8% for buy-and-hold. A 10% limit
 * would have stopped that run partway. That is not a flaw in the number; it is
 * the number doing its job.
 */

/** Fractional fall from peak equity at which new exposure is refused. */
export const MAX_DRAWDOWN_HALT_PCT = 0.1;

export interface DrawdownInputs {
  /** Current account equity, from trusted broker state. */
  readonly equityUsd: number;
  /**
   * Highest equity ever recorded for this account.
   *
   * REQUIRED in spirit even though the type allows `undefined`: the provider
   * must supply it, using the current equity when there is no history yet (the
   * first snapshot IS the peak). `undefined` here means the provider failed to
   * supply a number it is contracted to supply, so the guard fails closed rather
   * than assuming the account is at its high.
   */
  readonly peakEquityUsd: number | undefined;
}

export type DrawdownVerdict =
  | {
      readonly status: "OK";
      readonly drawdownPct: number;
      readonly peakEquityUsd: number;
    }
  | {
      readonly status: "TRIPPED";
      readonly drawdownPct: number;
      readonly peakEquityUsd: number;
      readonly reason: string;
    }
  | { readonly status: "UNMEASURABLE"; readonly reason: string };

function isUsableAmount(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

/**
 * Compare current equity with its high-water mark.
 *
 * Never throws: a risk function that can throw is one a caller can accidentally
 * `catch` into an approval.
 */
export function evaluateDrawdown(input: DrawdownInputs): DrawdownVerdict {
  const { equityUsd, peakEquityUsd } = input;

  if (!isUsableAmount(equityUsd)) {
    return {
      status: "UNMEASURABLE",
      reason:
        "R6: account equity is missing, negative or non-finite -> drawdown cannot be measured.",
    };
  }

  if (!isUsableAmount(peakEquityUsd) || peakEquityUsd <= 0) {
    return {
      status: "UNMEASURABLE",
      reason:
        "R6: peak equity was not supplied by the account-state provider -> drawdown cannot " +
        "be measured. Failing closed: 'I could not check the loss' must never read as 'there " +
        "was no loss'.",
    };
  }

  // Equity above the recorded peak means the peak is stale. Normalise rather
  // than report a negative drawdown, which would be nonsense downstream.
  const peak = Math.max(peakEquityUsd, equityUsd);
  const drawdownPct = (peak - equityUsd) / peak;

  if (drawdownPct >= MAX_DRAWDOWN_HALT_PCT) {
    return {
      status: "TRIPPED",
      drawdownPct,
      peakEquityUsd: peak,
      reason:
        `R6 drawdown halt: equity is ${(drawdownPct * 100).toFixed(2)}% below its peak ` +
        `(${peak.toFixed(2)} -> ${equityUsd.toFixed(2)}), at or past the ` +
        `${(MAX_DRAWDOWN_HALT_PCT * 100).toFixed(0)}% limit. No new exposure; a human must ` +
        `review and resume explicitly.`,
    };
  }

  return { status: "OK", drawdownPct, peakEquityUsd: peak };
}
