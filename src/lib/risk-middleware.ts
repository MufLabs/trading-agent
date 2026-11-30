import {
  ALLOWED_ETFS,
  MAX_ALLOCATION_PCT,
  MIN_ORDER_NOTIONAL_USD,
  isWhitelistedTicker,
} from "./config";
import type { CanonicalDecision } from "./decision-schema";
import {
  allocationCapCents,
  centsToUsd,
  formatUsd,
  notionalToCents,
  usdToCents,
} from "./money";
import type { AccountSnapshot, BrokerOrder } from "./ports";

/**
 * RISK MIDDLEWARE -- the only door to the execution layer.
 *
 * Design invariants:
 *  - PURE & SYNCHRONOUS: no I/O, no LLM, no clock, no randomness. Deterministic
 *    and trivially unit-testable; the same inputs always give the same verdict.
 *  - FAIL-CLOSED: any unhealthy trusted state, halt flag or unknown field
 *    produces REJECTED. There is no "approve on uncertainty" branch.
 *  - TRUSTED STATE ONLY: `account` comes from AccountStateProvider, never from
 *    the model. The LLM cannot assert its own buying power.
 *  - COLLECT ALL VIOLATIONS: a full reason list makes the audit feed useful,
 *    instead of hiding a second breach behind the first one.
 *  - NO EXCEPTIONS FOR BUSINESS RULES: rejection is a value, not a throw, so a
 *    cron loop cannot accidentally catch-and-continue into an order.
 */

export interface RiskInputs {
  readonly decision: CanonicalDecision;
  readonly account: AccountSnapshot;
  readonly halted: boolean;
  readonly cycleId: string;
  readonly decidedAt: string;
}

export type RiskVerdict =
  | { readonly status: "APPROVED"; readonly order: BrokerOrder }
  | { readonly status: "NO_OP"; readonly reason: string }
  | { readonly status: "REJECTED"; readonly reasons: readonly string[] };

export function evaluateRisk(input: RiskInputs): RiskVerdict {
  const { decision, account, halted, cycleId, decidedAt } = input;
  const reasons: string[] = [];

  // -- R0: fail-closed preconditions ---------------------------------------
  // If the broker/DB snapshot is missing or corrupt we must NOT trade. This is
  // the single most important line in the system for a $10 autonomous agent.
  if (!Number.isFinite(account.buyingPowerUsd) || account.buyingPowerUsd < 0) {
    reasons.push("R0: buying power is missing, negative or non-finite -> fail closed.");
  }
  if (!Number.isFinite(account.equityUsd) || account.equityUsd < 0) {
    reasons.push("R0: account equity is invalid -> fail closed.");
  }
  if (account.currency !== "USD") {
    reasons.push(`R0: unsupported account currency "${account.currency}" -> fail closed.`);
  }
  if (halted) {
    reasons.push("R0: kill switch is active (agent halted) -> no new exposure.");
  }

  // HOLD is schema-validated but is not a trade: whitelist and sizing rules
  // concern orders only. Still refuse it if R0 fired (e.g. halted).
  if (decision.action === "HOLD") {
    if (reasons.length > 0) return { status: "REJECTED", reasons };
    return {
      status: "NO_OP",
      reason: "HOLD: validated, zero capital deployed, no order submitted.",
    };
  }

  // Integer-cent arithmetic: the LLM's float is floored, the cap is floored.
  const requestedCents = notionalToCents(decision.amountUsd);
  const capCents = allocationCapCents(account.buyingPowerUsd, MAX_ALLOCATION_PCT);

  // -- R1: tradable universe ------------------------------------------------
  // Blocks penny stocks, meme tickers, leveraged/OTC products and any symbol
  // invented by a hallucinating model. Canonicalisation already uppercased the
  // ticker, so "voo" cannot be used to sneak past the check.
  if (!isWhitelistedTicker(decision.ticker)) {
    reasons.push(
      `R1 whitelist: "${decision.ticker}" is not one of ${ALLOWED_ETFS.join(", ")}. ` +
        "Rejected to prevent penny-stock / unapproved-instrument exposure.",
    );
  }

  // -- R2: 20% of available buying power -----------------------------------
  // Hard ceiling. Size is a function of the risk budget, NOT of the model's
  // confidence or the enthusiasm in its rationale. With $10 => max $2.00.
  if (requestedCents > capCents) {
    reasons.push(
      `R2 concentration: ${formatUsd(centsToUsd(requestedCents))} exceeds ` +
        `${(MAX_ALLOCATION_PCT * 100).toFixed(0)}% of ${formatUsd(account.buyingPowerUsd)} ` +
        `buying power (hard cap ${formatUsd(centsToUsd(capCents))}).`,
    );
  }

  // -- R3: dust-order floor (defense in depth) ------------------------------
  // Alpaca rejects notionals below $1; failing here gives a cleaner audit record.
  if (requestedCents < usdToCents(MIN_ORDER_NOTIONAL_USD)) {
    reasons.push(
      `R3 dust order: ${formatUsd(centsToUsd(requestedCents))} is below the ` +
        `${formatUsd(MIN_ORDER_NOTIONAL_USD)} minimum notional.`,
    );
  }

  // -- R4: SELL must be covered (MVP is long-only) --------------------------
  // Without this the agent could submit an uncovered sell and accidentally
  // create a short position far larger than its $10 account.
  if (decision.action === "SELL") {
    const held = account.positions.find(
      (position) => position.ticker.toUpperCase() === decision.ticker,
    );
    if (!held) {
      reasons.push(
        `R4: no open position in ${decision.ticker}; uncovered sells / shorting are disabled in the MVP.`,
      );
    } else if (usdToCents(held.marketValueUsd) < requestedCents) {
      reasons.push(
        `R4: SELL notional ${formatUsd(centsToUsd(requestedCents))} exceeds held market value ` +
          `${formatUsd(held.marketValueUsd)} in ${decision.ticker}.`,
      );
    }
  }

  if (reasons.length > 0) {
    return { status: "REJECTED", reasons };
  }

  // Unreachable in practice (R1 already rejected), but REQUIRED by the type
  // system: BrokerOrder.ticker is WhitelistedTicker, so construction is only
  // legal inside this narrowing guard. This is the compile-time guardrail.
  if (!isWhitelistedTicker(decision.ticker)) {
    return {
      status: "REJECTED",
      reasons: ["R1: ticker failed whitelist narrowing before order construction."],
    };
  }

  return {
    status: "APPROVED",
    order: {
      // HOLD returned above, so action is statically "BUY" | "SELL".
      side: decision.action,
      ticker: decision.ticker,
      notionalUsd: centsToUsd(requestedCents),
      rationale: decision.rationale,
      decidedAt,
      cycleId,
      capUsdAtDecision: centsToUsd(capCents),
    },
  };
}
