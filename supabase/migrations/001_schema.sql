-- ===========================================================================
-- Autonomous Financial Trading Agent - initial schema (Supabase / PostgreSQL)
-- Apply in order: 001_schema.sql then 002_rls_realtime.sql
-- ===========================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. agent_control : SINGLETON control-plane row for the kill switch
--    `check (id = 1)` makes it impossible to accidentally create a second,
--    conflicting "is the agent halted?" row.
-- ---------------------------------------------------------------------------
create table if not exists public.agent_control (
  id                 integer      primary key default 1 check (id = 1),
  halted             boolean      not null default false,
  halt_reason        text,
  halted_at          timestamptz,
  halted_by          text         not null default 'system',
  liquidation_status text         not null default 'NOT_REQUESTED'
    check (liquidation_status in
      ('NOT_REQUESTED', 'PENDING', 'COMPLETED', 'PARTIAL', 'FAILED',
       'NO_POSITIONS', 'DRY_RUN')),
  liquidation_detail jsonb        not null default '{}'::jsonb,
  last_cycle_at      timestamptz,
  updated_at         timestamptz  not null default now(),
  updated_by         text         not null default 'system'
);

comment on table public.agent_control is
  'Singleton kill-switch state. The worker reads `halted` at cycle start, before risk evaluation, and immediately before submitting an order.';
comment on column public.agent_control.liquidation_status is
  'Halt is persisted FIRST. Liquidation is best-effort afterwards; a failure never clears the halt flag.';

-- Seed the one and only row.
insert into public.agent_control (id) values (1)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. portfolio_snapshots : point-in-time trusted account state
-- ---------------------------------------------------------------------------
create table if not exists public.portfolio_snapshots (
  id               bigint       generated always as identity primary key,
  as_of            timestamptz  not null default now(),
  buying_power_usd numeric(14,2) not null check (buying_power_usd >= 0),
  equity_usd       numeric(14,2) not null check (equity_usd >= 0),
  currency         text         not null default 'USD' check (currency = 'USD'),
  positions        jsonb        not null default '[]'::jsonb
    check (jsonb_typeof(positions) = 'array'),
  source           text         not null default 'alpaca-paper'
    check (source in ('alpaca-paper', 'simulated', 'manual')),
  cycle_id         text,
  created_at       timestamptz  not null default now()
);

create index if not exists portfolio_snapshots_as_of_idx
  on public.portfolio_snapshots (as_of desc);

comment on table public.portfolio_snapshots is
  'Immutable history of account buying power, equity and open positions. Written once per decision cycle and once per kill-switch liquidation.';

-- ---------------------------------------------------------------------------
-- 3. trades : ONE ROW PER DECISION CYCLE (including HOLD / rejected / cancelled)
--    The dashboard feed shows the LLM rationale for EVERY historical decision,
--    not just filled orders, so rejections and no-ops are first-class rows.
-- ---------------------------------------------------------------------------
create table if not exists public.trades (
  id                  uuid         primary key default gen_random_uuid(),
  cycle_id            text         not null unique,
  action              text
    check (action is null or action in ('BUY', 'SELL', 'HOLD', 'LIQUIDATE')),
  -- NOTE: deliberately NOT constrained to the ETF whitelist. Rejected decisions
  -- (e.g. a hallucinated "GME") must be recorded for audit and for the feed.
  -- The whitelist is enforced in application code, never reconstituted here.
  ticker              text
    check (ticker is null or ticker ~ '^[A-Z]{1,5}$'),
  amount_usd          numeric(14,2) check (amount_usd is null or amount_usd >= 0),
  notional_usd        numeric(14,2) check (notional_usd is null or notional_usd >= 0),
  cap_usd_at_decision numeric(14,2),
  rationale           text         not null default '',
  status              text         not null default 'STARTED'
    check (status in
      ('STARTED', 'APPROVED', 'SUBMITTED', 'FILLED', 'NO_OP',
       'CANCELLED', 'REJECTED', 'FAILED', 'LIQUIDATED')),
  stage               text,
  rejection_reasons   jsonb        not null default '[]'::jsonb
    check (jsonb_typeof(rejection_reasons) = 'array'),
  model_provider      text,
  model_name          text,
  raw_output_bytes    integer,
  alpaca_order_id     text,
  client_order_id     text         unique,
  -- AGENT_DRY_RUN orders are logged but never reach Alpaca. Keep them in the
  -- feed, clearly flagged, so a paper rehearsal cannot be mistaken for a fill.
  dry_run             boolean      not null default false,
  decided_at          timestamptz  not null default now(),
  created_at          timestamptz  not null default now(),
  updated_at          timestamptz  not null default now()
);

create index if not exists trades_created_at_idx on public.trades (created_at desc);
create index if not exists trades_status_idx     on public.trades (status);

comment on table public.trades is
  'One row per agent cycle, upserted on cycle_id as the audit sink emits events. Money is stored as numeric(14,2), never float.';

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trades_touch_updated_at on public.trades;
create trigger trades_touch_updated_at
  before update on public.trades
  for each row execute function public.touch_updated_at();

drop trigger if exists agent_control_touch_updated_at on public.agent_control;
create trigger agent_control_touch_updated_at
  before update on public.agent_control
  for each row execute function public.touch_updated_at();
