"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

import { CandleChart } from "./CandleChart";
import type { ChartPayload as CandleChartProps, ChartWirePayload } from "./chart-contract";
import { toChartPayload } from "./chart-contract";

interface ApiEnvelope {
  readonly ok: boolean;
  // The wire format is snake_case. An unchecked cast straight to
  // CandleChartProps is what hid the bug this module now fixes.
  readonly data?: ChartWirePayload & { readonly requestedTicker?: string };
  readonly error?: { readonly message: string };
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
  /**
   * The ticker the result file actually contains, learned from the response.
   *
   * `backtest_result.json` is a single run. The endpoint is honest about that
   * (`availableInFile`), but this component used to ignore it, so clicking SPY
   * redrew VOO's series and nothing said so. Until a run exists per ticker, the
   * buttons for the other four have to look unavailable rather than active.
   */
  const [availableTicker, setAvailableTicker] = useState<string | null>(null);
  /** Ticker the user asked for that has no run, so the panel can say why. */
  const [missingRun, setMissingRun] = useState<string | null>(null);

  const load = useCallback(async (which: string) => {
    setState({ kind: "loading" });
    try {
      const res = await fetch(`/api/market/candles?ticker=${encodeURIComponent(which)}`, {
        cache: "no-store",
      });
      const body = (await res.json()) as ApiEnvelope;
      if (!body.ok || body.data === undefined) {
        setState({
          kind: "error",
          message: body.error?.message ?? "No se pudo cargar el gráfico.",
        });
        return;
      }
      setAvailableTicker(body.data.ticker);
      // Clicking a ticker with no run used to redraw VOO in silence. Snap the
      // selection back to what is actually plotted, and remember the miss so
      // the panel can explain it instead of leaving a dead highlight.
      if (body.data.ticker !== which) {
        setMissingRun(which);
        setTicker(body.data.ticker);
      } else {
        setMissingRun(null);
      }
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
          {["VOO", "SPY", "QQQ", "DIA", "SCHD"].map((t) => {
            const unavailable = availableTicker !== null && t !== availableTicker;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setTicker(t)}
                disabled={unavailable}
                title={
                  unavailable
                    ? `No hay corrida de backtest para ${t}: el archivo solo contiene ${availableTicker}.`
                    : undefined
                }
                className={`rounded px-2 py-1 text-[11px] transition-colors ${
                  t === ticker
                    ? "bg-terminal-border text-terminal-text"
                    : unavailable
                      ? "cursor-not-allowed text-terminal-muted/40"
                      : "text-terminal-muted hover:text-terminal-text"
                }`}
              >
                {t}
              </button>
            );
          })}
        </div>
      </header>

      <div className="p-4">
        {missingRun !== null && availableTicker !== null && (
          <p className="mb-3 rounded-md border border-terminal-border bg-terminal-bg px-3 py-2 font-mono text-[11px] text-terminal-muted">
            No hay corrida de backtest para {missingRun}: el archivo solo contiene{" "}
            {availableTicker}. Genera una con `--ticker {missingRun}` para verlo medido en
            lugar de estimado.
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
