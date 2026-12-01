-- ===========================================================================
-- R5: transaction-cost evidence on every approved order
--
-- The cost gate is only credible if its reasoning is visible after the fact.
-- Without these columns the audit feed shows "APPROVED" with no record of what
-- the trade was expected to clear, so nobody can tell a disciplined trade from
-- a lucky one -- or prove, later, that the gate was even consulted.
--
-- round_trip_cost_usd          what R5 estimated the round trip would cost.
--                              numeric(18,10): the true value on a $2 order is
--                              ~$0.0012, and regulatory components are far
--                              smaller still, so 2 decimal places would round
--                              the number of interest to zero.
-- round_trip_cost_pct          the same cost as a fraction of notional. This is
--                              the number compared against the edge, and it is
--                              scale-invariant, so it is the honest summary.
-- expected_edge_pct            the measured edge the order was approved against.
--                              NULL when no measured edge existed -- and in that
--                              case the order could not have been approved.
--
-- All three are nullable: historical rows predate the gate.
-- ===========================================================================

alter table public.trades
  add column if not exists round_trip_cost_usd numeric(18,10)
    check (round_trip_cost_usd is null or round_trip_cost_usd >= 0),
  add column if not exists round_trip_cost_pct numeric(18,10)
    check (round_trip_cost_pct is null or round_trip_cost_pct >= 0),
  add column if not exists expected_edge_pct numeric(18,10);

comment on column public.trades.round_trip_cost_usd is
  'R5: estimated round-trip transaction cost (spread, slippage, SEC, TAF, CAT, tick rounding).';
comment on column public.trades.round_trip_cost_pct is
  'R5: round-trip cost as a fraction of notional; the hurdle the edge must clear.';
comment on column public.trades.expected_edge_pct is
  'R5: measured expected gross return used to approve the order. NULL => no edge was measured.';
