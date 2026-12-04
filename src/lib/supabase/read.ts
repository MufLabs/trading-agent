import "server-only";

import { ALLOWED_ETFS, MAX_ALLOCATION_PCT } from "../config";
import { createDemoData } from "../demo-data";
import {
  DEFAULT_DEMO_CAPITAL_USD,
  parseDemoCapital,
} from "../demo-params";
import { safeErrorMessage } from "../errors";
import { createServerSupabaseClient } from "./server";
import {
  AgentControlRowSchema,
  PortfolioSnapshotRowSchema,
  TradeRowSchema,
  parseRow,
  parseRows,
} from "./schema";
import type {
  AgentControlRow,
  PortfolioSnapshotRow,
  TradeRow,
} from "./schema";

/**
 * Server Component data loader. Reads through the ANON client (RLS applies).
 * A missing/invalid Supabase configuration yields a SETUP state instead of a
 * thrown exception, so the dashboard still renders and explains what to fix.
 */
export interface DashboardData {
  readonly configured: boolean;
  readonly error: string | null;
  /**
   * True when `DEMO_MODE=true`: the rows are static, `dry_run` only, and the
   * control plane is read-only. No Supabase project or broker account is used.
   */
  readonly demoMode: boolean;
  /** Visitor-supplied fictional equity, validated and cent-rounded. */
  readonly demoCapitalUsd: number;
  readonly control: AgentControlRow | null;
  readonly trades: readonly TradeRow[];
  readonly snapshot: PortfolioSnapshotRow | null;
  /** Deployment flags, read server-side so no secret reaches the browser. */
  readonly dryRun: boolean;
  readonly marketHoursOnly: boolean;
  readonly provider: string;
  readonly maxAllocationPct: number;
  readonly allowedEtfs: readonly string[];
}

function deploymentFlags() {
  return {
    dryRun: process.env.AGENT_DRY_RUN !== "false",
    marketHoursOnly: process.env.MARKET_HOURS_ONLY === "true",
    provider: process.env.LLM_MODE ?? "openai",
  };
}

const EMPTY: DashboardData = {
  configured: false,
  error: null,
  demoMode: false,
  demoCapitalUsd: DEFAULT_DEMO_CAPITAL_USD,
  control: null,
  trades: [],
  snapshot: null,
  ...deploymentFlags(),
  maxAllocationPct: MAX_ALLOCATION_PCT,
  allowedEtfs: ALLOWED_ETFS,
};

export const FEED_LIMIT = 50;

export async function loadDashboardData(
  demoCapitalRaw?: string | string[] | undefined,
): Promise<DashboardData> {
  const demoCapitalUsd = parseDemoCapital(demoCapitalRaw);
  // Zero-credential demo: render a complete, read-only console from static
  // rows. It never touches Supabase, Alpaca or an LLM. Every row is dry_run.
  // The capital query parameter changes the fictional balances only.
  if (process.env.DEMO_MODE === "true") {
    const demo = createDemoData(new Date(), demoCapitalUsd);
    return {
      ...EMPTY,
      ...deploymentFlags(),
      configured: true,
      error: null,
      demoMode: true,
      demoCapitalUsd,
      provider: "demo",
      control: demo.control,
      trades: demo.trades,
      snapshot: demo.snapshot,
    };
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (url === undefined || url === "" || anonKey === undefined || anonKey === "") {
    return {
      ...EMPTY,
      ...deploymentFlags(),
      error:
        "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and " +
        "NEXT_PUBLIC_SUPABASE_ANON_KEY, then apply supabase/migrations/*.sql.",
    };
  }

  try {
    const supabase = await createServerSupabaseClient();
    const [controlResult, tradesResult, snapshotResult] = await Promise.all([
      supabase.from("agent_control").select("*").eq("id", 1).maybeSingle(),
      supabase
        .from("trades")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(FEED_LIMIT),
      supabase
        .from("portfolio_snapshots")
        .select("*")
        .order("as_of", { ascending: false })
        .limit(1),
    ]);

    const errorMessages = [
      controlResult.error,
      tradesResult.error,
      snapshotResult.error,
    ]
      .filter((item) => item !== null && item !== undefined)
      .map((item) => safeErrorMessage(item.message));
    if (errorMessages.length > 0) {
      return {
        ...EMPTY,
        ...deploymentFlags(),
        configured: true,
        error: `Supabase read failed: ${errorMessages.join("; ")}`,
      };
    }

    const snapshotRows = parseRows(
      PortfolioSnapshotRowSchema,
      snapshotResult.data ?? [],
    );

    return {
      ...EMPTY,
      ...deploymentFlags(),
      configured: true,
      error: null,
      control: parseRow(AgentControlRowSchema, controlResult.data),
      trades: parseRows(TradeRowSchema, tradesResult.data ?? []),
      snapshot: snapshotRows[0] ?? null,
    };
  } catch (error: unknown) {
    return {
      ...EMPTY,
      ...deploymentFlags(),
      configured: true,
      error: safeErrorMessage(error),
    };
  }
}
