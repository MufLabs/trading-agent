import { describe, expect, it } from "vitest";

import {
  axisTicks,
  bodyWidth,
  holdoutShade,
  indexAtX,
  priceScale,
  sliceByRange,
  tickIndices,
  xFor,
  yFor,
  type Candle,
} from "./chart-geometry";

function candle(date: string, o: number, h: number, l: number, c: number): Candle {
  return { date, open: o, high: h, low: l, close: c };
}

describe("priceScale", () => {
  it("covers every wick, not just the bodies", () => {
    // A body-only scale is the classic charting bug: the wicks carry the real
    // volatility and cropping them makes a scary month look calm.
    const scale = priceScale([candle("2024-01-02", 100, 130, 70, 105)]);
    expect(scale.min).toBeLessThan(70);
    expect(scale.max).toBeGreaterThan(130);
  });

  it("pads the range instead of clamping to the extremes", () => {
    const scale = priceScale([candle("2024-01-02", 100, 110, 90, 100)], 0.1);
    // 20 span, 10% pad each side -> 88..112
    expect(scale.min).toBeCloseTo(88, 5);
    expect(scale.max).toBeCloseTo(112, 5);
  });

  it("handles a perfectly flat series without dividing by zero", () => {
    // A halted or single-bar series has zero span. Without a guard the y
    // coordinates become NaN and the chart renders nothing at all.
    const scale = priceScale([candle("2024-01-02", 100, 100, 100, 100)]);
    expect(Number.isFinite(scale.span)).toBe(true);
    expect(scale.span).toBeGreaterThan(0);
    expect(Number.isFinite(yFor(100, scale, 0, 300))).toBe(true);
  });

  it("returns a usable scale for an empty series", () => {
    const scale = priceScale([]);
    expect(Number.isFinite(scale.span)).toBe(true);
    expect(scale.span).toBeGreaterThan(0);
  });
});

describe("yFor", () => {
  const scale = { min: 100, max: 200, span: 100 };

  it("puts the maximum at the top of the plot", () => {
    expect(yFor(200, scale, 10, 300)).toBeCloseTo(10, 5);
  });

  it("puts the minimum at the bottom of the plot", () => {
    expect(yFor(100, scale, 10, 300)).toBeCloseTo(310, 5);
  });

  it("is monotonically decreasing in price", () => {
    // SVG y grows downward; a sign error here would flip the chart vertically,
    // which looks plausible enough that nobody notices.
    const high = yFor(180, scale, 0, 300);
    const low = yFor(120, scale, 0, 300);
    expect(high).toBeLessThan(low);
  });
});

describe("xFor", () => {
  it("centres the first and last bars inside their slots", () => {
    const first = xFor(0, 10, 0, 100);
    const last = xFor(9, 10, 0, 100);
    expect(first).toBeCloseTo(5, 5);
    expect(last).toBeCloseTo(95, 5);
  });

  it("spaces bars evenly by index, not by date", () => {
    const a = xFor(1, 10, 0, 100) - xFor(0, 10, 0, 100);
    const b = xFor(9, 10, 0, 100) - xFor(8, 10, 0, 100);
    expect(a).toBeCloseTo(b, 8);
  });

  it("is safe for an empty series", () => {
    expect(Number.isFinite(xFor(0, 0, 10, 100))).toBe(true);
  });
});

describe("bodyWidth", () => {
  it("never renders a sub-pixel body", () => {
    // 1,500 bars in a narrow panel gives a fraction of a pixel per slot, which
    // many renderers draw as nothing at all.
    expect(bodyWidth(1505, 600)).toBeGreaterThanOrEqual(1);
  });

  it("never dominates the slot on a sparse chart", () => {
    expect(bodyWidth(3, 600)).toBeLessThanOrEqual(9);
  });
});

describe("sliceByRange", () => {
  const series = Array.from({ length: 24 }, (_, i) => {
    const month = String((i % 12) + 1).padStart(2, "0");
    const year = i < 12 ? "2024" : "2025";
    return { date: `${year}-${month}-01`, value: i };
  });

  it("returns everything for the Todo range", () => {
    expect(sliceByRange(series, null)).toHaveLength(24);
  });

  it("keeps the last N calendar months", () => {
    // The cutoff is inclusive, so "3 months back from December" starts at
    // October and yields Oct, Nov, Dec -- but the series begins 2024-01, and
    // the last entry is 2025-12, so the cutoff lands at 2025-09 and includes
    // four month-starts. Asserting the boundary rather than a count keeps this
    // test about the rule instead of about the fixture's arithmetic.
    const out = sliceByRange(series, 3);
    expect(out[0]?.date).toBe("2025-09-01");
    expect(out[out.length - 1]?.date).toBe("2025-12-01");
  });

  it("drops months older than the cutoff", () => {
    // The complement of the test above: everything before the boundary is gone.
    const out = sliceByRange(series, 3);
    const dates = out.map((r) => r.date);
    expect(dates).not.toContain("2025-08-01");
    expect(dates).not.toContain("2024-01-01");
  });

  it("includes the final bar unconditionally", () => {
    // The most recent bar must never be dropped: the chart is often read to
    // answer "what happened last", and a missing last bar is misleading.
    const out = sliceByRange(series, 1);
    expect(out[out.length - 1]?.date).toBe("2025-12-01");
  });

  it("falls back to the full series when the range predates it", () => {
    const out = sliceByRange(series, 500);
    expect(out).toHaveLength(24);
  });

  it("is safe on an empty series", () => {
    expect(sliceByRange([], 6)).toHaveLength(0);
  });
});

describe("holdoutShade", () => {
  const candles = [
    candle("2025-01-02", 1, 2, 0.5, 1.5),
    candle("2025-06-02", 1, 2, 0.5, 1.5),
    candle("2026-01-02", 1, 2, 0.5, 1.5),
    candle("2026-06-02", 1, 2, 0.5, 1.5),
  ];

  it("starts shading at the first holdout bar", () => {
    const shade = holdoutShade(candles, "2026-01-02", 0, 400);
    expect(shade).not.toBeNull();
    expect(shade?.startX).toBeCloseTo(200, 5);
    expect(shade?.width).toBeCloseTo(200, 5);
  });

  it("returns null when the holdout is off-screen", () => {
    // Shading a region that contains no holdout bars would be a false claim
    // about which data was unseen.
    const early = [candle("2025-01-02", 1, 2, 0.5, 1.5)];
    expect(holdoutShade(early, "2026-01-02", 0, 400)).toBeNull();
  });

  it("returns null when no holdout date is known", () => {
    expect(holdoutShade(candles, "", 0, 400)).toBeNull();
  });
});

describe("tickIndices", () => {
  it("includes both ends of the visible range", () => {
    const ticks = tickIndices(250, 6);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(249);
  });

  it("never returns duplicate indices", () => {
    for (const n of [1, 2, 5, 7, 12, 100, 1505]) {
      const ticks = tickIndices(n, 6);
      expect(new Set(ticks).size).toBe(ticks.length);
    }
  });

  it("keeps ticks within bounds", () => {
    for (const n of [1, 3, 40, 1505]) {
      for (const t of tickIndices(n, 6)) {
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThan(n);
      }
    }
  });

  it("is empty for an empty series", () => {
    expect(tickIndices(0)).toHaveLength(0);
  });
});

describe("indexAtX", () => {
  it("maps a pointer inside the plot to a bar", () => {
    expect(indexAtX(50, 0, 0, 100, 10)).toBe(5);
    expect(indexAtX(0, 0, 0, 100, 10)).toBe(0);
  });

  it("returns null outside the plot", () => {
    // Returning 0 here instead of null would make the tooltip stick to the
    // first bar whenever the pointer leaves the chart.
    expect(indexAtX(-5, 0, 0, 100, 10)).toBeNull();
    expect(indexAtX(120, 0, 0, 100, 10)).toBeNull();
  });

  it("accounts for the left gutter", () => {
    expect(indexAtX(60, 0, 10, 100, 10)).toBe(5);
  });
});

/** `n` consecutive calendar days starting at `start`, shaped like a candle. */
function dayRun(n: number, start: string): Candle[] {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => {
    const date = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    return { date, open: 100, high: 101, low: 99, close: 100 };
  });
}

describe("axisTicks", () => {
  it("never prints the same label twice", () => {
    // Regression: the 1A view (84 bars) placed ticks on 3 Aug and 21 Aug and
    // labelled both "Aug 26", so the axis appeared to contain one month twice.
    const ticks = axisTicks(dayRun(84, "2026-08-03"));
    const labels = ticks.map((t) => t.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("uses the day on a short span, where the day is what varies", () => {
    const ticks = axisTicks(dayRun(84, "2026-08-03"));
    expect(ticks[0]?.label).toBe("3 Aug");
  });

  it("uses the month on a multi-year span, where the day is noise", () => {
    const ticks = axisTicks(dayRun(1505, "2020-12-02"));
    expect(ticks[0]?.label).toMatch(/^[A-Z][a-z]{2} \d{2}$/);
    expect(new Set(ticks.map((t) => t.label)).size).toBe(ticks.length);
  });

  it("stays unique when the last tick snaps to the final bar", () => {
    // tickIndices replaces the tail tick rather than appending, so the final
    // label is the newest bar. The month-collision fallback in axisTicks is a
    // guard for future formats, not something daily data can reach.
    const ticks = axisTicks(dayRun(800, "2020-01-01"));
    expect(new Set(ticks.map((t) => t.label)).size).toBe(ticks.length);
    expect(ticks[ticks.length - 1]?.index).toBe(799);
  });

  it("returns nothing for an empty series", () => {
    expect(axisTicks([])).toEqual([]);
  });
});
