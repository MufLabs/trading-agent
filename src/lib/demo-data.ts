import { MAX_ALLOCATION_PCT } from "./config";
import { DEFAULT_DEMO_CAPITAL_USD } from "./demo-params";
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
 * `capitalUsd` scales the whole fixture from a visitor-supplied equity. It is
 * PRESENTATION ONLY: no broker, database or risk decision runs on this path.
 * The scaling keeps the account arithmetic true at every size — cash plus
 * positions equals equity, and every cap is 20% of the buying power shown.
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

function cents(value: number): number {
  return Math.round(value * 100);
}

function dollars(valueInCents: number): number {
  return valueInCents / 100;
}

/** Six decimals are enough for fractional ETF quantities up to $1M equity. */
function quantity(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Sub-cent costs are stored as raw USD, not as cents. */
function scaledCost(baseUsd: number, factor: number): number {
  return Math.round(baseUsd * factor * 1_000_000) / 1_000_000;
}

const BASE_EQUITY_USD = DEFAULT_DEMO_CAPITAL_USD;
const FULL_CAP_BUY_USD = 1.3;
const GME_PROPOSAL_USD = 9;

/**
 * The closes the chart actually plots (2026-11-30). Quantities are derived
 * from them so `qty x price` equals the value shown in the positions panel.
 */
const REFERENCE_PRICE: Readonly<Record<string, number>> = {
  VOO: 672.84,
  QQQ: 658.15,
  SCHD: 35.44,
  SPY: 732.92,
  DIA: 507.43,
};

const BASE_POSITIONS = [
  { ticker: "VOO", marketValueUsd: 2.12 },
  { ticker: "QQQ", marketValueUsd: 1.5 },
] as const;

export interface DemoData {
  readonly control: AgentControlRow;
  readonly trades: readonly TradeRow[];
  readonly snapshot: PortfolioSnapshotRow;
}

export function createDemoData(
  now: Date = new Date(),
  capitalUsd: number = DEFAULT_DEMO_CAPITAL_USD,
): DemoData {
  const factor = capitalUsd / BASE_EQUITY_USD;
  const equityCents = cents(capitalUsd);
  const positionCents = BASE_POSITIONS.map((position) =>
    cents(position.marketValueUsd * factor),
  );
  // Derive cash as the remainder so equity == cash + positions to the cent.
  const buyingPowerCents =
    equityCents - positionCents.reduce((sum, value) => sum + value, 0);
  const capCents = Math.floor(buyingPowerCents * MAX_ALLOCATION_PCT);
  const buyingPowerUsd = dollars(buyingPowerCents);
  const capUsd = dollars(capCents);

  const scaleAmount = (baseUsd: number): number => dollars(cents(baseUsd * factor));
  const amount = (baseUsd: number): number =>
    baseUsd === FULL_CAP_BUY_USD ? capUsd : scaleAmount(baseUsd);
  const cost = (baseUsd: number): number => scaledCost(baseUsd, factor);
  const fmt = (value: number): string => `$${value.toFixed(2)}`;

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
      amount_usd: scaleAmount(1),
      notional_usd: scaleAmount(1),
      cap_usd_at_decision: capUsd,
      round_trip_cost_usd: cost(0.0006),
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
      amount_usd: amount(2),
      notional_usd: 0,
      cap_usd_at_decision: capUsd,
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
      amount_usd: amount(1.5),
      notional_usd: amount(1.5),
      cap_usd_at_decision: capUsd,
      round_trip_cost_usd: cost(0.0009),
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
      amount_usd: amount(2),
      notional_usd: 0,
      cap_usd_at_decision: capUsd,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale:
        "Trend signal was positive but no measured edge was available to justify the round-trip cost.",
      status: "CANCELLED",
      stage: "RISK",
      rejection_reasons: [
        `R5: round-trip cost is ${fmt(cost(0.0012))} (0.060% of notional) but no measured expected edge was supplied; refusing to assume an edge that would justify it.`,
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
      amount_usd: amount(GME_PROPOSAL_USD),
      notional_usd: 0,
      cap_usd_at_decision: capUsd,
      round_trip_cost_usd: null,
      round_trip_cost_pct: null,
      expected_edge_pct: null,
      rationale: "Model proposed a meme stock outside the approved universe.",
      status: "REJECTED",
      stage: "RISK",
      rejection_reasons: [
        'R1 whitelist: "GME" is not one of VOO, QQQ, SCHD, DIA, SPY. Rejected to prevent penny-stock / unapproved-instrument exposure.',
        `R2 concentration: ${fmt(amount(GME_PROPOSAL_USD))} exceeds ` +
          `${(MAX_ALLOCATION_PCT * 100).toFixed(0)}% of ${fmt(buyingPowerUsd)} ` +
          `buying power (hard cap ${fmt(capUsd)}).`,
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
      amount_usd: 0,
      notional_usd: 0,
      cap_usd_at_decision: capUsd,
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
      amount_usd: capUsd,
      notional_usd: capUsd,
      cap_usd_at_decision: capUsd,
      round_trip_cost_usd: cost(0.0012),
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
    buying_power_usd: buyingPowerUsd,
    equity_usd: dollars(equityCents),
    currency: "USD",
    positions: BASE_POSITIONS.map((position, index) => {
      const valueUsd = dollars(positionCents[index] ?? 0);
      const priceUsd = REFERENCE_PRICE[position.ticker] ?? 1;
      return {
        ticker: position.ticker,
        quantity: quantity(valueUsd / priceUsd),
        marketValueUsd: valueUsd,
      };
    }),
    source: "simulated",
    cycle_id: "demo-snapshot-001",
    created_at: iso(now, 7),
  };

  return { control, trades, snapshot };
}
