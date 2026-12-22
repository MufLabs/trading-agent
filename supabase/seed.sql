-- ===========================================================================
-- DEMO SEED — optional, safe to run more than once.
--
-- Purpose: give a fresh dashboard enough history to be understandable without
-- connecting a real Alpaca account. Every row is explicitly `dry_run = true`
-- and `source = 'simulated'`, so nothing here can be mistaken for a real fill.
--
-- Apply AFTER 001_schema.sql, 002_rls_realtime.sql and 003_r5_cost_evidence.sql.
-- In the Supabase SQL editor: paste and run. With psql:
--   psql "$DATABASE_URL" -f supabase/seed.sql
--
-- The rows are deliberately varied: one submitted BUY, one HOLD, one rejected
-- for the whitelist, one rejected by the cost gate, one cancelled by the kill
-- switch, and one invalid LLM output. That is what the console looks like in
-- real operation — most cycles do not end in an order.
-- ===========================================================================

-- 1. Control plane: armed, with a recent cycle.
update public.agent_control
set halted = false,
    halt_reason = null,
    halted_at = null,
    halted_by = 'seed',
    liquidation_status = 'NOT_REQUESTED',
    liquidation_detail = '{}'::jsonb,
    last_cycle_at = now() - interval '7 minutes',
    updated_at = now(),
    updated_by = 'seed'
where id = 1;

-- 2. Trusted portfolio snapshots (simulated, $10 starting capital).
-- `portfolio_snapshots` has no natural unique key, so clear only the demo rows
-- before re-inserting. Real snapshots (any other cycle_id) are untouched.
delete from public.portfolio_snapshots where cycle_id like 'seed-snap-%';

insert into public.portfolio_snapshots
  (as_of, buying_power_usd, equity_usd, currency, positions, source, cycle_id)
values
  (now() - interval '4 days', 10.00, 10.00, 'USD', '[]'::jsonb, 'simulated', 'seed-snap-001'),
  (now() - interval '3 days', 8.00, 10.04, 'USD',
   '[{"ticker":"VOO","quantity":0.00410,"marketValueUsd":2.04,"priceUsd":497.56}]'::jsonb,
   'simulated', 'seed-snap-002'),
  (now() - interval '2 days', 8.00, 10.11, 'USD',
   '[{"ticker":"VOO","quantity":0.00410,"marketValueUsd":2.11,"priceUsd":514.63}]'::jsonb,
   'simulated', 'seed-snap-003'),
  (now() - interval '1 day', 6.50, 10.09, 'USD',
   '[{"ticker":"VOO","quantity":0.00410,"marketValueUsd":2.09,"priceUsd":509.76},{"ticker":"QQQ","quantity":0.00330,"marketValueUsd":1.50,"priceUsd":454.55}]'::jsonb,
   'simulated', 'seed-snap-004'),
  (now() - interval '7 minutes', 6.50, 10.12, 'USD',
   '[{"ticker":"VOO","quantity":0.00410,"marketValueUsd":2.12,"priceUsd":517.07},{"ticker":"QQQ","quantity":0.00330,"marketValueUsd":1.50,"priceUsd":454.55}]'::jsonb,
   'simulated', 'seed-snap-005')
on conflict do nothing;

-- 3. One row per decision cycle. `cycle_id` is unique, so re-running is safe.
insert into public.trades
  (cycle_id, action, ticker, amount_usd, notional_usd, cap_usd_at_decision,
   rationale, status, stage, rejection_reasons, model_provider, model_name,
   raw_output_bytes, alpaca_order_id, client_order_id, dry_run, decided_at,
   round_trip_cost_usd, round_trip_cost_pct, expected_edge_pct)
values
  -- A normal BUY that passed every gate and was logged as a dry-run order.
  ('seed-cycle-001', 'BUY', 'VOO', 2.00, 2.00, 2.00,
   '[TradingAgents/NIM rating=Buy ticker=VOO] Broad-market trend remains above the 60-day average; portfolio manager sized the entry at the full 20% cap.',
   'SUBMITTED', null, '[]'::jsonb, 'tauric-tradingagents', 'meta/llama-3.3-70b-instruct',
   412, null, 'seed-order-001', true, now() - interval '3 days',
   0.0012000000, 0.0006000000, null),

  -- A HOLD: schema-valid, zero capital deployed, no order.
  ('seed-cycle-002', 'HOLD', 'VOO', 0.00, 0.00, 2.00,
   '[TradingAgents/NIM rating=Hold ticker=VOO] No directional conviction; the risk budget is preserved.',
   'NO_OP', null, '["HOLD: validated, zero capital deployed, no order submitted."]'::jsonb,
   'tauric-tradingagents', 'meta/llama-3.3-70b-instruct', 388, null, null, true,
   now() - interval '2 days 18 hours', null, null, null),

  -- A hallucinated ticker: recorded for audit, rejected by R1 and R2.
  ('seed-cycle-003', 'BUY', 'GME', 9.00, 0.00, 2.00,
   'Model proposed a meme stock outside the approved universe.',
   'REJECTED', 'RISK',
   '["R1 whitelist: \"GME\" is not one of VOO, QQQ, SCHD, DIA, SPY. Rejected to prevent penny-stock / unapproved-instrument exposure.", "R2 concentration: $9.00 exceeds 20% of $10.00 buying power (hard cap $2.00)."]'::jsonb,
   'openai', 'gpt-4o-mini', 260, null, null, true,
   now() - interval '2 days 12 hours', null, null, null),

  -- A valid BUY that cannot pay for its own costs: R5 rejects it.
  ('seed-cycle-004', 'BUY', 'QQQ', 2.00, 0.00, 2.00,
   'Trend signal was positive but no measured edge was available to justify the round-trip cost.',
   'CANCELLED', 'RISK',
   '["R5: round-trip cost is $0.0012 (0.060% of notional) but no measured expected edge was supplied; refusing to assume an edge that would justify it."]'::jsonb,
   'tauric-tradingagents', 'meta/llama-3.3-70b-instruct', 401, null, null, true,
   now() - interval '2 days 6 hours', null, null, null),

  -- A covered SELL that passed and was logged as a dry-run order.
  ('seed-cycle-005', 'SELL', 'VOO', 1.50, 1.50, 2.00,
   '[TradingAgents/NIM rating=Sell ticker=VOO] Momentum deteriorated; exiting part of the position while a covered lot exists.',
   'SUBMITTED', null, '[]'::jsonb, 'tauric-tradingagents', 'meta/llama-3.3-70b-instruct',
   433, null, 'seed-order-005', true, now() - interval '1 day 4 hours',
   0.0009000000, 0.0006000000, null),

  -- The kill switch was pressed before reasoning: the cycle never started.
  ('seed-cycle-006', 'BUY', 'SPY', 2.00, 0.00, 2.00,
   'Cycle aborted before any reasoning because the kill switch was active.',
   'CANCELLED', 'HALTED',
   '["Kill switch is active; agent cron cycle aborted before reasoning."]'::jsonb,
   'mock', 'scripted', 0, null, null, true,
   now() - interval '1 day', null, null, null),

  -- The model answered with prose instead of the tool call: validation cancelled.
  ('seed-cycle-007', null, null, null, null, null,
   'The model returned conversational text instead of a strict JSON decision.',
   'CANCELLED', 'VALIDATION',
   '["LLM output is not valid JSON (conversational text is not accepted); cycle cancelled."]'::jsonb,
   'openai', 'gpt-4o-mini', 190, null, null, true,
   now() - interval '8 hours', null, null, null),

  -- A recent approved BUY, so the console has something fresh at the top.
  ('seed-cycle-008', 'BUY', 'SCHD', 1.00, 1.00, 2.00,
   '[TradingAgents/NIM rating=Overweight ticker=SCHD] Dividend-quality exposure added at half the cap; cost gate cleared with the measured edge.',
   'APPROVED', null, '[]'::jsonb, 'tauric-tradingagents', 'meta/llama-3.3-70b-instruct',
   455, null, null, true, now() - interval '7 minutes',
   0.0006000000, 0.0006000000, 0.0012)
on conflict (cycle_id) do nothing;

-- 4. A short note in the audit trail so the demo is self-describing.
comment on table public.trades is
  'One row per agent cycle, upserted on cycle_id as the audit sink emits events. Money is stored as numeric(14,2), never float. Demo rows are dry_run = true.';
