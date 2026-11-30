import type { ReactNode } from "react";
import { Dashboard } from "../components/dashboard/Dashboard";
import { loadDashboardData } from "../lib/supabase/read";

/**
 * Server Component: the ONLY place the dashboard reads data.
 *
 * - Reads go through the ANON Supabase client, so Postgres RLS applies and the
 *   service-role key stays server-side (see lib/supabase/server.ts).
 * - `force-dynamic` prevents a build-time snapshot of balances/positions from
 *   being served stale. Supabase Realtime in Dashboard.tsx is an invalidation
 *   signal only; router.refresh() re-runs THIS component for truth.
 * - loadDashboardData() degrades to a SETUP state instead of throwing, so a
 *   fresh deployment with no env vars still renders an actionable console.
 */
export const dynamic = "force-dynamic";

export default async function DashboardPage(): Promise<ReactNode> {
  const data = await loadDashboardData();
  return <Dashboard initial={data} />;
}
