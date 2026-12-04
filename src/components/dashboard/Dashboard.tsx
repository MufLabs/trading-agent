"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createBrowserSupabaseClient,
  isSupabaseBrowserConfigured,
} from "../../lib/supabase/browser";
import type { DashboardData } from "../../lib/supabase/read";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { AccountSummary } from "./AccountSummary";
import { AdminSecretInput } from "./AdminSecretInput";
import { BacktestChart } from "../chart/BacktestChart";
import { CycleTrigger } from "./CycleTrigger";
import { DemoCapitalControl } from "./DemoCapitalControl";
import { KillSwitch } from "./KillSwitch";
import { RationaleFeed } from "./RationaleFeed";
import { StatusBanner } from "./StatusBanner";

export interface DashboardProps {
  /** Fetched by the Server Component; refreshed via router.refresh(). */
  readonly initial: DashboardData;
}

/**
 * Client-side shell.
 *
 * Data stays server-rendered (Server Component owns all reads). Supabase
 * Realtime is used ONLY as an invalidation signal: on any change we call
 * router.refresh(), which re-runs the Server Component with the RLS-scoped
 * server client. The browser never writes to the database and never holds the
 * service-role key.
 */
export function Dashboard({ initial }: DashboardProps): ReactNode {
  const router = useRouter();
  const [adminSecret, setAdminSecret] = useState("");
  const [live, setLive] = useState(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => router.refresh(), 250);
  }, [router]);

  useEffect(() => {
    if (!isSupabaseBrowserConfigured()) return;

    let client: ReturnType<typeof createBrowserSupabaseClient>;
    try {
      client = createBrowserSupabaseClient();
    } catch {
      return;
    }

    const channel = client
      .channel("agent-dashboard")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trades" },
        refresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "portfolio_snapshots" },
        refresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "agent_control" },
        refresh,
      )
      // The SDK's chained .on() overloads erase the callback's status type in
      // some @supabase/ssr generic instantiations. Annotate explicitly rather
      // than loosening tsconfig: we only need the SUBSCRIBED sentinel, and a
      // wider `string` param is assignable to the SDK's literal union.
      .subscribe((status: string) => setLive(status === "SUBSCRIBED"));

    return () => {
      if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
      setLive(false);
      void client.removeChannel(channel);
    };
  }, [refresh]);

  const halted = initial.control?.halted ?? true;

  return (
    <main className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-terminal-border pb-4">
        <div>
          <h1 className="font-mono text-lg font-bold tracking-tight text-terminal-text sm:text-xl">
            AUTONOMOUS TRADING AGENT
          </h1>
          <p className="mt-1 font-mono text-[11px] text-terminal-muted">
            LLM reasoning → Zod trust boundary → risk middleware → Alpaca PAPER execution
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="info">paper</Badge>
          {initial.demoMode && <Badge tone="info">demo data</Badge>}
          <Badge tone={initial.dryRun ? "warning" : "danger"}>
            {initial.dryRun ? "dry run" : "live paper"}
          </Badge>
          <Badge tone="neutral">llm: {initial.provider}</Badge>
          <Badge tone={live ? "success" : "neutral"}>
            {live ? "● live feed" : "○ polling"}
          </Badge>
          <Button variant="ghost" className="py-1.5" onClick={refresh}>
            refresh
          </Button>
        </div>
      </header>

      <StatusBanner
        configured={initial.configured}
        error={initial.error}
        control={initial.control}
        dryRun={initial.dryRun}
      />

      {initial.demoMode && (
        <DemoCapitalControl
          key={initial.demoCapitalUsd}
          capitalUsd={initial.demoCapitalUsd}
          buyingPowerUsd={initial.snapshot?.buying_power_usd ?? 0}
          hardCapUsd={
            (initial.snapshot?.buying_power_usd ?? 0) * initial.maxAllocationPct
          }
        />
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <AccountSummary
            snapshot={initial.snapshot}
            maxAllocationPct={initial.maxAllocationPct}
          />
          <BacktestChart />
          <RationaleFeed trades={initial.trades} />
        </div>

        <div className="space-y-4">
          <Card
            title="Control plane"
            subtitle={
              initial.demoMode
                ? "Read-only demo: operator actions are disabled."
                : "Authenticated operator actions. Halt is persisted before any liquidation."
            }
          >
            {initial.demoMode ? (
              <div className="space-y-3 font-mono text-[11px] leading-relaxed text-terminal-muted">
                <p className="rounded border border-terminal-accent/30 bg-terminal-accent/5 px-3 py-2 text-terminal-text">
                  DEMO DATA — no Supabase, Alpaca or LLM is connected. The kill
                  switch and cycle trigger are disabled on purpose.
                </p>
                <p>
                  To run real paper cycles, set{" "}
                  <span className="text-terminal-text">DEMO_MODE=false</span> and
                  follow the Quick start in the README.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <AdminSecretInput value={adminSecret} onChange={setAdminSecret} />
                <div className="border-t border-terminal-border pt-4">
                  <KillSwitch
                    halted={halted}
                    adminSecret={adminSecret}
                    onChanged={refresh}
                  />
                </div>
                <div className="border-t border-terminal-border pt-4">
                  <CycleTrigger adminSecret={adminSecret} onChanged={refresh} />
                </div>
              </div>
            )}
          </Card>

          <Card title="Hardcoded risk policy" subtitle="Compiled into code, not env or DB.">
            <dl className="space-y-2 font-mono text-[11px]">
              <Row label="Max allocation" value={`${(initial.maxAllocationPct * 100).toFixed(0)}% of buying power`} />
              <Row label="Tradable universe" value={initial.allowedEtfs.join(", ")} />
              <Row label="LLM output" value="strict Zod · .strict() · no extra keys" />
              <Row label="Money math" value="integer cents · floored" />
              <Row label="Kill switch" value="read 3× per cycle · fail closed" />
              <Row label="Market hours" value={initial.marketHoursOnly ? "required" : "not required (paper)"} />
            </dl>
          </Card>

          <Card title="Cron" subtitle="Vercel Cron → GET /api/cron">
            <p className="font-mono text-[10px] leading-relaxed text-terminal-muted">
              Schedule: <span className="text-terminal-text">*/15 14-20 * * 1-5</span> (UTC,
              weekdays). Every invocation sends{" "}
              <span className="text-terminal-text">Authorization: Bearer CRON_SECRET</span>.
              A halted agent returns a CANCELLED/HALTED result without placing an order.
            </p>
          </Card>
        </div>
      </div>

      <footer className="border-t border-terminal-border pt-3 font-mono text-[10px] text-terminal-muted/60">
        {initial.demoMode
          ? "Demo data only. No broker, no database, no LLM, no real money."
          : "Paper trading only. No real money. All decisions are logged in Supabase with their rationale."}
      </footer>
    </main>
  );
}

function Row({ label, value }: { readonly label: string; readonly value: string }): ReactNode {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-terminal-border/50 pb-2 last:border-0">
      <dt className="shrink-0 text-terminal-muted">{label}</dt>
      <dd className="text-right text-terminal-text">{value}</dd>
    </div>
  );
}
