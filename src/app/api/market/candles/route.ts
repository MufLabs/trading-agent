import { readFile } from "node:fs/promises";
import path from "node:path";

import type { NextResponse } from "next/server";

import { ALLOWED_ETFS, isWhitelistedTicker } from "../../../../lib/config";
import { HttpError, jsonOk, route } from "../../../../lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves the chart payload produced by the backtest harness.
 *
 * WHY IT READS A FILE INSTEAD OF CALLING YAHOO
 * --------------------------------------------
 * The chart must show the *same* history the backtest was measured on. If this
 * route fetched fresh prices, the markers (which come from the backtest run)
 * would be plotted against a different price series than the one that produced
 * them, and the trades would appear to happen at prices that never existed on
 * the chart. Reading the harness's own output keeps the two honest by
 * construction, and costs no network call per page load.
 *
 * The trade-off is that the chart is only as fresh as the last `run_backtest.py`
 * invocation. That is the correct trade for a research console: a stale-but-
 * consistent chart beats a live-but-inconsistent one.
 */

const RESULT_PATH = path.join(process.cwd(), "services", "backtest", "backtest_result.json");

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
  readonly shares: number;
  readonly cost_usd: number;
}

export interface SliceBounds {
  readonly start: string;
  readonly end: string;
}

export interface MaPoint {
  readonly date: string;
  readonly value: number;
}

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
  readonly moving_averages: { readonly fast: readonly MaPoint[]; readonly slow: readonly MaPoint[] };
  readonly candles: readonly Candle[];
  readonly gate: { readonly passed: boolean };
}

interface RawPayload extends ChartPayload {
  readonly ticker: string;
}

async function loadPayload(): Promise<ChartPayload> {
  let text: string;
  try {
    text = await readFile(RESULT_PATH, "utf8");
  } catch {
    throw new HttpError(
      404,
      "NO_BACKTEST_RESULT",
      "No backtest result found. Run `python services/backtest/run_backtest.py` first; " +
        "the chart is drawn from that run, not from live prices.",
    );
  }

  let parsed: RawPayload;
  try {
    parsed = JSON.parse(text) as RawPayload;
  } catch {
    throw new HttpError(
      500,
      "CORRUPT_BACKTEST_RESULT",
      "backtest_result.json is not valid JSON. Re-run the harness to regenerate it.",
    );
  }

  // A payload written by an older harness has no candles. Failing loudly here is
  // better than rendering an empty axis and letting someone conclude the market
  // was closed for six years.
  if (!Array.isArray(parsed.candles) || parsed.candles.length === 0) {
    throw new HttpError(
      409,
      "STALE_BACKTEST_RESULT",
      "The backtest result predates candle export. Re-run `run_backtest.py` to regenerate it.",
    );
  }

  return parsed;
}

/**
 * Query: `?ticker=VOO`.
 *
 * The ticker is validated against the same whitelist the risk middleware uses,
 * so this endpoint cannot become a back door for fetching an instrument the
 * agent is forbidden to trade. It only ever *labels* the payload anyway -- the
 * result file is a single ticker's run -- but an endpoint that accepts arbitrary
 * strings is an endpoint someone will eventually point at something else.
 */
export const GET = (request: Request): Promise<NextResponse> =>
  route(async () => {
    const requested = new URL(request.url).searchParams.get("ticker") ?? "VOO";

    if (!isWhitelistedTicker(requested)) {
      throw new HttpError(
        400,
        "TICKER_NOT_ALLOWED",
        `"${requested}" is not in the tradable universe (${ALLOWED_ETFS.join(", ")}).`,
      );
    }

    const payload = await loadPayload();

    return jsonOk({
      ...payload,
      // The requested ticker is echoed as `requestedTicker` rather than
      // overwriting `ticker`: the file describes VOO, and relabelling it as QQQ
      // because the user clicked a button would be a lie the UI then draws.
      requestedTicker: requested,
      availableInFile: payload.ticker,
    });
  });
