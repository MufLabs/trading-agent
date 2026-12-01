import { describe, expect, it } from "vitest";

import { toChartPayload, type ChartWirePayload } from "./chart-contract";

/**
 * Regression tests for the dashboard crash on 2026-12-01.
 *
 * The route used to type its payload as `gate: { passed: boolean }` and the
 * client cast it to `CandleChartProps`, whose `movingAverages` was camelCase.
 * The real JSON has `moving_averages` and `gate.verdict`, so React died with
 *     TypeError: Cannot read properties of undefined (reading 'fast')
 * TypeScript did not catch it because the two interfaces were unrelated and
 * the cast asserted they matched.
 *
 * These tests use the ACTUAL field names from the harness. If someone renames
 * either side again, they fail.
 */
function wire(overrides: Partial<ChartWirePayload> = {}): ChartWirePayload {
  return {
    ticker: "VOO",
    period: { start: "2020-12-02", end: "2026-11-30" },
    params: { fast_window: 20, slow_window: 60 },
    slices: {
      train: { start: "2020-12-02", end: "2024-07-08" },
      validation: { start: "2024-07-09", end: "2025-09-18" },
      holdout: { start: "2025-09-19", end: "2026-11-30" },
    },
    trades: { train: [], validation: [], holdout: [] },
    moving_averages: {
      fast: [{ date: "2026-11-30", value: 580.1 }],
      slow: [{ date: "2026-11-30", value: 570.4 }],
    },
    candles: [
      { date: "2026-11-30", open: 580, high: 582, low: 578, close: 581 },
    ],
    gate: { verdict: "FAILED", failures: ["train_validation_gap"] },
    ...overrides,
  };
}

describe("toChartPayload", () => {
  it("maps the harness snake_case field to the component camelCase field", () => {
    const out = toChartPayload(wire());

    // This is the exact line that used to be undefined at render time.
    expect(out.movingAverages.fast).toEqual([{ date: "2026-11-30", value: 580.1 }]);
    expect(out.movingAverages.slow).toEqual([{ date: "2026-11-30", value: 570.4 }]);
  });

  it("derives gatePassed from verdict, not from a field that does not exist", () => {
    expect(toChartPayload(wire()).gatePassed).toBe(false);
    expect(toChartPayload(wire({ gate: { verdict: "PASSED", failures: [] } })).gatePassed).toBe(true);
  });

  it("fails closed on an unknown verdict", () => {
    // A missing or misspelt verdict must never be read as a pass.
    expect(toChartPayload(wire({ gate: { verdict: "PASSED ", failures: [] } })).gatePassed).toBe(false);
    expect(toChartPayload(wire({ gate: { verdict: "passing", failures: [] } })).gatePassed).toBe(false);
    expect(toChartPayload(wire({ gate: { verdict: "", failures: [] } })).gatePassed).toBe(false);
  });

  it("keeps candles and slices untouched", () => {
    const input = wire();
    const out = toChartPayload(input);

    expect(out.candles).toBe(input.candles);
    expect(out.slices).toBe(input.slices);
    expect(out.params).toBe(input.params);
  });

  it("does not hand an undefined array to React", () => {
    // An older payload may lack some fields. Empty lines degrade; a crash
    // takes the whole dashboard down.
    const legacy = wire({
      trades: {} as ChartWirePayload["trades"],
      moving_averages: {} as ChartWirePayload["moving_averages"],
    });
    const out = toChartPayload(legacy);

    expect(out.trades.train).toEqual([]);
    expect(out.trades.validation).toEqual([]);
    expect(out.trades.holdout).toEqual([]);
    expect(out.movingAverages.fast).toEqual([]);
    expect(out.movingAverages.slow).toEqual([]);
    expect(out.gatePassed).toBe(false);
  });
});
