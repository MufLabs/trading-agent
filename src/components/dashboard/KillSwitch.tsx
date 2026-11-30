"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import { KillResponseSchema, ResumeResponseSchema } from "../../lib/api-contract";
import { postAdmin } from "../../lib/client-api";
import { Button } from "../ui/Button";

export interface KillSwitchProps {
  readonly halted: boolean;
  readonly adminSecret: string;
  readonly onChanged: () => void;
}

interface Feedback {
  readonly tone: "ok" | "error";
  readonly text: string;
}

/**
 * THE RED BUTTON.
 *
 * Two-step confirmation is intentional: this halts cron cycles AND liquidates
 * every open position. The button is disabled without an admin secret, and the
 * confirmation panel spells out exactly what will happen before the second
 * click. Resume is a separate, less prominent action so it cannot be hit by
 * accident next to the kill button.
 */
export function KillSwitch({
  halted,
  adminSecret,
  onChanged,
}: KillSwitchProps): ReactNode {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const kill = async (): Promise<void> => {
    setBusy(true);
    setFeedback(null);
    const result = await postAdmin(
      "/api/agent/kill",
      KillResponseSchema,
      { reason: "Manual kill switch from dashboard (halt cron + liquidate all positions)" },
      adminSecret,
    );
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setFeedback({ tone: "error", text: result.message });
      return;
    }
    const { liquidation } = result.data;
    const detail =
      `HALTED. Liquidation ${liquidation.status}: ` +
      `${liquidation.closedPositions} closed, ${liquidation.cancelledOrders} orders cancelled` +
      (liquidation.remainingSymbols.length > 0
        ? `, still open: ${liquidation.remainingSymbols.join(", ")}`
        : "") +
      (liquidation.failures.length > 0 ? ` | ${liquidation.failures.join(" | ")}` : "") +
      (liquidation.dryRun ? " | DRY RUN — nothing was actually sent" : "");
    setFeedback({
      tone: liquidation.status === "COMPLETED" || liquidation.status === "DRY_RUN" ? "ok" : "error",
      text: detail,
    });
    onChanged();
  };

  const resume = async (): Promise<void> => {
    setBusy(true);
    setFeedback(null);
    const result = await postAdmin(
      "/api/agent/resume",
      ResumeResponseSchema,
      {},
      adminSecret,
    );
    setBusy(false);
    if (!result.ok) {
      setFeedback({ tone: "error", text: result.message });
      return;
    }
    setFeedback({
      tone: "ok",
      text: result.data.warning ?? "Agent re-armed. The next cron cycle will run.",
    });
    onChanged();
  };

  if (halted) {
    return (
      <div className="space-y-2">
        <div className="rounded border border-terminal-up/40 bg-terminal-up/5 px-3 py-2 font-mono text-[11px] text-terminal-up">
          Agent is HALTED. Cron cycles abort before reasoning.
        </div>
        <Button
          variant="warning"
          className="w-full"
          disabled={busy || adminSecret.trim().length === 0}
          onClick={() => void resume()}
        >
          {busy ? "working…" : "Resume agent"}
        </Button>
        {feedback !== null && <FeedbackLine feedback={feedback} />}
      </div>
    );
  }

  if (!confirming) {
    return (
      <div className="space-y-2">
        <Button
          variant="danger"
          className="w-full py-3 text-sm"
          disabled={busy || adminSecret.trim().length === 0}
          onClick={() => setConfirming(true)}
        >
          <span aria-hidden="true">■</span> Kill switch
        </Button>
        <p className="text-center font-mono text-[10px] text-terminal-muted/70">
          Halts cron jobs and liquidates all open positions
        </p>
        {feedback !== null && <FeedbackLine feedback={feedback} />}
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded border border-terminal-up/60 bg-terminal-up/5 p-3">
      <div className="font-mono text-xs font-semibold text-terminal-up">
        CONFIRM: HALT &amp; LIQUIDATE
      </div>
      <p className="font-mono text-[11px] leading-relaxed text-terminal-text/80">
        This persists <code>halted=true</code> first, cancels all open orders, then
        closes every open position. A partial failure will NOT clear the halt.
        {adminSecret.trim().length === 0 && " Enter the admin secret first."}
      </p>
      <div className="flex gap-2">
        <Button
          variant="danger"
          className="flex-1"
          disabled={busy || adminSecret.trim().length === 0}
          onClick={() => void kill()}
        >
          {busy ? "executing…" : "Yes, halt & liquidate"}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function FeedbackLine({ feedback }: { readonly feedback: Feedback }): ReactNode {
  return (
    <p
      role="status"
      className={`rounded border px-2 py-2 font-mono text-[10px] leading-relaxed ${
        feedback.tone === "ok"
          ? "border-terminal-down/40 bg-terminal-down/5 text-terminal-down"
          : "border-terminal-up/40 bg-terminal-up/5 text-terminal-up"
      }`}
    >
      {feedback.text}
    </p>
  );
}
