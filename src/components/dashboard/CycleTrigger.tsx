"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import { CycleResponseSchema } from "../../lib/api-contract";
import type { CycleResponse } from "../../lib/api-contract";
import { postAdmin } from "../../lib/client-api";
import { formatUsd } from "../../lib/format";
import { Button } from "../ui/Button";

export interface CycleTriggerProps {
  readonly adminSecret: string;
  readonly onChanged: () => void;
}

/** Manual one-cycle trigger for local development (Vercel Cron has no local equivalent). */
export function CycleTrigger({ adminSecret, onChanged }: CycleTriggerProps): ReactNode {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CycleResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const response = await postAdmin(
      "/api/agent/cycle",
      CycleResponseSchema,
      {},
      adminSecret,
    );
    setBusy(false);
    if (!response.ok) {
      setError(response.message);
      return;
    }
    setResult(response.data);
    onChanged();
  };

  return (
    <div className="space-y-2">
      <Button
        variant="primary"
        className="w-full"
        disabled={busy || adminSecret.trim().length === 0}
        onClick={() => void run()}
      >
        {busy ? "running cycle…" : "Run one cycle now"}
      </Button>

      {error !== null && (
        <p role="alert" className="font-mono text-[10px] text-terminal-up">
          {error}
        </p>
      )}

      {result !== null && (
        <div className="rounded border border-terminal-border bg-black/25 p-2 font-mono text-[10px] leading-relaxed">
          <div className="text-terminal-text">
            {result.status} · {result.durationMs}ms
            {result.cycleId !== null ? ` · ${result.cycleId}` : ""}
          </div>
          {result.orderTicker !== null && (
            <div className="text-terminal-accent">
              {result.orderTicker} {formatUsd(result.orderNotionalUsd)}
              {result.dryRun ? " (DRY RUN — not sent)" : ""}
            </div>
          )}
          {result.stage !== null && (
            <div className="text-terminal-muted">stage: {result.stage}</div>
          )}
          {result.reasons.slice(0, 2).map((reason, index) => (
            <div key={index} className="text-terminal-up/90">
              ! {reason}
            </div>
          ))}
          {result.error !== null && (
            <div className="text-terminal-up">! {result.error}</div>
          )}
        </div>
      )}
    </div>
  );
}
