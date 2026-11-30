-- ===========================================================================
-- Row Level Security + Realtime
-- Threat model: the browser holds only the ANON key. It may READ dashboard
-- data but may NEVER write control state or trade history. All mutations go
-- through Next.js Route Handlers using SUPABASE_SERVICE_ROLE_KEY (server-only,
-- bypasses RLS). In production add Supabase Auth and scope these SELECT
-- policies to auth.uid(); for this single-user MVP anon read is intentional.
-- ===========================================================================

alter table public.trades              enable row level security;
alter table public.portfolio_snapshots enable row level security;
alter table public.agent_control       enable row level security;

drop policy if exists "trades_select_readonly" on public.trades;
create policy "trades_select_readonly" on public.trades
  for select to anon, authenticated using (true);

drop policy if exists "portfolio_snapshots_select_readonly" on public.portfolio_snapshots;
create policy "portfolio_snapshots_select_readonly" on public.portfolio_snapshots
  for select to anon, authenticated using (true);

drop policy if exists "agent_control_select_readonly" on public.agent_control;
create policy "agent_control_select_readonly" on public.agent_control
  for select to anon, authenticated using (true);

-- Intentionally NO insert/update/delete policies for anon or authenticated.
-- The kill switch cannot be flipped directly from the browser: it must pass
-- through /api/agent/kill, which authenticates and liquidates in order.

-- Realtime requires full replica identity so UPDATE payloads carry old values.
alter table public.trades        replica identity full;
alter table public.agent_control replica identity full;

-- Idempotently add tables to Supabase's realtime publication.
do $$
declare
  t text;
begin
  foreach t in array array['trades', 'portfolio_snapshots', 'agent_control'] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;
