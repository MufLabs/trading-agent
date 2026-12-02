/**
 * Pure geometry for the candlestick chart.
 *
 * Kept separate from the component on purpose: scaling logic is where charts
 * silently lie. A price axis that omits the wick extremes crops the very
 * volatility the chart exists to show, and a time axis that spaces candles
 * evenly across weekends implies the market traded when it was shut. Neither
 * error throws; both just render a convincing wrong picture. Testing these
 * functions directly is the only way to be sure the picture is honest.
 */

import { SHORT_MONTHS } from "../../lib/format";

export interface Candle {
  readonly date: string;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
}

export interface TradeMarker {
  readonly date: string;
  readonly side: "BUY" | "SELL";
  readonly price_usd: number;
}

export type RangeKey = "3M" | "6M" | "1A" | "3A" | "Todo";

export const RANGE_MONTHS: Readonly<Record<RangeKey, number | null>> = {
  "3M": 3,
  "6M": 6,
  "1A": 12,
  "3A": 36,
  Todo: null,
};

export const DEFAULT_RANGE: RangeKey = "1A";

/** yyyy-mm-dd -> months since epoch, so ranges can be compared without Date. */
function toMonthIndex(date: string): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return year * 12 + (month - 1);
}

/**
 * Last N months of candles, inclusive of the final bar.
 *
 * Returns the whole series when `months` is null (the "Todo" range). Note this
 * slices by CALENDAR month, not by bar count: "1A" means the last twelve months
 * of trading, which is ~252 bars but varies with holidays.
 */
export function sliceByRange<T extends { readonly date: string }>(
  series: readonly T[],
  months: number | null,
): readonly T[] {
  if (months === null || series.length === 0) return series;

  const last = series[series.length - 1];
  if (last === undefined) return series;

  const cutoff = toMonthIndex(last.date) - months;
  const startIndex = series.findIndex((row) => toMonthIndex(row.date) >= cutoff);

  // An empty result would mean the requested range predates the whole series.
  // Falling back to the full set is friendlier than an axis with no data.
  return startIndex === -1 ? series : series.slice(startIndex);
}

export interface PriceScale {
  readonly min: number;
  readonly max: number;
  readonly span: number;
}

/**
 * Vertical scale covering every wick, padded so extremes are not flush to the
 * frame. Padding is proportional to the visible range, so a quiet week and a
 * violent year both look reasonable instead of one being a flat line.
 */
export function priceScale(candles: readonly Candle[], padRatio = 0.06): PriceScale {
  if (candles.length === 0) return { min: 0, max: 1, span: 1 };

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const c of candles) {
    if (c.low < min) min = c.low;
    if (c.high > max) max = c.high;
  }

  // A perfectly flat series has zero span; dividing by it would produce NaN
  // coordinates and an invisible chart. Give it an artificial band instead.
  if (!(max > min)) {
    const mid = max;
    min = mid - 0.5;
    max = mid + 0.5;
  }

  const pad = (max - min) * padRatio;
  min -= pad;
  max += pad;

  return { min, max, span: max - min };
}

export function yFor(price: number, scale: PriceScale, top: number, height: number): number {
  return top + height - ((price - scale.min) / scale.span) * height;
}

/**
 * Horizontal position of bar `index` of `count`, centred in its slot.
 *
 * Candles are spaced EVENLY by index rather than by calendar date. That is the
 * standard for daily charts: weekend gaps would otherwise open blank columns
 * and compress the actual trading into clumps. The x axis is therefore
 * ordinal, not temporal -- which is why the axis is labelled with dates at
 * intervals rather than drawn as a continuous time axis.
 */
export function xFor(index: number, count: number, left: number, width: number): number {
  if (count <= 0) return left;
  const slot = width / count;
  return left + slot * index + slot / 2;
}

export function slotWidth(count: number, width: number): number {
  return count <= 0 ? 0 : width / count;
}

/**
 * Body thickness: most of the slot, but never so thin it disappears and never
 * thicker than a few pixels on a sparse chart. Floored at 1px because a
 * sub-pixel rect renders as a gap at many zoom levels.
 */
export function bodyWidth(count: number, width: number): number {
  const slot = slotWidth(count, width);
  return Math.max(1, Math.min(slot * 0.68, 9));
}

/** Formats a price for the axis. Cents matter at these magnitudes. */
export function formatPrice(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** yyyy-mm-dd -> "8 jul" style short label. */
export function shortDate(date: string): string {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const label = SHORT_MONTHS[month - 1] ?? "?";
  return `${day} ${label}`;
}

export function monthLabel(date: string): string {
  const month = Number(date.slice(5, 7));
  const year = date.slice(2, 4);
  return `${SHORT_MONTHS[month - 1] ?? "?"} ${year}`;
}

/**
 * Indices at which to place an x-axis tick, aiming for roughly `target` labels.
 * Always includes the first and last bar so the visible span is unambiguous.
 */
export function tickIndices(count: number, target = 6): readonly number[] {
  if (count <= 0) return [];
  if (count <= target) return Array.from({ length: count }, (_, i) => i);

  const step = Math.max(1, Math.floor(count / target));
  const ticks: number[] = [];
  for (let i = 0; i < count; i += step) ticks.push(i);
  const last = count - 1;
  const tail = ticks[ticks.length - 1];
  if (tail === undefined || tail !== last) {
    // Push the last tick to the final bar unless it would overlap its neighbour.
    if (tail !== undefined && last - tail < step * 0.6) ticks[ticks.length - 1] = last;
    else ticks.push(last);
  }
  return ticks;
}

export interface AxisTick {
  readonly index: number;
  readonly label: string;
}

/** Whole days between two yyyy-mm-dd strings, parsed as UTC so no DST drift. */
function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 0;
}

/**
 * Labels for the x-axis ticks.
 *
 * Two problems this solves. `monthLabel` on its own repeats: a view whose ticks
 * land on 3 Aug and 21 Aug renders "ago 26" twice, so the axis appears to hold
 * the same date twice. And "ago 26" is useless on a three-month view, where the
 * day is the part that actually varies. Short spans therefore label the day,
 * long spans label the month, and a label that would still collide falls back
 * to the day.
 */
export function axisTicks(
  candles: readonly { readonly date: string }[],
  target = 6,
): readonly AxisTick[] {
  const indices = tickIndices(candles.length, target);
  if (indices.length === 0) return [];

  const first = candles[0]?.date;
  const last = candles[candles.length - 1]?.date;
  const wide = first !== undefined && last !== undefined && daysBetween(first, last) > 365;

  const seen = new Set<string>();
  return indices.map((index) => {
    const date = candles[index]?.date ?? "";
    let label = wide ? monthLabel(date) : shortDate(date);
    if (seen.has(label)) label = shortDate(date);
    seen.add(label);
    return { index, label };
  });
}

export interface HoldoutShade {
  readonly startX: number;
  readonly width: number;
}

/**
 * Horizontal band covering bars whose date falls inside the holdout window.
 *
 * Returns null when the visible range ends before the holdout begins -- a
 * shaded strip must never appear where no holdout bars are on screen, because
 * the shading is a claim about which data was unseen, and a false claim there
 * would undermine the only honest thing the chart does.
 */
export function holdoutShade(
  candles: readonly Candle[],
  holdoutStart: string,
  left: number,
  width: number,
): HoldoutShade | null {
  if (candles.length === 0 || holdoutStart === "") return null;

  const firstIdx = candles.findIndex((c) => c.date >= holdoutStart);
  if (firstIdx === -1) return null;

  const count = candles.length;
  const startX = left + (width / count) * firstIdx;
  return { startX, width: left + width - startX };
}

/** Pointer position -> bar index, or null when outside the plot. */
export function indexAtX(
  clientX: number,
  rectLeft: number,
  left: number,
  width: number,
  count: number,
): number | null {
  if (count <= 0) return null;
  const rel = clientX - rectLeft - left;
  if (rel < 0 || rel > width) return null;
  const idx = Math.floor((rel / width) * count);
  return idx < 0 || idx >= count ? null : idx;
}
