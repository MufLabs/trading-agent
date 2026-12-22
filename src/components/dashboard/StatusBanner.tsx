import type { ReactNode } from "react";
import type { AgentControlRow } from "../../lib/supabase/schema";
import { formatDateTime } from "../../lib/format";

export interface StatusBannerProps {
  readonly configured: boolean;
  readonly error: string | null;
  readonly control: AgentControlRow | null;
  readonly dryRun: boolean;
}

/**
 * Safety-critical banner. It never hides a bad state behind a success message:
 * DB errors, a missing control row, an active halt and a partial liquidation all
 * get their own explicit, high-contrast callout.
 */
export function StatusBanner({
  configured,
  error,
  control,
  dryRun,
}: StatusBannerProps): ReactNode {
  const lines: { tone: "danger" | "warning" | "info"; text: string }[] = [];

  if (!configured || error !== null) {
    lines.push({ tone: "warning", text: error ?? "Dashboard data unavailable." });
  }
  if (control === null && configured && error === null) {
    lines.push({
      tone: "warning",
      text: "agent_control row not found. Apply supabase/migrations/001_schema.sql before running the cron.",
    });
  }

  const halted = control?.halted ?? true; // missing row => treat as halted
  if (halted) {
    lines.push({
      tone: "danger",
      text:
        `AGENT HALTED — cron cycles abort at Gate 0. ` +
        `Reason: ${control?.halt_reason ?? "unknown"} (at ${formatDateTime(control?.halted_at)}). ` +
        `Liquidation: ${control?.liquidation_status ?? "UNKNOWN"}.`,
    });
  } else if (
    control?.liquidation_status === "PARTIAL" ||
    control?.liquidation_status === "FAILED"
  ) {
    lines.push({
      tone: "warning",
      text: `Last liquidation was ${control.liquidation_status}. Verify open positions in Alpaca before resuming.`,
    });
  } else {
    lines.push({
      tone: "info",
      text: `Agent ARMED — last cycle ${formatDateTime(control?.last_cycle_at)}.`,
    });
  }

  if (dryRun) {
    lines.push({
      tone: "warning",
      text: "DRY RUN is ON (AGENT_DRY_RUN=true). Orders and liquidations are logged, never sent to Alpaca.",
    });
  } else {
    lines.push({
      tone: "info",
      text: "LIVE PAPER MODE: orders WILL be submitted to your Alpaca PAPER account.",
    });
  }

  const toneClass: Record<string, string> = {
    danger: "border-terminal-up/50 bg-terminal-up/10 text-terminal-up",
    warning: "border-terminal-warn/50 bg-terminal-warn/10 text-terminal-warn",
    info: "border-terminal-accent/30 bg-terminal-accent/5 text-terminal-muted",
  };

  return (
    <div className="space-y-2" role="status" aria-live="polite">
      {lines.map((line, index) => (
        <div
          key={`${line.tone}-${index}`}
          className={`rounded border px-3 py-2 font-mono text-xs leading-relaxed ${toneClass[line.tone] ?? ""}`}
        >
          <span className="mr-2 select-none opacity-60">
            {line.tone === "danger" ? "■" : line.tone === "warning" ? "▲" : "●"}
          </span>
          {line.text}
        </div>
      ))}
    </div>
  );
}
