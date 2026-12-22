"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  DEFAULT_DEMO_CAPITAL_USD,
  MAX_DEMO_CAPITAL_USD,
  MIN_DEMO_CAPITAL_USD,
} from "../../lib/demo-params";
import { formatUsd } from "../../lib/format";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";

export interface DemoCapitalControlProps {
  readonly capitalUsd: number;
  readonly buyingPowerUsd: number;
  readonly hardCapUsd: number;
}

const PRESETS = [100, 1000, 10000] as const;

/**
 * Demo-only scenario control. It writes a validated `?capital=` query value;
 * the Server Component re-renders the whole fixture from it. No client code
 * touches the risk kernel, a broker, a database or an LLM.
 */
export function DemoCapitalControl({
  capitalUsd,
  buyingPowerUsd,
  hardCapUsd,
}: DemoCapitalControlProps): ReactNode {
  const router = useRouter();
  const [value, setValue] = useState(capitalUsd.toFixed(2));
  const [error, setError] = useState<string | null>(null);

  function apply(raw: string): void {
    const parsed = Number(raw);
    if (
      !Number.isFinite(parsed) ||
      parsed < MIN_DEMO_CAPITAL_USD ||
      parsed > MAX_DEMO_CAPITAL_USD
    ) {
      setError(
        `Enter an amount between ${formatUsd(MIN_DEMO_CAPITAL_USD)} and ` +
          `${formatUsd(MAX_DEMO_CAPITAL_USD)}.`,
      );
      return;
    }
    setError(null);
    router.replace(`?capital=${encodeURIComponent(parsed.toFixed(2))}`, {
      scroll: false,
    });
  }

  function choose(raw: string): void {
    setValue(raw);
    apply(raw);
  }

  return (
    <Card
      title="Demo sandbox"
      subtitle="Type your own fictional balance. Every number below rescales with it."
      action={<span className="font-mono text-[10px] text-terminal-muted">?capital=</span>}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-widest text-terminal-muted">
          Starting equity (USD)
          <input
            aria-label="Starting equity in US dollars"
            type="number"
            min={MIN_DEMO_CAPITAL_USD}
            max={MAX_DEMO_CAPITAL_USD}
            step="0.01"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") apply(value);
            }}
            className="w-44 rounded border border-terminal-border bg-black/30 px-3 py-2 font-mono text-sm text-terminal-text outline-none focus:border-terminal-accent"
          />
        </label>
        <Button variant="primary" onClick={() => apply(value)}>
          Apply capital
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {PRESETS.map((preset) => (
            <Button
              key={preset}
              variant="ghost"
              className="py-1.5"
              onClick={() => choose(String(preset))}
            >
              {formatUsd(preset)}
            </Button>
          ))}
          <Button
            variant="ghost"
            className="py-1.5"
            onClick={() => choose(DEFAULT_DEMO_CAPITAL_USD.toFixed(2))}
          >
            Reset
          </Button>
        </div>
      </div>

      {error !== null && (
        <p className="mt-2 font-mono text-[11px] text-terminal-up">{error}</p>
      )}

      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 font-mono text-[11px] text-terminal-muted">
        <span>
          Buying power now:{" "}
          <span className="text-terminal-text">{formatUsd(buyingPowerUsd)}</span>
        </span>
        <span>
          Hard cap now (20%):{" "}
          <span className="text-terminal-accent">{formatUsd(hardCapUsd)}</span>
        </span>
      </div>

      <p className="mt-3 font-mono text-[10px] leading-relaxed text-terminal-muted/70">
        Scenario only. No broker, database, LLM or real money is connected. The
        whitelist, the 20% ceiling, the $1 dust floor and the cost gate never
        change.
      </p>
    </Card>
  );
}
