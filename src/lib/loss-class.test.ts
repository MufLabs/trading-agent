import { describe, expect, it } from "vitest";

import {
  ACTIONABLE_CLASSES,
  classifyOutcome,
  describeOutcome,
  type ClassifiableOutcome,
} from "./loss-class";

function row(overrides: Partial<ClassifiableOutcome>): ClassifiableOutcome {
  return {
    status: "FILLED",
    stage: null,
    rejection_reasons: [],
    action: "BUY",
    ...overrides,
  };
}

describe("classifyOutcome", () => {
  it("treats a HOLD / NO_OP as no decision rather than a loss", () => {
    expect(classifyOutcome(row({ status: "NO_OP", action: "HOLD" }))).toBe("NO_DECISION");
  });

  it("treats an executed order as expected behaviour", () => {
    expect(classifyOutcome(row({ status: "FILLED" }))).toBe("EXPECTED");
    expect(classifyOutcome(row({ status: "SUBMITTED" }))).toBe("EXPECTED");
    expect(classifyOutcome(row({ status: "APPROVED" }))).toBe("EXPECTED");
  });

  it("treats a broker failure as an execution problem", () => {
    expect(classifyOutcome(row({ status: "FAILED" }))).toBe("EXECUTION");
  });

  it("treats a liquidation as external intervention", () => {
    expect(classifyOutcome(row({ status: "LIQUIDATED", action: "LIQUIDATE" }))).toBe(
      "CONDITIONS",
    );
  });

  it("blames the model for a decision rejected outright", () => {
    expect(classifyOutcome(row({ status: "REJECTED" }))).toBe("MODEL");
  });

  it("classifies world-stopped stages as conditions", () => {
    for (const stage of ["MARKET_CLOSED", "ACCOUNT_STATE", "HALTED", "DRAWDOWN", "PRE_EXECUTION_HALT"]) {
      expect(classifyOutcome(row({ status: "CANCELLED", stage }))).toBe("CONDITIONS");
    }
  });

  it("classifies validation and reasoning failures as the model's", () => {
    expect(classifyOutcome(row({ status: "CANCELLED", stage: "VALIDATION" }))).toBe("MODEL");
    expect(classifyOutcome(row({ status: "CANCELLED", stage: "REASONING" }))).toBe("MODEL");
  });

  it("splits RISK cancellations by the rule that fired", () => {
    const risk = (reason: string) =>
      classifyOutcome(row({ status: "CANCELLED", stage: "RISK", rejection_reasons: [reason] }));

    // Unhealthy state, cost economics and drawdown are the world's answer.
    expect(risk("R0: buying power is missing")).toBe("CONDITIONS");
    expect(risk("R5 edge: measured edge 0.001% does not clear the cost")).toBe("CONDITIONS");
    expect(risk("R6 drawdown halt: equity is 12% below its peak")).toBe("CONDITIONS");

    // Universe, sizing and coverage are the model asking for what it may not.
    expect(risk("R1 whitelist: \"GME\" is not one of VOO")).toBe("MODEL");
    expect(risk("R2 concentration: $3.00 exceeds the cap")).toBe("MODEL");
    expect(risk("R3 dust order: $0.50 is below the minimum")).toBe("MODEL");
    expect(risk("R4: no open position in SPY")).toBe("MODEL");
  });

  it("does not guess when a RISK cancellation names no rule", () => {
    // Fail-closed with no attributable cause is not the same as a model error.
    expect(classifyOutcome(row({ status: "CANCELLED", stage: "RISK" }))).toBe("UNKNOWN");
  });

  it("does not guess when a cancellation has no stage", () => {
    expect(classifyOutcome(row({ status: "CANCELLED", stage: null }))).toBe("UNKNOWN");
  });

  it("does not guess for an interrupted cycle", () => {
    expect(classifyOutcome(row({ status: "STARTED" }))).toBe("UNKNOWN");
  });

  it("finds the rule even when a later reason is the one that names it", () => {
    const result = classifyOutcome(
      row({
        status: "CANCELLED",
        stage: "RISK",
        rejection_reasons: ["something odd happened", "R2 concentration: too big"],
      }),
    );

    expect(result).toBe("MODEL");
  });

  it("is deterministic and side-effect free", () => {
    const input = row({ status: "CANCELLED", stage: "RISK", rejection_reasons: ["R5 edge"] });
    expect(classifyOutcome(input)).toBe(classifyOutcome(input));
    // The row is not mutated.
    expect(input.rejection_reasons).toEqual(["R5 edge"]);
  });
});

describe("describeOutcome", () => {
  it("gives a plain sentence for every class it can produce", () => {
    const samples: ClassifiableOutcome[] = [
      row({ status: "REJECTED" }),
      row({ status: "CANCELLED", stage: "HALTED" }),
      row({ status: "FAILED" }),
      row({ status: "FILLED" }),
      row({ status: "NO_OP", action: "HOLD" }),
      row({ status: "STARTED" }),
    ];

    for (const sample of samples) {
      expect(describeOutcome(sample).length).toBeGreaterThan(10);
    }
  });
});

describe("ACTIONABLE_CLASSES", () => {
  it("contains only classes a human can act on", () => {
    // EXPECTED and CONDITIONS are information, not tasks: there is nothing to
    // fix when the market is closed or when the strategy simply did its thing.
    expect(ACTIONABLE_CLASSES).toEqual(["MODEL", "EXECUTION"]);
  });
});
