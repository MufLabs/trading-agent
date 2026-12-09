import type { ReactNode } from "react";
import { Card } from "../ui/Card";
import { Badge } from "../ui/Badge";
import { formatDateTime, formatStamp, formatUsd, statusTone, truncate } from "../../lib/format";
import {
  LOSS_CLASS_LABELS,
  LOSS_CLASS_TONES,
  classifyOutcome,
} from "../../lib/loss-class";
import type { TradeRow } from "../../lib/supabase/schema";

export interface RationaleFeedProps {
  readonly trades: readonly TradeRow[];
}

function TradeLine({ trade }: { readonly trade: TradeRow }): ReactNode {
  const amount = trade.notional_usd ?? trade.amount_usd;
  const isLiquidation = trade.action === "LIQUIDATE";
  // Who is responsible for this outcome, derived from fields already stored.
  // Shown on every row, including the clean ones: a taxonomy nobody can see
  // teaches nobody anything.
  const lossClass = classifyOutcome(trade);

  return (
    <li className="border-b border-terminal-border/60 py-3 last:border-0">
      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
        <span className="text-terminal-muted/70" title={formatDateTime(trade.created_at)}>
          [{formatStamp(trade.created_at)}]
        </span>
        <Badge tone={statusTone(trade.status)}>{trade.status}</Badge>
        <Badge tone={LOSS_CLASS_TONES[lossClass]}>
          {LOSS_CLASS_LABELS[lossClass]}
        </Badge>
        {trade.action !== null && (
          <span className="font-semibold text-terminal-text">{trade.action}</span>
        )}
        {trade.ticker !== null && (
          <span className="text-terminal-accent">{trade.ticker}</span>
        )}
        {!isLiquidation && amount !== null && (
          <span className="text-terminal-text">{formatUsd(amount)}</span>
        )}
        {trade.cap_usd_at_decision !== null && (
          <span className="text-terminal-muted/70">
            cap {formatUsd(trade.cap_usd_at_decision)}
          </span>
        )}
        {trade.dry_run && <Badge tone="warning">dry run</Badge>}
        {trade.stage !== null && (
          <span className="text-terminal-muted/70">stage={trade.stage}</span>
        )}
      </div>

      <p className="mt-1.5 pl-1 font-mono text-xs leading-relaxed text-terminal-text/90">
        <span className="mr-2 select-none text-terminal-accent">&gt;</span>
        {trade.rationale.trim().length > 0
          ? truncate(trade.rationale, 500)
          : "(no rationale recorded for this cycle)"}
      </p>

      {trade.rejection_reasons.length > 0 && (
        <ul className="mt-1 space-y-0.5 pl-1">
          {trade.rejection_reasons.slice(0, 3).map((reason, index) => (
            <li
              key={`${index}-${reason.slice(0, 12)}`}
              className="font-mono text-[11px] leading-relaxed text-terminal-up/90"
            >
              <span className="mr-2 select-none">!</span>
              {truncate(reason, 300)}
            </li>
          ))}
        </ul>
      )}

      {(trade.model_provider !== null || trade.client_order_id !== null) && (
        <div className="mt-1 pl-1 font-mono text-[10px] text-terminal-muted/60">
          {trade.model_provider ?? "unknown"} / {trade.model_name ?? "unknown"}
          {trade.client_order_id !== null ? ` · ${trade.client_order_id}` : ""}
        </div>
      )}
    </li>
  );
}

/** Console-style feed: one entry per decision cycle, including rejections. */
export function RationaleFeed({ trades }: RationaleFeedProps): ReactNode {
  return (
    <Card
      title="Rationale console"
      subtitle="Every cycle is logged — filled, held, rejected, cancelled and kill-switch events."
      padded={false}
      action={
        <span className="font-mono text-[10px] text-terminal-muted">
          {trades.length} rows · newest first
        </span>
      }
    >
      {trades.length === 0 ? (
        <div className="px-4 py-10 text-center font-mono text-xs text-terminal-muted">
          <div className="mb-2 text-terminal-accent">$</div>
          No decisions yet. Trigger a cycle or wait for the cron.
          <div className="mt-1 animate-pulse">_</div>
        </div>
      ) : (
        <ul className="max-h-[520px] overflow-y-auto px-4 pb-2 terminal-scrollbar">
          {trades.map((trade) => (
            <TradeLine key={trade.id} trade={trade} />
          ))}
        </ul>
      )}
    </Card>
  );
}
