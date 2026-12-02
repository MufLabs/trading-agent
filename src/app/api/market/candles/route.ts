import { readFile } from "node:fs/promises";
import path from "node:path";

import type { NextResponse } from "next/server";

import type { ChartWirePayload } from "../../../../components/chart/chart-contract";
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

const RESULTS_DIR = path.join(process.cwd(), "services", "backtest", "results");
const LEGACY_RESULT_PATH = path.join(process.cwd(), "services", "backtest", "backtest_result.json");

/** Reads a result file, or null when it simply is not there. */
async function readResult(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Resolves the run for `ticker`.
 *
 * Each ETF gets its own file under `services/backtest/results/`. The legacy
 * single-ticker `backtest_result.json` is still honoured for the ticker it
 * actually describes, so existing deployments keep working without a migration.
 * A ticker with no run returns null rather than borrowing another series --
 * relabelling VOO's candles as QQQ is the one thing this endpoint must never do.
 */
async function loadPayload(ticker: string): Promise<ChartWirePayload> {
  const perTicker = await readResult(path.join(RESULTS_DIR, `${ticker}.json`));
  const legacy =
    perTicker === null && ticker === "VOO" ? await readResult(LEGACY_RESULT_PATH) : null;
  const text = perTicker ?? legacy;

  if (text === null) {
    throw new HttpError(
      404,
      "NO_BACKTEST_RUN",
      `No hay corrida de backtest para ${ticker}. Genera una con ` +
        `\`python services/backtest/run_backtest.py --ticker ${ticker}\`; el gráfico ` +
        "se dibuja desde esa corrida, no desde precios en vivo.",
    );
  }

  let parsed: ChartWirePayload;
  try {
    parsed = JSON.parse(text) as ChartWirePayload;
  } catch {
    throw new HttpError(
      500,
      "CORRUPT_BACKTEST_RESULT",
      `The backtest result for ${ticker} is not valid JSON. Re-run the harness.`,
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

  // Same rule for the trend lines and the gate. The client normalises missing
  // values defensively, but a legacy result should be reported as legacy, not
  // quietly rendered as "no trend" and "gate failed".
  const ma = parsed.moving_averages;
  if (!Array.isArray(ma?.fast) || !Array.isArray(ma?.slow)) {
    throw new HttpError(
      409,
      "STALE_BACKTEST_RESULT",
      "The backtest result predates moving-average export. Re-run `run_backtest.py` to regenerate it.",
    );
  }
  if (typeof parsed.gate?.verdict !== "string") {
    throw new HttpError(
      409,
      "STALE_BACKTEST_RESULT",
      "The backtest result has no gate verdict. Re-run `run_backtest.py` to regenerate it.",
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

    const payload = await loadPayload(requested);

    return jsonOk({
      ...payload,
      // `requestedTicker` is echoed so the client can prove the series it drew
      // is the one it asked for. If these ever diverge, the UI says so instead
      // of drawing another instrument's prices under this label.
      requestedTicker: requested,
      availableInFile: payload.ticker,
    });
  });
