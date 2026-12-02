import { describe, expect, it } from "vitest";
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
});
