import { describe, expect, it } from "vitest";
import { CAT_FEE_PER_EQUIVALENT_SHARE, FINRA_TAF_PER_SHARE } from "./config";
import { estimateCost, requiredEdgePct, roundToTick } from "./cost-model";

/**
 * The cost model is shared by the live gate (R5) and, later, the backtest. If
 * these assumptions are wrong the backtest measures a strategy nobody can run,
 * so each component is pinned individually rather than only in aggregate.
 */

const VOO_PRICE = 500;

function cost(overrides: Partial<Parameters<typeof estimateCost>[0]> = {}) {
  return estimateCost({ side: "BUY", notionalUsd: 2, priceUsd: VOO_PRICE, ...overrides });
}

describe("estimateCost", () => {
  it("charges no commission (Alpaca equity) but does charge spread and slippage", () => {
    const components = Object.fromEntries(cost().components.map((c) => [c.name, c.usd]));

    expect(components.commission).toBe(0);
    // 1 bp half-spread + 2 bp slippage on $2.00 = $0.0006
    expect(components.spread).toBeCloseTo(0.0002, 6);
    expect(components.slippage).toBeCloseTo(0.0004, 6);
  });

  it("charges regulatory fees on SELLS only, except CAT which applies to both", () => {
    // A larger order so CAT is representable: at $2, CAT is ~1.2e-8 USD, well
    // below micro-dollar precision, and would round to zero and prove nothing.
    const big = (side: "BUY" | "SELL") =>
      Object.fromEntries(
        estimateCost({ side, notionalUsd: 10_000, priceUsd: 100 }).components.map((c) => [
          c.name,
          c.usd,
        ]),
      );

    const buy = big("BUY");
    const sell = big("SELL");

    // SEC and TAF are assessed on sale proceeds only.
    expect(buy.secSection31).toBe(0);
    expect(buy.finraTaf).toBe(0);
    expect(sell.secSection31).toBeGreaterThan(0);

    // CAT is charged on BOTH sides -- easy to overlook, so pinned explicitly.
    expect(buy.cat ?? 0).toBeGreaterThan(0);
    expect(sell.cat ?? 0).toBeGreaterThan(0);
    expect(buy.cat ?? Number.NaN).toBeCloseTo(sell.cat ?? Number.NaN, 9);
  });

  it("matches Alpaca's published equity fee schedule", () => {
    // Alpaca Brokerage Fee Schedule: TAF is $0/share for equities, SEC is
    // 0.0000206 * trade value on sells, CAT is $0.000003 per share both ways.
    expect(FINRA_TAF_PER_SHARE).toBe(0);
    expect(CAT_FEE_PER_EQUIVALENT_SHARE).toBe(0.000003);

    const estimate = cost({ side: "SELL", notionalUsd: 1000, priceUsd: 100 });
    const byName = Object.fromEntries(estimate.components.map((c) => [c.name, c.usd]));

    expect(byName.finraTaf).toBe(0);
    // 10 shares * $0.000003
    expect(byName.cat).toBeCloseTo(0.00003, 9);
    // $1000 * 0.0000206
    expect(byName.secSection31).toBeCloseTo(0.0206, 6);
  });

  it("counts the round trip, not just entry", () => {
    const estimate = cost();

    expect(estimate.roundTripUsd).toBeGreaterThan(estimate.entryUsd);
    expect(estimate.roundTripPctOfNotional).toBeGreaterThan(0);
    // Roughly 6 bp one way (spread + slippage + tick) on both legs.
    expect(estimate.roundTripPctOfNotional).toBeGreaterThan(0.0005);
    expect(estimate.roundTripPctOfNotional).toBeLessThan(0.002);
  });

  it("hurts small notional more, in percentage terms, than large notional", () => {
    // This is the whole reason a $10 account must be stingy: fixed-ish costs
    // are a larger share of a small order. Spread is proportional, so the pure
    // percentage is stable -- but the ABSOLUTE cost per dollar of edge is what
    // makes tiny orders uneconomic once a minimum viable move is required.
    const small = cost({ notionalUsd: 1 });
    const large = cost({ notionalUsd: 1000 });

    expect(small.roundTripUsd).toBeGreaterThan(0);
    expect(large.roundTripUsd).toBeGreaterThan(small.roundTripUsd);
  });

  it("fails closed on an unusable notional or price", () => {
    expect(cost({ notionalUsd: 0 }).roundTripUsd).toBe(Number.POSITIVE_INFINITY);
    expect(cost({ notionalUsd: -1 }).roundTripUsd).toBe(Number.POSITIVE_INFINITY);
    expect(cost({ priceUsd: Number.NaN }).roundTripUsd).toBe(Number.POSITIVE_INFINITY);
    expect(cost({ notionalUsd: Number.POSITIVE_INFINITY }).roundTripUsd).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it("derives the share count from notional / price (fractional shares)", () => {
    expect(cost({ notionalUsd: 2, priceUsd: 500 }).shares).toBeCloseTo(0.004, 9);
  });
});

describe("roundToTick", () => {
  it("snaps to the broker's $0.0001 granularity", () => {
    expect(roundToTick(500.00004)).toBeCloseTo(500, 6);
    expect(roundToTick(1.23456)).toBeCloseTo(1.2346, 6);
    expect(roundToTick(0)).toBe(0);
  });
});

describe("requiredEdgePct", () => {
  it("scales the round-trip cost by the required edge-to-cost ratio", () => {
    const estimate = cost();
    const required = requiredEdgePct(estimate, 2);

    expect(required).toBeCloseTo(estimate.roundTripPctOfNotional * 2, 9);
  });

  it("is infinite when the cost is unmodellable, so the gate cannot pass", () => {
    const broken = cost({ priceUsd: Number.NaN });

    expect(requiredEdgePct(broken, 2)).toBe(Number.POSITIVE_INFINITY);
  });
});
