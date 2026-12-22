import type { ReactNode } from "react";
import { Card } from "../ui/Card";
import { Badge } from "../ui/Badge";
import { formatDateTime, formatUsd } from "../../lib/format";
import type { PortfolioSnapshotRow } from "../../lib/supabase/schema";
import { PositionsTable } from "./PositionsTable";

export interface AccountSummaryProps {
  readonly snapshot: PortfolioSnapshotRow | null;
  readonly maxAllocationPct: number;
}

interface StatProps {
  readonly label: string;
  readonly value: string;
  readonly hint?: string | undefined;
  readonly emphasis?: boolean | undefined;
}

function Stat({ label, value, hint, emphasis = false }: StatProps): ReactNode {
  return (
    <div className="rounded border border-terminal-border bg-black/20 px-3 py-3">
      <div className="text-[10px] uppercase tracking-widest text-terminal-muted">
        {label}
      </div>
      <div
        className={`mt-1 font-mono text-xl tabular-nums ${
          emphasis ? "text-terminal-accent" : "text-terminal-text"
        }`}
      >
        {value}
      </div>
      {hint !== undefined && (
        <div className="mt-1 font-mono text-[10px] text-terminal-muted">{hint}</div>
      )}
    </div>
  );
}

/** Trusted account state from the latest persisted portfolio snapshot. */
export function AccountSummary({
  snapshot,
  maxAllocationPct,
}: AccountSummaryProps): ReactNode {
  const buyingPower = snapshot?.buying_power_usd ?? null;
  const capUsd = buyingPower === null ? null : buyingPower * maxAllocationPct;

  return (
    <Card
      title="Account · Alpaca Paper"
      subtitle={
        snapshot === null
          ? "No portfolio snapshot yet — run one cycle to populate it."
          : `As of ${formatDateTime(snapshot.as_of)} · source ${snapshot.source}`
      }
      action={<Badge tone="info">USD</Badge>}
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Buying power" value={formatUsd(buyingPower)} emphasis />
        <Stat label="Equity" value={formatUsd(snapshot?.equity_usd)} />
        <Stat
          label={`Hard cap (${(maxAllocationPct * 100).toFixed(0)}%)`}
          value={formatUsd(capUsd)}
          hint="max notional per decision"
        />
        <Stat
          label="Open positions"
          value={String(snapshot?.positions.length ?? 0)}
          hint={`of 5 whitelisted ETFs`}
        />
      </div>

      <div className="mt-4">
        <div className="mb-2 text-[10px] uppercase tracking-widest text-terminal-muted">
          Positions
        </div>
        <PositionsTable positions={snapshot?.positions ?? []} />
      </div>
    </Card>
  );
}
