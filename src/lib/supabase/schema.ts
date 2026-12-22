import { z } from "zod";

/**
 * ===========================================================================
 * SHARED SUPABASE ROW SCHEMAS (import-safe from Server AND Client Components)
 * ===========================================================================
 *
 * Supabase / PostgREST is an EXTERNAL boundary just like the LLM or the broker:
 * realtime payloads, REST responses and `numeric` columns (which arrive as
 * STRINGS) are all untrusted until parsed here. This module is deliberately
 * free of `server-only`, secrets and SDK imports so the browser can validate
 * realtime events with exactly the same rules as the server.
 */

export const LIQUIDATION_STATUSES = [
  "NOT_REQUESTED",
  "PENDING",
  "COMPLETED",
  "PARTIAL",
  "FAILED",
  "NO_POSITIONS",
  "DRY_RUN",
] as const;

export const TRADE_STATUSES = [
  "STARTED",
  "APPROVED",
  "SUBMITTED",
  "FILLED",
  "NO_OP",
  "CANCELLED",
  "REJECTED",
  "FAILED",
  "LIQUIDATED",
] as const;

export const TRADE_ACTIONS_DB = ["BUY", "SELL", "HOLD", "LIQUIDATE"] as const;

/** `numeric(14,2)` columns are returned as decimal strings by PostgREST. */
const NumericColumn = z.coerce.number().finite().nonnegative();

/** Positions are stored as a jsonb array on portfolio_snapshots. */
export const StoredPositionsSchema = z
  .array(
    z.object({
      ticker: z.string().min(1).max(12),
      quantity: z.coerce.number().finite(),
      marketValueUsd: z.coerce.number().finite().nonnegative(),
    }),
  )
  .max(500)
  .catch([]);

export const AgentControlRowSchema = z.object({
  id: z.number().int(),
  halted: z.boolean(),
  halt_reason: z.string().nullable(),
  halted_at: z.string().nullable(),
  halted_by: z.string(),
  liquidation_status: z.enum(LIQUIDATION_STATUSES),
  liquidation_detail: z.record(z.unknown()).catch({}),
  last_cycle_at: z.string().nullable(),
  updated_at: z.string(),
  updated_by: z.string(),
});

/** One row per agent cycle -- the console-style rationale feed. */
export const TradeRowSchema = z.object({
  id: z.string(),
  cycle_id: z.string(),
  action: z.enum(TRADE_ACTIONS_DB).nullable(),
  ticker: z.string().nullable(),
  amount_usd: NumericColumn.nullable(),
  notional_usd: NumericColumn.nullable(),
  cap_usd_at_decision: NumericColumn.nullable(),
  // R5 evidence (migration 003). Nullable: rows written before the cost gate
  // existed carry no values.
  round_trip_cost_usd: NumericColumn.nullable(),
  round_trip_cost_pct: NumericColumn.nullable(),
  expected_edge_pct: NumericColumn.nullable(),
  rationale: z.string().catch(""),
  status: z.enum(TRADE_STATUSES).catch("STARTED"),
  stage: z.string().nullable().catch(null),
  rejection_reasons: z.array(z.string()).catch([]),
  model_provider: z.string().nullable().catch(null),
  model_name: z.string().nullable().catch(null),
  raw_output_bytes: z.number().int().nullable().catch(null),
  alpaca_order_id: z.string().nullable().catch(null),
  client_order_id: z.string().nullable().catch(null),
  dry_run: z.boolean().catch(false),
  decided_at: z.string().catch(""),
  created_at: z.string().catch(""),
  updated_at: z.string().catch(""),
});

export const PortfolioSnapshotRowSchema = z.object({
  id: z.number().int(),
  as_of: z.string(),
  buying_power_usd: NumericColumn,
  equity_usd: NumericColumn,
  currency: z.literal("USD").catch("USD"),
  positions: StoredPositionsSchema,
  source: z.enum(["alpaca-paper", "simulated", "manual"]).catch("alpaca-paper"),
  cycle_id: z.string().nullable().catch(null),
  created_at: z.string().catch(""),
});

export type AgentControlRow = z.infer<typeof AgentControlRowSchema>;
export type TradeRow = z.infer<typeof TradeRowSchema>;
export type PortfolioSnapshotRow = z.infer<typeof PortfolioSnapshotRowSchema>;
export type StoredPosition = z.infer<typeof StoredPositionsSchema>[number];

/** Defensive parse helper: a malformed row becomes null, never a crash. */
export function parseRow<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
): z.infer<S> | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? (parsed.data as z.infer<S>) : null;
}

export function parseRows<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
): z.infer<S>[] {
  if (!Array.isArray(value)) return [];
  const out: z.infer<S>[] = [];
  for (const entry of value) {
    const parsed = schema.safeParse(entry);
    if (parsed.success) out.push(parsed.data as z.infer<S>);
  }
  return out;
}
