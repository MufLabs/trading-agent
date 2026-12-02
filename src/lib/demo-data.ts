import type {
  AgentControlRow,
  PortfolioSnapshotRow,
  TradeRow,
} from "./supabase/schema";

/**
 * DEMO DATA — read-only, zero credentials.
 *
 * Enabled with `DEMO_MODE=true`. It lets the dashboard render a complete,
 * understandable history without a Supabase project, an Alpaca account, or an
 * LLM key. Every row is `dry_run = true` and the snapshot source is
 * `simulated`, so nothing here can be mistaken for a real fill.
 *
 * The data is intentionally varied: a submitted BUY, a HOLD, a whitelist
 * rejection, a cost-gate rejection, a kill-switch cancellation, and an invalid
 * LLM output. That is what the console looks like in real operation — most
 * cycles do not end in an order.
 */

function iso(base: Date, minutesAgo: number): string {
  return new Date(base.getTime() - minutesAgo * 60_000).toISOString();
}

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export interface DemoData {
  readonly control: AgentControlRow;
  readonly trades: readonly TradeRow[];
  readonly snapshot: PortfolioSnapshotRow;
}

export function createDemoData(now: Date = new Date()): DemoData {
  const control: AgentControlRow = {
    id: 1,
    halted: false,
    halt_reason: null,
    halted_at: null,
    halted_by: "seed",
    liquidation_status: "NOT_REQUESTED",
    liquidation_detail: {},
    last_cycle_at: iso(now, 7),
    updated_at: iso(now, 7),
    updated_by: "seed",
  };

  const trades: TradeRow[] = [
    {
      id: uuid(8),
      cycle_id: "demo-cycle-008",
      action: "BUY",
      ticker: "SCHD",
      amount_usd: 1.0,
      notional_usd: 1.0,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: 0.0006,
      round_trip_cost_pct: 0.0006,
      expected_edge_pct: 0.0012,
      rationale:
        "[TradingAgents/NIM rating=Overweight ticker=SCHD] Dividend-quality exposure added just under the cap; the cost gate cleared with the measured edge.",
      status: "APPROVED",
      stage: null,
      rejection_reasons: [],
      model_provider: "tauric-tradingagents",
      model_name: "meta/llama-3.3-70b-instruct",
      raw_output_bytes: 455,
      alpaca_order_id: null,
      client_order_id: null,
      dry_run: true,
      decided_at: iso(now, 7),
      created_at: iso(now, 7),
      updated_at: iso(now, 7),
    },
    {
      id: uuid(7),
      cycle_id: "demo-cycle-007",
      action: null,
      ticker: null,
      amount_usd: null,
      notional_usd: null,
      cap_usd_at_decision: null,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale:
        "The model returned conversational text instead of a strict JSON decision.",
      status: "CANCELLED",
      stage: "VALIDATION",
      rejection_reasons: [
        "LLM output is not valid JSON (conversational text is not accepted); cycle cancelled.",
      ],
      model_provider: "openai",
      model_name: "gpt-4o-mini",
      raw_output_bytes: 190,
      alpaca_order_id: null,
      client_order_id: null,
      dry_run: true,
      decided_at: iso(now, 8 * 60),
      created_at: iso(now, 8 * 60),
      updated_at: iso(now, 8 * 60),
    },
    {
      id: uuid(6),
      cycle_id: "demo-cycle-006",
      action: "BUY",
      ticker: "SPY",
      amount_usd: 2.0,
      notional_usd: 0.0,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale:
        "Cycle aborted before any reasoning because the kill switch was active.",
      status: "CANCELLED",
      stage: "HALTED",
      rejection_reasons: [
        "Kill switch is active; agent cron cycle aborted before reasoning.",
      ],
      model_provider: "mock",
      model_name: "scripted",
      raw_output_bytes: 0,
      alpaca_order_id: null,
      client_order_id: null,
      dry_run: true,
      decided_at: iso(now, 24 * 60),
      created_at: iso(now, 24 * 60),
      updated_at: iso(now, 24 * 60),
    },
    {
      id: uuid(5),
      cycle_id: "demo-cycle-005",
      action: "SELL",
      ticker: "VOO",
      amount_usd: 1.5,
      notional_usd: 1.5,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: 0.0009,
      round_trip_cost_pct: 0.0006,
      expected_edge_pct: null,
      rationale:
        "[TradingAgents/NIM rating=Sell ticker=VOO] Momentum deteriorated; exiting part of the position while a covered lot exists.",
      status: "SUBMITTED",
      stage: null,
      rejection_reasons: [],
      model_provider: "tauric-tradingagents",
      model_name: "meta/llama-3.3-70b-instruct",
      raw_output_bytes: 433,
      alpaca_order_id: null,
      client_order_id: "demo-order-005",
      dry_run: true,
      decided_at: iso(now, 28 * 60),
      created_at: iso(now, 28 * 60),
      updated_at: iso(now, 28 * 60),
    },
    {
      id: uuid(4),
      cycle_id: "demo-cycle-004",
      action: "BUY",
      ticker: "QQQ",
      amount_usd: 2.0,
      notional_usd: 0.0,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale:
        "Trend signal was positive but no measured edge was available to justify the round-trip cost.",
      status: "CANCELLED",
      stage: "RISK",
      rejection_reasons: [
        "R5: round-trip cost is $0.0012 (0.060% of notional) but no measured expected edge was supplied; refusing to assume an edge that would justify it.",
      ],
      model_provider: "tauric-tradingagents",
      model_name: "meta/llama-3.3-70b-instruct",
      raw_output_bytes: 401,
      alpaca_order_id: null,
      client_order_id: null,
      dry_run: true,
      decided_at: iso(now, 54 * 60),
      created_at: iso(now, 54 * 60),
      updated_at: iso(now, 54 * 60),
    },
    {
      id: uuid(3),
      cycle_id: "demo-cycle-003",
      action: "BUY",
      ticker: "GME",
      amount_usd: 9.0,
      notional_usd: 0.0,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale: "Model proposed a meme stock outside the approved universe.",
      status: "REJECTED",
      stage: "RISK",
      rejection_reasons: [
        'R1 whitelist: "GME" is not one of VOO, QQQ, SCHD, DIA, SPY. Rejected to prevent penny-stock / unapproved-instrument exposure.',
        "R2 concentration: $9.00 exceeds 20% of $6.50 buying power (hard cap $1.30).",
      ],
      model_provider: "openai",
      model_name: "gpt-4o-mini",
      raw_output_bytes: 260,
      alpaca_order_id: null,
      client_order_id: null,
      dry_run: true,
      decided_at: iso(now, 60 * 60),
      created_at: iso(now, 60 * 60),
      updated_at: iso(now, 60 * 60),
    },
    {
      id: uuid(2),
      cycle_id: "demo-cycle-002",
      action: "HOLD",
      ticker: "VOO",
      amount_usd: 0.0,
      notional_usd: 0.0,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale:
        "[TradingAgents/NIM rating=Hold ticker=VOO] No directional conviction; the risk budget is preserved.",
      status: "NO_OP",
      stage: null,
      rejection_reasons: [
        "HOLD: validated, zero capital deployed, no order submitted.",
      ],
      model_provider: "tauric-tradingagents",
      model_name: "meta/llama-3.3-70b-instruct",
      raw_output_bytes: 388,
      alpaca_order_id: null,
      client_order_id: null,
      dry_run: true,
      decided_at: iso(now, 66 * 60),
      created_at: iso(now, 66 * 60),
      updated_at: iso(now, 66 * 60),
    },
    {
      id: uuid(1),
      cycle_id: "demo-cycle-001",
      action: "BUY",
      ticker: "VOO",
      amount_usd: 1.3,
      notional_usd: 1.3,
      cap_usd_at_decision: 1.3,
      round_trip_cost_usd: 0.0012,
      round_trip_cost_pct: 0.0006,
      expected_edge_pct: null,
      rationale:
        "[TradingAgents/NIM rating=Buy ticker=VOO] Broad-market trend remains above the 60-day average; the portfolio manager sized the entry at the full 20% cap.",
      status: "SUBMITTED",
      stage: null,
      rejection_reasons: [],
      model_provider: "tauric-tradingagents",
      model_name: "meta/llama-3.3-70b-instruct",
      raw_output_bytes: 412,
      alpaca_order_id: null,
      client_order_id: "demo-order-001",
      dry_run: true,
      decided_at: iso(now, 72 * 60),
      created_at: iso(now, 72 * 60),
      updated_at: iso(now, 72 * 60),
    },
  ];

  const snapshot: PortfolioSnapshotRow = {
    id: 1,
    as_of: iso(now, 7),
    buying_power_usd: 6.5,
    equity_usd: 10.12,
    currency: "USD",
    positions: [
      // Quantities are derived from the closes the chart actually plots
      // (VOO 672.84, QQQ 650.99 on 2026-11-30), so qty x price equals the value
      // shown and a reader cannot catch the panel contradicting the chart.
      { ticker: "VOO", quantity: 0.003151, marketValueUsd: 2.12 },
      { ticker: "QQQ", quantity: 0.002304, marketValueUsd: 1.5 },
    ],
    source: "simulated",
    cycle_id: "demo-snapshot-001",
    created_at: iso(now, 7),
  };

  return { control, trades, snapshot };
}
