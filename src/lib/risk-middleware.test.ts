import { describe, expect, it } from "vitest";
import { evaluateRisk } from "./risk-middleware";
import type { RiskInputs } from "./risk-middleware";
import type { CanonicalDecision } from "./decision-schema";
import type { AccountSnapshot } from "./ports";

const ACCOUNT: AccountSnapshot = {
  asOf: "2026-01-01T00:00:00.000Z",
  currency: "USD",
  buyingPowerUsd: 10,
  equityUsd: 10,
  positions: [],
  // R5 needs a trusted price to model transaction costs. $500 is roughly VOO's
  // order of magnitude; the exact value only shifts the cost by basis points.
  priceUsdByTicker: { VOO: 500, SPY: 550, QQQ: 480, SCHD: 28, DIA: 420 },
};

/**
 * A measured edge comfortably above any plausible round-trip cost. R5 rejects
 * by default when no edge is supplied, so every test that expects APPROVED
 * must state one explicitly -- that is the point of the gate.
 */
const CLEARS_COSTS = 0.05;

function inputs(
  overrides: Partial<CanonicalDecision> = {},
  account: AccountSnapshot = ACCOUNT,
  halted = false,
): RiskInputs {
  return {
    decision: {
      action: "BUY",
      ticker: "VOO",
      amountUsd: 1.5,
      rationale: "Sized below the risk budget.",
      ...overrides,
    },
    account,
    halted,
    cycleId: "test-cycle",
    decidedAt: "2026-01-01T00:00:00.000Z",
    expectedEdgePct: CLEARS_COSTS,
  };
}

describe("evaluateRisk (hard guardrails)", () => {
  it("APPROVES a compliant fractional order", () => {
    const verdict = evaluateRisk(inputs());
    expect(verdict.status).toBe("APPROVED");
    if (verdict.status === "APPROVED") {
      expect(verdict.order.ticker).toBe("VOO");
      expect(verdict.order.notionalUsd).toBe(1.5);
      expect(verdict.order.capUsdAtDecision).toBe(2);
    }
  });

  it("allows exactly 20% but rejects one cent above it", () => {
    expect(evaluateRisk(inputs({ amountUsd: 2.0 })).status).toBe("APPROVED");
    const over = evaluateRisk(inputs({ amountUsd: 2.01 }));
    expect(over.status).toBe("REJECTED");
    if (over.status === "REJECTED") {
      expect(over.reasons.join(" ")).toContain("R2 concentration");
    }
  });

  it("rejects any ticker outside the five-ETF whitelist", () => {
    const verdict = evaluateRisk(inputs({ ticker: "GME", amountUsd: 1.5 }));
    expect(verdict.status).toBe("REJECTED");
    if (verdict.status === "REJECTED") {
      expect(verdict.reasons.join(" ")).toContain("R1 whitelist");
    }
  });

  it("rejects dust orders below the $1 notional floor", () => {
    expect(evaluateRisk(inputs({ amountUsd: 0.5 })).status).toBe("REJECTED");
  });

  it("rejects an uncovered SELL (no shorting in the MVP)", () => {
    expect(evaluateRisk(inputs({ action: "SELL" })).status).toBe("REJECTED");
  });

  it("allows a SELL fully covered by an existing position", () => {
    const withPosition: AccountSnapshot = {
      ...ACCOUNT,
      positions: [{ ticker: "VOO", quantity: 0.01, marketValueUsd: 5 }],
    };
    expect(evaluateRisk(inputs({ action: "SELL", amountUsd: 2 }, withPosition)).status).toBe(
      "APPROVED",
    );
    expect(evaluateRisk(inputs({ action: "SELL", amountUsd: 2.01 }, withPosition)).status).toBe(
      "REJECTED",
    );
  });

  it("returns NO_OP for HOLD", () => {
    expect(evaluateRisk(inputs({ action: "HOLD", amountUsd: 0 })).status).toBe("NO_OP");
  });

  it("fails closed on a halted control plane", () => {
    expect(evaluateRisk(inputs({}, ACCOUNT, true)).status).toBe("REJECTED");
  });

  it("fails closed when trusted account state is corrupt", () => {
    const broken: AccountSnapshot = { ...ACCOUNT, buyingPowerUsd: Number.NaN };
    const verdict = evaluateRisk(inputs({}, broken));
    expect(verdict.status).toBe("REJECTED");
    if (verdict.status === "REJECTED") {
      expect(verdict.reasons.join(" ")).toContain("fail closed");
    }
  });
});
