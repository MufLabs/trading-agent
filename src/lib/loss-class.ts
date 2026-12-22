import type { BadgeTone } from "./format";
import type { TradeRow } from "./supabase/schema";

/**
 * WHY A CYCLE ENDED THE WAY IT DID
 * ===========================================================================
 *
 * The audit feed records what happened. It does not record who is responsible,
 * and that is the question an operator actually asks when a cycle does not make
 * money: should I go and fix the model, the broker, the market assumptions, or
 * nothing at all?
 *
 * This module answers that with four owners plus two honest escapes:
 *
 *   MODEL      the decision itself was wrong -- invalid output, an invented
 *              ticker, sizing above the cap. Someone can go and fix this.
 *   CONDITIONS the world said no -- market closed, account state unavailable,
 *              drawdown halt, or an opportunity that cannot pay its own costs.
 *              Nothing is broken; waiting is the correct response.
 *   EXECUTION  the decision was fine and the order did not complete -- a broker
 *              failure or a liquidation. An infrastructure problem.
 *   EXPECTED   the order executed as designed. Whatever happens next is the
 *              strategy's business, and the strategy has not been validated.
 *   NO_DECISION the agent chose to do nothing. Not a loss at all.
 *   UNKNOWN    nothing above fits. Reported as unknown rather than forced into
 *              a category, because a mislabelled cause is worse than a blank.
 *
 * WHAT THIS IS NOT
 * ===========================================================================
 * It is NOT a profit-and-loss attribution. `trades` has no realised P&L column,
 * so this cannot say "this trade lost $0.04 because of slippage". Claiming
 * otherwise would be inventing data the schema does not have. What it classifies
 * is the OUTCOME OF THE CYCLE, which is fully determined by fields that exist.
 *
 * It is also a pure function of a row: no clock, no I/O, no ordering assumptions.
 * That means it can be run retroactively over the whole history, including rows
 * written before this module existed.
 */

export const LOSS_CLASSES = [
  "MODEL",
  "CONDITIONS",
  "EXECUTION",
  "EXPECTED",
  "NO_DECISION",
  "UNKNOWN",
] as const;

export type LossClass = (typeof LOSS_CLASSES)[number];

/** The subset an operator can act on. Everything else is information. */
export const ACTIONABLE_CLASSES: readonly LossClass[] = ["MODEL", "EXECUTION"];

/**
 * Cancel stages where the world, not the decision, stopped the cycle.
 *
 * DRAWDOWN belongs here and not in MODEL: the decision was fine, the account
 * had already lost enough that no new risk was acceptable.
 */
const CONDITION_STAGES: ReadonlySet<string> = new Set([
  "MARKET_CLOSED",
  "ACCOUNT_STATE",
  "HALTED",
  "DRAWDOWN",
  "PRE_EXECUTION_HALT",
]);

/** Stages that mean the decision never became a legitimate order. */
const MODEL_STAGES: ReadonlySet<string> = new Set(["VALIDATION", "REASONING", "RISK"]);

export const LOSS_CLASS_LABELS: Record<LossClass, string> = {
  MODEL: "model",
  CONDITIONS: "conditions",
  EXECUTION: "execution",
  EXPECTED: "expected",
  NO_DECISION: "no decision",
  UNKNOWN: "unclassified",
};

/** Badge tone per class. Red is reserved for the classes someone can fix. */
export const LOSS_CLASS_TONES: Record<LossClass, BadgeTone> = {
  MODEL: "danger",
  EXECUTION: "danger",
  CONDITIONS: "warning",
  EXPECTED: "success",
  NO_DECISION: "neutral",
  UNKNOWN: "info",
};

/** The minimal shape this classifier needs; a `TradeRow` satisfies it. */
export type ClassifiableOutcome = Pick<
  TradeRow,
  "status" | "stage" | "rejection_reasons" | "action"
>;

/** `"R3 concentration: ..."` -> `"R3"`. Returns null when no rule is named. */
function ruleOf(reasons: readonly string[]): string | null {
  for (const reason of reasons) {
    const match = /^\s*(R\d)\b/.exec(reason);
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

/**
 * Classify one cycle's outcome.
 *
 * Order matters and is deliberate: the terminal status is checked first, because
 * a row that never reached the risk layer cannot be classified by a rule it
 * never met. Only a RISK cancellation needs the reason prefixes, and there R0
 * (unhealthy state) and R5/R6 (economics, drawdown) are conditions while R1-R4
 * (universe, sizing, coverage) are the model asking for something it may not.
 */
export function classifyOutcome(row: ClassifiableOutcome): LossClass {
  switch (row.status) {
    case "NO_OP":
      return "NO_DECISION";

    case "FILLED":
    case "SUBMITTED":
    case "APPROVED":
      // Approved but not yet submitted is still the decision working as
      // designed; treating it as a failure would flag every in-flight order.
      return "EXPECTED";

    case "STARTED":
      // The cycle began and wrote nothing else: it was interrupted mid-flight.
      return "UNKNOWN";

    case "FAILED":
      return "EXECUTION";

    case "LIQUIDATED":
      // An operator flattened the book. Not the model's fault and not the
      // broker's -- an external intervention.
      return "CONDITIONS";

    case "REJECTED":
      return "MODEL";

    case "CANCELLED": {
      const stage = row.stage;

      if (stage !== null && CONDITION_STAGES.has(stage)) return "CONDITIONS";

      if (stage === "RISK") {
        const rule = ruleOf(row.rejection_reasons);
        // R0 is unhealthy trusted state; R5 is cost economics; R6 is drawdown.
        if (rule === "R0" || rule === "R5" || rule === "R6") return "CONDITIONS";
        // R1-R4: the model proposed something outside policy.
        if (rule !== null) return "MODEL";
        // A RISK cancellation with no named rule is a fail-closed default with
        // no attributable cause. Do not guess.
        return "UNKNOWN";
      }

      if (stage !== null && MODEL_STAGES.has(stage)) return "MODEL";

      // Cancelled with no stage at all: the writer did not say why.
      return "UNKNOWN";
    }

    default:
      return "UNKNOWN";
  }
}

/** One line an operator can read without knowing the taxonomy. */
export function describeOutcome(row: ClassifiableOutcome): string {
  const lossClass = classifyOutcome(row);
  switch (lossClass) {
    case "MODEL":
      return "The decision broke a rule. Fixable.";
    case "CONDITIONS":
      return "The market or the account said no. Nothing is broken.";
    case "EXECUTION":
      return "The order did not complete. Infrastructure.";
    case "EXPECTED":
      return "Executed as designed. The strategy is the open question.";
    case "NO_DECISION":
      return "The agent chose to do nothing.";
    default:
      return "No attributable cause recorded.";
  }
}
