/**
 * The chart wire contract.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The route and the React component used to declare their own, separate
 * interfaces for the same payload. Nothing linked them: the route's type said
 * `moving_averages` (the JSON's snake_case) and the component's type said
 * `movingAverages` (camelCase), and the client cast between them with an
 * unchecked `as`. TypeScript believed the cast, the browser did not, and the
 * dashboard died at runtime with
 *
 *     TypeError: Cannot read properties of undefined (reading 'fast')
 *
 * A cast is a promise the compiler cannot check. This module is that promise
 * made checkable: ONE declaration of the payload, imported by both sides. If
 * the wire format changes, the compiler now says so.
 *
 * The naming convention is deliberate: the payload keeps the harness's
 * snake_case keys so the route can spread the JSON without translation, and a
 * single normalisation step converts to the camelCase the components use. One
 * boundary, one conversion -- instead of a rename that happens to work in one
 * direction and silently fails in the other.
 */

/** One daily bar. `high`/`low` may be absent in a legacy payload. */
export interface Candle {
  readonly date: string;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
}

/** One executed trade. Mirrors `TradeRecord.to_json()` in the Python harness. */
export interface TradeMarker {
  readonly date: string;
  readonly side: "BUY" | "SELL";
  readonly price_usd: number;
  readonly shares: number;
  readonly cost_usd: number;
}

/** Explicit ISO date bounds of one evaluation slice. */
export interface SliceBounds {
  readonly start: string;
  readonly end: string;
}

/** One point of a moving-average line. */
export interface MaPoint {
  readonly date: string;
  readonly value: number;
}

/** The gate outcome as written by the Python harness. */
export interface GateInfo {
  /** "PASSED" or "FAILED". The harness has no boolean field. */
  readonly verdict: string;
  readonly failures: readonly string[];
}

/**
 * The payload exactly as it appears in `backtest_result.json` and over the
 * wire. This is the shape the route reads and sends.
 */
export interface ChartWirePayload {
  readonly ticker: string;
  readonly period: { readonly start: string; readonly end: string };
  readonly params: { readonly fast_window: number; readonly slow_window: number };
  readonly slices: {
    readonly train: SliceBounds;
    readonly validation: SliceBounds;
    readonly holdout: SliceBounds;
  };
  readonly trades: {
    readonly train: readonly TradeMarker[];
    readonly validation: readonly TradeMarker[];
    readonly holdout: readonly TradeMarker[];
  };
  readonly moving_averages: { readonly fast: readonly MaPoint[]; readonly slow: readonly MaPoint[] };
  readonly candles: readonly Candle[];
  readonly gate: GateInfo;
}

/**
 * The payload in the camelCase the components consume.
 *
 * `gatePassed` is DERIVED from `gate.verdict`, not read from a field that does
 * not exist. The harness never wrote `gate.passed`; reading it would have
 * yielded `undefined` -- falsy -- so a strategy that PASSED the gate would
 * have been labelled as failed.
 */
export interface ChartPayload {
  readonly ticker: string;
  readonly period: { readonly start: string; readonly end: string };
  readonly params: { readonly fast_window: number; readonly slow_window: number };
  readonly slices: {
    readonly train: SliceBounds;
    readonly validation: SliceBounds;
    readonly holdout: SliceBounds;
  };
  readonly trades: {
    readonly train: readonly TradeMarker[];
    readonly validation: readonly TradeMarker[];
    readonly holdout: readonly TradeMarker[];
  };
  readonly movingAverages: { readonly fast: readonly MaPoint[]; readonly slow: readonly MaPoint[] };
  readonly candles: readonly Candle[];
  readonly gatePassed: boolean;
}

/**
 * Normalise the wire payload into the component payload.
 *
 * Defensive on purpose. A missing array is replaced with an empty one rather
 * than left undefined, because `undefined.fast` is a runtime crash in React
 * while an empty line is merely an empty line. The chart must degrade, not
 * take the dashboard down with it.
 */
export function toChartPayload(wire: ChartWirePayload): ChartPayload {
  const ma = wire.moving_averages;

  return {
    ticker: wire.ticker,
    period: wire.period,
    params: wire.params,
    slices: wire.slices,
    trades: {
      train: wire.trades?.train ?? [],
      validation: wire.trades?.validation ?? [],
      holdout: wire.trades?.holdout ?? [],
    },
    movingAverages: {
      fast: ma?.fast ?? [],
      slow: ma?.slow ?? [],
    },
    candles: wire.candles ?? [],
    // The harness writes the verdict as a string. Anything other than an
    // explicit "PASSED" counts as a failure -- a missing or misspelt verdict
    // must never read as a pass.
    gatePassed: wire.gate?.verdict === "PASSED",
  };
}
