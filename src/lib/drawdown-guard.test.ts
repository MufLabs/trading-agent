import { describe, expect, it } from "vitest";

import { MAX_DRAWDOWN_HALT_PCT, evaluateDrawdown } from "./drawdown-guard";

describe("evaluateDrawdown (R6)", () => {
  it("is clear at the high-water mark", () => {
    const verdict = evaluateDrawdown({ equityUsd: 10, peakEquityUsd: 10 });

    expect(verdict.status).toBe("OK");
    if (verdict.status === "OK") expect(verdict.drawdownPct).toBe(0);
  });

  it("is clear below the limit", () => {
    const verdict = evaluateDrawdown({ equityUsd: 9.5, peakEquityUsd: 10 });

    expect(verdict.status).toBe("OK");
    if (verdict.status === "OK") expect(verdict.drawdownPct).toBeCloseTo(0.05, 10);
  });

  it("trips exactly at the limit, not only past it", () => {
    // A limit that only fires on the far side of the threshold is a limit that
    // never fires on the number it names.
    const atLimit = 10 * (1 - MAX_DRAWDOWN_HALT_PCT);
    const verdict = evaluateDrawdown({ equityUsd: atLimit, peakEquityUsd: 10 });

    expect(verdict.status).toBe("TRIPPED");
  });

  it("trips well past the limit and reports the depth", () => {
    const verdict = evaluateDrawdown({ equityUsd: 7, peakEquityUsd: 10 });

    expect(verdict.status).toBe("TRIPPED");
    if (verdict.status === "TRIPPED") {
      expect(verdict.drawdownPct).toBeCloseTo(0.3, 10);
      expect(verdict.reason).toContain("R6 drawdown halt");
      expect(verdict.reason).toContain("30.00%");
    }
  });

  it("fails closed when the peak is missing", () => {
    // The alternative -- assuming the account is at its high -- would report a
    // zero drawdown for every account, which is the one bug that makes this
    // guard worse than useless.
    const verdict = evaluateDrawdown({ equityUsd: 10, peakEquityUsd: undefined });

    expect(verdict.status).toBe("UNMEASURABLE");
    if (verdict.status === "UNMEASURABLE") {
      expect(verdict.reason).toContain("not supplied");
    }
  });

  it("fails closed when the peak is zero or negative", () => {
    expect(evaluateDrawdown({ equityUsd: 10, peakEquityUsd: 0 }).status).toBe(
      "UNMEASURABLE",
    );
    expect(evaluateDrawdown({ equityUsd: 10, peakEquityUsd: -5 }).status).toBe(
      "UNMEASURABLE",
    );
  });

  it("fails closed on invalid equity", () => {
    expect(evaluateDrawdown({ equityUsd: Number.NaN, peakEquityUsd: 10 }).status).toBe(
      "UNMEASURABLE",
    );
    expect(evaluateDrawdown({ equityUsd: -1, peakEquityUsd: 10 }).status).toBe(
      "UNMEASURABLE",
    );
  });

  it("never reports a negative drawdown when equity exceeds the peak", () => {
    // Equity above the recorded high happens between snapshot writes. It means
    // the peak is stale, not that the account lost negative money.
    const verdict = evaluateDrawdown({ equityUsd: 12, peakEquityUsd: 10 });

    expect(verdict.status).toBe("OK");
    if (verdict.status === "OK") {
      expect(verdict.drawdownPct).toBe(0);
      expect(verdict.peakEquityUsd).toBe(12);
    }
  });

  it("is pure: the same inputs always give the same verdict", () => {
    const inputs = { equityUsd: 8.2, peakEquityUsd: 10 } as const;
    expect(evaluateDrawdown(inputs)).toEqual(evaluateDrawdown(inputs));
  });
});
