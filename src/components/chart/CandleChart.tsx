"use client";

import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import {
  DEFAULT_RANGE,
  RANGE_MONTHS,
  bodyWidth,
  formatPrice,
  holdoutShade,
  monthLabel,
  priceScale,
  sliceByRange,
  tickIndices,
  xFor,
  yFor,
  type Candle,
  type RangeKey,
  type TradeMarker,
} from "./chart-geometry";

export interface ChartSlices {
  readonly train: { readonly start: string; readonly end: string };
  readonly validation: { readonly start: string; readonly end: string };
  readonly holdout: { readonly start: string; readonly end: string };
}

export interface ChartTrades {
  readonly train: readonly TradeMarker[];
  readonly validation: readonly TradeMarker[];
  readonly holdout: readonly TradeMarker[];
}

export interface MaPoint {
  readonly date: string;
  readonly value: number;
}

export interface CandleChartProps {
  readonly ticker: string;
  readonly candles: readonly Candle[];
  readonly slices: ChartSlices;
  readonly trades: ChartTrades;
  readonly movingAverages: { readonly fast: readonly MaPoint[]; readonly slow: readonly MaPoint[] };
  readonly params: { readonly fast_window: number; readonly slow_window: number };
  readonly gatePassed: boolean;
}

const W = 900;
const H = 380;
const PAD_L = 58;
const PAD_R = 16;
const PAD_T = 14;
const PAD_B = 30;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

const RANGES: readonly RangeKey[] = ["3M", "6M", "1A", "3A", "Todo"];

const GREEN = "#2ecc71";
const RED = "#e2504f";
const BLUE = "#3b8eea";
const ORANGE = "#e8a33d";
const GRID = "#1a1f27";
const AXIS_TEXT = "#5f6670";
const HOVER = "#3a424d";

/**
 * Daily candlestick chart with the agent's decisions marked on it.
 *
 * WHAT THIS SHOWS THAT A NORMAL CHART DOES NOT
 * --------------------------------------------
 * A price chart answers "what did the market do". This one answers "what did
 * the system do about it, and what was it forbidden to see" -- the shaded
 * holdout band is the part of history that never informed a single decision.
 * That is the honest property the whole project rests on, so it is made
 * visible rather than left in a document.
 *
 * The candles are drawn from the backtest's own price series, and the markers
 * from that same run's trade log. They are therefore guaranteed to agree: a
 * marker cannot appear at a price the chart never traded at.
 */
export function CandleChart({
  ticker,
  candles,
  slices,
  trades,
  movingAverages,
  params,
  gatePassed,
}: CandleChartProps): ReactNode {
  const [range, setRange] = useState<RangeKey>(DEFAULT_RANGE);
  const [hover, setHover] = useState<number | null>(null);

  const visible = useMemo(
    () => sliceByRange(candles, RANGE_MONTHS[range]),
    [candles, range],
  );

  const scale = useMemo(() => priceScale(visible), [visible]);
  const count = visible.length;
  const bw = bodyWidth(count, PLOT_W);

  const firstDate = visible[0]?.date ?? "";
  const lastDate = visible[count - 1]?.date ?? "";

  /**
   * Trades are filtered to the visible window rather than re-indexed. A marker
   * outside the window simply is not drawn: pinning it to the nearest edge
   * would claim a fill happened when it did not.
   */
  const visibleTrades = useMemo(() => {
    const all = [...trades.train, ...trades.validation, ...trades.holdout];
    return all.filter((t) => firstDate !== "" && t.date >= firstDate && t.date <= lastDate);
  }, [trades, firstDate, lastDate]);

  const holdout = useMemo(
    () => holdoutShade(visible, slices.holdout.start, PAD_L, PLOT_W),
    [visible, slices.holdout.start],
  );

  const dayIndex = useMemo(() => {
    const map = new Map<string, number>();
    visible.forEach((c, i) => map.set(c.date, i));
    return map;
  }, [visible]);

  const maPath = (points: readonly MaPoint[]): string => {
    const segments: string[] = [];
    let open = false;
    for (const p of points) {
      const idx = dayIndex.get(p.date);
      if (idx === undefined) {
        open = false;
        continue;
      }
      const x = xFor(idx, count, PAD_L, PLOT_W);
      const y = yFor(p.value, scale, PAD_T, PLOT_H);
      segments.push(`${open ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
      open = true;
    }
    return segments.join(" ");
  };

  const ticks = tickIndices(count, 6);
  const priceTicks = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i <= 4; i += 1) out.push(scale.min + (scale.span * i) / 4);
    return out;
  }, [scale]);

  const hovered = hover !== null ? visible[hover] : undefined;
  const hoverTrades = hovered !== undefined ? visibleTrades.filter((t) => t.date === hovered.date) : [];

  const buys = visibleTrades.filter((t) => t.side === "BUY").length;
  const sells = visibleTrades.filter((t) => t.side === "SELL").length;

  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <span className="text-sm font-semibold text-terminal-text">{ticker}</span>
          <span className="text-xs text-terminal-muted">
            {count} velas diarias · {firstDate} → {lastDate}
          </span>
        </div>

        <div className="flex gap-1">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => {
                setRange(r);
                setHover(null);
              }}
              className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                r === range
                  ? "bg-terminal-border text-terminal-text"
                  : "text-terminal-muted hover:text-terminal-text"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`Gráfico de velas diarias de ${ticker} con las decisiones del agente: ${buys} compras y ${sells} ventas en el periodo visible`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const scaled = ((e.clientX - rect.left) / rect.width) * W;
          if (scaled < PAD_L || scaled > PAD_L + PLOT_W) {
            setHover(null);
            return;
          }
          const idx = Math.floor(((scaled - PAD_L) / PLOT_W) * count);
          setHover(idx >= 0 && idx < count ? idx : null);
        }}
      >
        {holdout !== null && (
          <>
            <rect
              x={holdout.startX}
              y={PAD_T}
              width={holdout.width}
              height={PLOT_H}
              fill="#ffffff"
              fillOpacity={0.035}
            />
            <line
              x1={holdout.startX}
              y1={PAD_T}
              x2={holdout.startX}
              y2={PAD_T + PLOT_H}
              stroke="#4a5260"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            <text x={holdout.startX + 6} y={PAD_T + 12} fill="#8b9199" fontSize={10}>
              holdout · nunca usado para decidir
            </text>
          </>
        )}

        {priceTicks.map((p) => {
          const y = yFor(p, scale, PAD_T, PLOT_H);
          return (
            <g key={p}>
              <line x1={PAD_L} y1={y} x2={PAD_L + PLOT_W} y2={y} stroke={GRID} strokeWidth={1} />
              <text x={PAD_L - 8} y={y + 3} fill={AXIS_TEXT} fontSize={10} textAnchor="end">
                {formatPrice(p)}
              </text>
            </g>
          );
        })}

        {ticks.map((i) => {
          const c = visible[i];
          if (c === undefined) return null;
          const x = xFor(i, count, PAD_L, PLOT_W);
          return (
            <text key={c.date} x={x} y={H - 10} fill={AXIS_TEXT} fontSize={10} textAnchor="middle">
              {monthLabel(c.date)}
            </text>
          );
        })}

        {visible.map((c, i) => {
          const x = xFor(i, count, PAD_L, PLOT_W);
          const yOpen = yFor(c.open, scale, PAD_T, PLOT_H);
          const yClose = yFor(c.close, scale, PAD_T, PLOT_H);
          const yHigh = yFor(c.high, scale, PAD_T, PLOT_H);
          const yLow = yFor(c.low, scale, PAD_T, PLOT_H);
          const up = c.close >= c.open;
          const color = up ? GREEN : RED;
          const top = Math.min(yOpen, yClose);
          const bodyH = Math.max(Math.abs(yClose - yOpen), 1);

          return (
            <g key={c.date}>
              <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={color} strokeWidth={1} />
              <rect x={x - bw / 2} y={top} width={bw} height={bodyH} fill={color} />
            </g>
          );
        })}

        <path d={maPath(movingAverages.fast)} fill="none" stroke={BLUE} strokeWidth={1.3} strokeOpacity={0.85} />
        <path d={maPath(movingAverages.slow)} fill="none" stroke={ORANGE} strokeWidth={1.3} strokeOpacity={0.85} />

        {visibleTrades.map((t, i) => {
          const idx = dayIndex.get(t.date);
          if (idx === undefined) return null;
          const x = xFor(idx, count, PAD_L, PLOT_W);
          const y = yFor(t.price_usd, scale, PAD_T, PLOT_H);
          const isBuy = t.side === "BUY";
          const r = 4;
          return (
            <g key={`${t.date}-${t.side}-${String(i)}`}>
              {isBuy ? (
                <polygon
                  points={`${x},${y - r * 1.8} ${x - r},${y - r * 0.4} ${x + r},${y - r * 0.4}`}
                  fill={GREEN}
                  stroke="#0a0e14"
                  strokeWidth={1}
                />
              ) : (
                <polygon
                  points={`${x},${y + r * 1.8} ${x - r},${y + r * 0.4} ${x + r},${y + r * 0.4}`}
                  fill={RED}
                  stroke="#0a0e14"
                  strokeWidth={1}
                />
              )}
            </g>
          );
        })}

        {hover !== null && visible[hover] !== undefined && (
          <line
            x1={xFor(hover, count, PAD_L, PLOT_W)}
            y1={PAD_T}
            x2={xFor(hover, count, PAD_L, PLOT_W)}
            y2={PAD_T + PLOT_H}
            stroke={HOVER}
            strokeWidth={1}
            strokeDasharray="2 2"
          />
        )}
      </svg>

      <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-terminal-muted">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: GREEN }} />
          cerró arriba
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: RED }} />
          cerró abajo
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4" style={{ background: BLUE }} />
          SMA {params.fast_window}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4" style={{ background: ORANGE }} />
          SMA {params.slow_window}
        </span>
        <span className="flex items-center gap-1.5">
          <span style={{ color: GREEN }}>▲</span> compró
        </span>
        <span className="flex items-center gap-1.5">
          <span style={{ color: RED }}>▼</span> vendió
        </span>
      </div>

      <div className="mt-3 min-h-[52px] rounded-md border border-terminal-border bg-terminal-bg px-3 py-2 text-[11px]">
        {hovered === undefined ? (
          <span className="text-terminal-muted">
            Pasá el mouse sobre el gráfico para ver los valores de cada día.
          </span>
        ) : (
          <div className="space-y-1">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-terminal-muted">
              <span className="text-terminal-text">{hovered.date}</span>
              <span>apertura {formatPrice(hovered.open)}</span>
              <span>máx {formatPrice(hovered.high)}</span>
              <span>mín {formatPrice(hovered.low)}</span>
              <span>cierre {formatPrice(hovered.close)}</span>
            </div>
            {hoverTrades.length > 0 && (
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {hoverTrades.map((t, i) => (
                  <span
                    key={`${t.side}-${String(i)}`}
                    style={{ color: t.side === "BUY" ? GREEN : RED }}
                  >
                    {t.side === "BUY" ? "compró" : "vendió"} a {formatPrice(t.price_usd)}
                  </span>
                ))}
              </div>
            )}
            {hoverTrades.length === 0 && (
              <span className="text-terminal-muted">sin operación · evaluado y descartado</span>
            )}
          </div>
        )}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-terminal-muted">
        Velas diarias reales del histórico del backtest. Las marcas son las operaciones de esa misma
        corrida, así que coinciden por construcción con los precios dibujados.{" "}
        {gatePassed ? (
          <>Esta estrategia pasó la puerta de calidad.</>
        ) : (
          <>
            Esta estrategia <strong className="text-terminal-text">no</strong> pasó la puerta de
            calidad: el gráfico muestra lo que hizo, no una estrategia validada.
          </>
        )}
      </p>
    </div>
  );
}
