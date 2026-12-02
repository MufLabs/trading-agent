"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { CandleChart } from "./CandleChart";
import type { ChartPayload as CandleChartProps, ChartWirePayload } from "./chart-contract";
import { toChartPayload } from "./chart-contract";

interface ApiEnvelope {
  readonly ok: boolean;
  // The wire format is snake_case. An unchecked cast straight to
  // CandleChartProps is what hid the bug this module now fixes.
  readonly data?: ChartWirePayload & { readonly requestedTicker?: string };
  readonly error?: { readonly code?: string; readonly message: string };
}

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly payload: CandleChartProps }
  | { readonly kind: "error"; readonly message: string };

/**
 * Loads the chart payload from /api/market/candles.
 *
 * Fetching client-side rather than server-side keeps the ~300 KB candle array
 * out of the server component's payload on every dashboard refresh, which runs
 * on a timer. The chart tolerates failure without taking the dashboard with it:
 * if the backtest has never been run, this panel explains how to produce it and
 * everything else on the page keeps working.
 */
export function BacktestChart(): ReactNode {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [ticker, setTicker] = useState<string>("VOO");
  /** Ticker the user asked for that has no run, so the panel can say why. */
  const [missingRun, setMissingRun] = useState<string | null>(null);
  /** Last ticker that loaded, so a miss can snap the selection back to it. */
  const lastGood = useRef("VOO");

  const load = useCallback(async (which: string) => {
    // Keep whatever is on screen while the next series loads, so switching
    // tickers does not blank the chart for the length of a 300 KB fetch.
    setState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    try {
      const res = await fetch(`/api/market/candles?ticker=${encodeURIComponent(which)}`, {
        cache: "no-store",
      });
      const body = (await res.json()) as ApiEnvelope;
      if (!body.ok || body.data === undefined) {
        // A ticker with no run is a missing measurement, not a broken page.
        // Report it beside the chart and leave the previous series up rather
        // than replacing the panel with an error.
        if (body.error?.code === "NO_BACKTEST_RUN") {
          setMissingRun(which);
          setTicker(lastGood.current);
          return;
        }
        setMissingRun(null);
        setState({
          kind: "error",
          message: body.error?.message ?? "No se pudo cargar el gráfico.",
        });
        return;
      }
      setMissingRun(null);
      lastGood.current = body.data.ticker;
      setState({ kind: "ready", payload: toChartPayload(body.data) });
    } catch {
      setState({ kind: "error", message: "Error de red al cargar el gráfico." });
    }
  }, []);

  useEffect(() => {
    void load(ticker);
  }, [load, ticker]);

  return (
    <section className="rounded-lg border border-terminal-border bg-terminal-panel shadow-panel">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-terminal-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-terminal-text">
            Precio y decisiones
          </h2>
          <p className="mt-1 text-xs text-terminal-muted">
            Velas diarias del histórico medido, con cada operación marcada
          </p>
        </div>
        <div className="flex gap-1">
          {["VOO", "SPY", "QQQ", "DIA", "SCHD"].map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTicker(t)}
              className={`rounded px-2 py-1 text-[11px] transition-colors ${
                t === ticker
                  ? "bg-terminal-border text-terminal-text"
                  : "text-terminal-muted hover:text-terminal-text"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </header>

      <div className="p-4">
        {missingRun !== null && (
          <p className="mb-3 rounded-md border border-terminal-border bg-terminal-bg px-3 py-2 font-mono text-[11px] text-terminal-muted">
            No hay corrida de backtest para {missingRun}: se mantiene la última serie
            medida. Genera una con `--ticker {missingRun}` para verlo con sus propios
            datos.
          </p>
        )}
        {state.kind === "loading" && (
          <div className="flex h-64 items-center justify-center text-xs text-terminal-muted">
            Cargando histórico…
          </div>
        )}

        {state.kind === "error" && (
          <div className="rounded-md border border-terminal-border bg-terminal-bg p-4">
            <p className="text-xs text-terminal-muted">{state.message}</p>
            <p className="mt-2 font-mono text-[11px] text-terminal-text">
              ./services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py
              --ticker {ticker} --years 6
            </p>
          </div>
        )}

        {state.kind === "ready" && <CandleChart {...state.payload} />}
      </div>
    </section>
  );
}
