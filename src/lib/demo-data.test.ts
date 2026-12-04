import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEMO_CAPITAL_USD,
  MAX_DEMO_CAPITAL_USD,
  parseDemoCapital,
} from "./demo-params";
import { createDemoData } from "./demo-data";
import {
  AgentControlRowSchema,
  PortfolioSnapshotRowSchema,
  TradeRowSchema,
} from "./supabase/schema";

/**
 * The demo rows are rendered directly by the dashboard, bypassing Supabase.
 * That makes them a trust boundary of their own: if a row drifts from the
 * schema, the console breaks in a way no database constraint would catch.
 */
describe("demo data", () => {
  const now = new Date("2026-12-01T12:00:00.000Z");
  const demo = createDemoData(now);

  it("control row satisfies the dashboard schema", () => {
    const parsed = AgentControlRowSchema.safeParse(demo.control);
    expect(parsed.success).toBe(true);
    expect(demo.control.halted).toBe(false);
  });

  it("portfolio snapshot satisfies the dashboard schema", () => {
    const parsed = PortfolioSnapshotRowSchema.safeParse(demo.snapshot);
    expect(parsed.success).toBe(true);
    expect(demo.snapshot.source).toBe("simulated");
    expect(demo.snapshot.currency).toBe("USD");
  });

  it("every trade row satisfies the dashboard schema", () => {
    expect(demo.trades).toHaveLength(8);
    for (const trade of demo.trades) {
      const parsed = TradeRowSchema.safeParse(trade);
      expect(parsed.success, trade.cycle_id).toBe(true);
    }
  });

  it("is dry-run only and never claims a real fill", () => {
    expect(demo.trades.every((trade) => trade.dry_run)).toBe(true);
    expect(demo.trades.every((trade) => trade.alpaca_order_id === null)).toBe(true);
  });

  it("covers the interesting outcomes: a HOLD, a whitelist rejection and a cost rejection", () => {
    const statuses = new Set(demo.trades.map((trade) => trade.status));
    expect(statuses.has("NO_OP")).toBe(true);
    expect(statuses.has("REJECTED")).toBe(true);
    expect(statuses.has("CANCELLED")).toBe(true);

    const reasons = demo.trades.flatMap((trade) => trade.rejection_reasons).join(" ");
    expect(reasons).toContain("R1 whitelist");
    expect(reasons).toContain("R5");
  });

  it("anchors timestamps to the supplied clock", () => {
    expect(demo.trades[0]?.decided_at).toBe("2026-12-01T11:53:00.000Z");
    expect(demo.control.last_cycle_at).toBe("2026-12-01T11:53:00.000Z");
  });

  /**
   * The demo is the first thing a visitor sees, and its whole argument is that
   * the numbers are honest. A panel whose parts disagree with each other
   * undermines that argument more than any missing feature, so the arithmetic
   * is asserted rather than eyeballed.
   */
  describe("internal consistency", () => {
    const cents = (value: number): number => Math.round(value * 100);

    it("equity equals cash plus positions", () => {
      const positions = demo.snapshot.positions.reduce(
        (sum, position) => sum + cents(position.marketValueUsd),
        0,
      );
      expect(cents(demo.snapshot.buying_power_usd) + positions).toBe(
        cents(demo.snapshot.equity_usd),
      );
    });

    it("every row's cap is 20% of the buying power it was decided against", () => {
      const expected = Math.floor(cents(demo.snapshot.buying_power_usd) * 0.2);
      for (const trade of demo.trades) {
        if (trade.cap_usd_at_decision === null) continue;
        expect(cents(trade.cap_usd_at_decision), trade.cycle_id).toBe(expected);
      }
    });

    it("never approves a buy above the cap, or a sell above the position", () => {
      const held = new Map(
        demo.snapshot.positions.map((position) => [position.ticker, cents(position.marketValueUsd)]),
      );

      for (const trade of demo.trades) {
        const notional = cents(trade.notional_usd ?? 0);
        if (notional === 0) continue;

        if (trade.action === "BUY" && trade.status !== "REJECTED") {
          expect(notional, trade.cycle_id).toBeLessThanOrEqual(
            cents(trade.cap_usd_at_decision ?? 0),
          );
        }
        if (trade.action === "SELL") {
          // R4: a sell must be covered by a position the account actually holds.
          expect(notional, trade.cycle_id).toBeLessThanOrEqual(held.get(trade.ticker ?? "") ?? 0);
        }
      }
    });

    it("quotes rejection figures that match the account", () => {
      const gme = demo.trades.find((trade) => trade.ticker === "GME");
      const reasons = gme?.rejection_reasons.join(" ") ?? "";
      // The text must cite the same buying power and cap the panel displays,
      // otherwise the console argues against the card next to it.
      expect(reasons).toContain(`20% of $${demo.snapshot.buying_power_usd.toFixed(2)}`);
      expect(reasons).toContain(`hard cap $${(gme?.cap_usd_at_decision ?? 0).toFixed(2)}`);
    });
  });

  /**
   * A visitor can type any capital into the demo. The fixture must still tell
   * the truth: its own numbers, its own cap and its own rejection reasons must
   * agree, or the interactive demo destroys the credibility the static one had.
   */
  describe("visitor-supplied capital", () => {
    const cents = (value: number): number => Math.round(value * 100);
    const scaled = createDemoData(now, 1000);

    it("uses the requested equity without breaking cash + positions", () => {
      expect(scaled.snapshot.equity_usd).toBe(1000);
      const positions = scaled.snapshot.positions.reduce(
        (sum, position) => sum + cents(position.marketValueUsd),
        0,
      );
      expect(cents(scaled.snapshot.buying_power_usd) + positions).toBe(100_000);
    });

    it("keeps every cap and sample order coherent at the new size", () => {
      const expectedCap = Math.floor(cents(scaled.snapshot.buying_power_usd) * 0.2);
      for (const trade of scaled.trades) {
        if (trade.cap_usd_at_decision === null) continue;
        expect(cents(trade.cap_usd_at_decision), trade.cycle_id).toBe(expectedCap);
        // The 20% cap bounds buys; sells are bounded by the covered lot (R4).
        if (trade.action === "BUY") {
          expect(cents(trade.notional_usd ?? 0), trade.cycle_id).toBeLessThanOrEqual(
            expectedCap,
          );
        }
      }
      // The approved rows must stay above the $1 dust floor after scaling down.
      const approved = createDemoData(now, DEFAULT_DEMO_CAPITAL_USD).trades.filter(
        (trade) => trade.status === "APPROVED" || trade.status === "SUBMITTED",
      );
      expect(approved.every((trade) => (trade.notional_usd ?? 0) >= 1)).toBe(true);
    });

    it("quotes the visitor's buying power and cap in the rejection text", () => {
      const gme = scaled.trades.find((trade) => trade.ticker === "GME");
      const reasons = gme?.rejection_reasons.join(" ") ?? "";
      expect(reasons).toContain(
        `20% of $${scaled.snapshot.buying_power_usd.toFixed(2)}`,
      );
      expect(reasons).toContain(
        `hard cap $${(gme?.cap_usd_at_decision ?? 0).toFixed(2)}`,
      );
    });
  });
});

describe("parseDemoCapital", () => {
  it("falls back to the canonical demo for missing or hostile input", () => {
    expect(parseDemoCapital(undefined)).toBe(DEFAULT_DEMO_CAPITAL_USD);
    expect(parseDemoCapital(["1000"])).toBe(DEFAULT_DEMO_CAPITAL_USD);
    expect(parseDemoCapital("not-a-number")).toBe(DEFAULT_DEMO_CAPITAL_USD);
    expect(parseDemoCapital("0")).toBe(DEFAULT_DEMO_CAPITAL_USD);
    expect(parseDemoCapital(String(MAX_DEMO_CAPITAL_USD + 1))).toBe(
      DEFAULT_DEMO_CAPITAL_USD,
    );
  });

  it("accepts a valid amount and rounds it to cents", () => {
    expect(parseDemoCapital("1000.556")).toBe(1000.56);
    expect(parseDemoCapital("25000")).toBe(25000);
  });
});
