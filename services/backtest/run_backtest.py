"""
Run the honest backtest against real market data.

This is the script that produces the number. It is deliberately the only place
that combines the split, the strategy, the cost model and the quality gate, so
that there is exactly one path from "raw prices" to "declared edge" and no
opportunity for a more flattering path to exist.

USAGE
    python run_backtest.py                       # default: VOO, 2019-01-01..2024-12-31
    python run_backtest.py --ticker SPY --years 5
    python run_backtest.py --offline             # use the committed CSV cache

WHAT IT PRINTS
    Slice dates and sizes, per-slice net returns with and without costs, the
    buy-and-hold baseline, every gate check, and finally either a declared edge
    or an explicit statement that no edge may be declared.

The holdout is evaluated exactly once, at the end, and the fact that it was
used is recorded in the output. There is no flag to skip that.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from cost_model import MIN_EDGE_TO_COST_RATIO, estimate_cost  # noqa: E402
from holdout_ledger import record_reveal  # noqa: E402
from signal_quality import (  # noqa: E402
    SliceMetrics,
    evaluate_signal_quality,
    per_trade_edge_pct,
)
from split import split  # noqa: E402
from strategy import StrategyParams, buy_and_hold, buy_and_hold_drawdown, run_backtest  # noqa: E402

CACHE_DIR = HERE / "data"


def load_prices(ticker: str, start: str, end: str, *, offline: bool) -> pd.DataFrame:
    """
    Fetch daily OHLC from Yahoo via yfinance, with an on-disk cache.

    `auto_adjust=True` matters: without it, split and dividend events appear as
    fake price cliffs, which a moving-average strategy reads as enormous
    reversals and trades against. That single flag has probably produced more
    fake backtest profits than any other.
    """
    CACHE_DIR.mkdir(exist_ok=True)
    cache = CACHE_DIR / f"{ticker}_{start}_{end}.csv"

    if cache.exists():
        frame = pd.read_csv(cache, index_col=0, parse_dates=True)
    elif offline:
        raise SystemExit(
            f"offline mode and no cache at {cache}. Run once without --offline to populate it."
        )
    else:
        import yfinance as yf

        raw = yf.download(ticker, start=start, end=end, auto_adjust=True, progress=False)
        if raw is None or len(raw) == 0:
            raise SystemExit(f"yfinance returned no rows for {ticker} {start}..{end}")
        if isinstance(raw.columns, pd.MultiIndex):
            raw.columns = [c[0].lower() for c in raw.columns]
        else:
            raw.columns = [c.lower() for c in raw.columns]
        # high/low are kept for candlestick rendering. The backtest itself only
        # needs open/close, but a chart drawn from open/close alone cannot show
        # wicks, and a candlestick without wicks is a bar chart pretending to be
        # one. Caching them costs a few bytes.
        wanted = [c for c in ("open", "high", "low", "close") if c in raw.columns]
        if not {"open", "close"}.issubset(wanted):
            raise SystemExit(f"yfinance response for {ticker} is missing open/close columns")
        frame = raw[wanted].dropna()
        frame.to_csv(cache)

    frame.columns = [c.lower() for c in frame.columns]
    missing = {"open", "close"} - set(frame.columns)
    if missing:
        raise SystemExit(f"cached data for {ticker} is missing columns: {missing}")
    return frame.sort_index()


def _slice_bounds(rows: "pd.DataFrame") -> dict[str, str]:
    """First and last date of a slice, for chart shading."""
    if len(rows) == 0:
        return {"start": "", "end": ""}
    return {
        "start": rows.index[0].strftime("%Y-%m-%d"),
        "end": rows.index[-1].strftime("%Y-%m-%d"),
    }


def _moving_averages(frame: "pd.DataFrame", params: StrategyParams) -> dict[str, list]:
    """
    The two SMAs the rule is built on, sampled to keep the payload small.

    Emitting every bar would ship ~1,500 points per line for a chart that
    renders a few hundred pixels wide. Sampling every Nth bar loses nothing
    visible and keeps the JSON in the tens of kilobytes. The last point is
    always included so the line reaches the right edge of the plot.
    """
    close = frame["close"].astype(float)
    fast = close.rolling(params.fast_window, min_periods=params.fast_window).mean()
    slow = close.rolling(params.slow_window, min_periods=params.slow_window).mean()

    step = max(1, len(frame) // 400)

    def sample(series: "pd.Series") -> list:
        points = []
        for i in range(0, len(series), step):
            value = series.iloc[i]
            if value == value:  # NaN-safe check without importing math here
                points.append({"date": series.index[i].strftime("%Y-%m-%d"), "value": round(float(value), 6)})
        tail = series.index[-1]
        if series.iloc[-1] == series.iloc[-1] and (not points or points[-1]["date"] != tail.strftime("%Y-%m-%d")):
            points.append({"date": tail.strftime("%Y-%m-%d"), "value": round(float(series.iloc[-1]), 6)})
        return points

    return {"fast": sample(fast), "slow": sample(slow)}


def _candles(frame: "pd.DataFrame") -> list[dict[str, object]]:
    """
    OHLC bars for the candlestick chart, one entry per trading day.

    Unlike the moving averages this is NOT sampled. A candle is a discrete
    event with a date; dropping every Nth one would make the chart claim the
    market was closed on days it traded. At ~1,500 bars the payload grows by
    roughly 100 KB, which is an acceptable price for a chart that does not
    quietly misrepresent its own resolution.

    Days missing a high or low fall back to the wider of open/close, so an
    incomplete row still renders a plausible body instead of a zero-height wick
    hanging off the axis.
    """
    has_hl = {"high", "low"}.issubset(frame.columns)
    out: list[dict[str, object]] = []
    for ts, row in frame.iterrows():
        o = float(row["open"])
        c = float(row["close"])
        if has_hl and row["high"] == row["high"] and row["low"] == row["low"]:
            h = float(row["high"])
            lo = float(row["low"])
        else:
            h, lo = max(o, c), min(o, c)
        out.append(
            {
                "date": ts.strftime("%Y-%m-%d"),
                "open": round(o, 4),
                "high": round(max(h, o, c), 4),
                "low": round(min(lo, o, c), 4),
                "close": round(c, 4),
            }
        )
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Honest backtest with a locked holdout")
    parser.add_argument("--ticker", default="VOO")
    parser.add_argument("--start", default=None)
    parser.add_argument("--years", type=int, default=6)
    parser.add_argument("--fast", type=int, default=20)
    parser.add_argument("--slow", type=int, default=60)
    parser.add_argument("--cash", type=float, default=10.0)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument(
        "--out", default=str(HERE / "backtest_result.json"), help="where to write the JSON result"
    )
    args = parser.parse_args()

    start = args.start or (date.today() - timedelta(days=365 * args.years)).isoformat()
    end = date.today().isoformat()

    print(f"ticker      : {args.ticker}")
    print(f"period      : {start} .. {end}")
    print(f"strategy    : SMA({args.fast}) > SMA({args.slow}), long-only, next-bar execution")
    print(f"capital     : ${args.cash:.2f}")
    print()

    frame = load_prices(args.ticker, start, end, offline=args.offline)
    print(f"rows        : {len(frame)} trading days ({frame.index[0].date()} .. {frame.index[-1].date()})")

    params = StrategyParams(fast_window=args.fast, slow_window=args.slow)
    data_split, holdout = split(frame)
    print(f"split       : {data_split.windows.describe()}")
    print()

    # --- TRAIN and VALIDATION: the only slices anyone may look at while tuning
    train_result = run_backtest(data_split.train, params, starting_cash_usd=args.cash)
    val_result = run_backtest(data_split.validation, params, starting_cash_usd=args.cash)

    # The risk check is relative to simply holding the ETF, so the gate needs
    # that reference. Measured on the SAME validation window as the strategy:
    # comparing a 14-month strategy drawdown against a 6-year market drawdown
    # would flatter the strategy for no reason.
    bh_dd_val = buy_and_hold_drawdown(data_split.validation)

    report = evaluate_signal_quality(
        train_result.metrics("train"),
        val_result.metrics("validation"),
        buy_hold_drawdown=bh_dd_val,
    )

    def show(name: str, r) -> None:
        print(
            f"{name:<12} {r.net_return * 100:+7.3f}% net  "
            f"{r.gross_return * 100:+7.3f}% gross  "
            f"dd {r.max_drawdown * 100:5.2f}%  "
            f"{r.trades:3d} trades  costs ${r.total_cost_usd:.4f}  "
            f"exposure {r.exposure_pct * 100:4.1f}%"
        )

    show("train", train_result)
    show("validation", val_result)
    bh_train = buy_and_hold(data_split.train)
    bh_val = buy_and_hold(data_split.validation)
    print(f"{'buy & hold':<12} {bh_train * 100:+7.3f}% train, {bh_val * 100:+7.3f}% validation")
    print()
    # The comparison that actually decides whether the strategy earns its keep.
    # A strategy that returns +10% while the ETF returned +20% has destroyed
    # value relative to doing nothing, even though "+10%" sounds like success.
    print(
        f"excess vs holding  train {(train_result.net_return - bh_train) * 100:+.2f}pp   "
        f"validation {(val_result.net_return - bh_val) * 100:+.2f}pp"
    )
    print()
    print(report.summary())
    print()

    # --- HOLDout: exactly one evaluation, at the end, after the gate
    print("Evaluating the locked holdout (this is its single permitted use).")
    holdout_rows = holdout.reveal(reason="final single evaluation reported in backtest_result.json")
    test_result = run_backtest(holdout_rows, params, starting_cash_usd=args.cash)
    bh_test = buy_and_hold(holdout_rows)
    # Record the reveal outside this process. `Holdout` only prevents a second
    # use within one run; without this line, re-running the script would quietly
    # look at the holdout again and the "single evaluation" claim would be false.
    record_reveal(
        HERE / "holdout_audit.jsonl",
        ticker=args.ticker,
        candidate=f"sma_{args.fast}_{args.slow}",
        reason=f"run_backtest: final evaluation written to {Path(args.out).name}",
        result={
            "return": test_result.net_return,
            "max_drawdown": test_result.max_drawdown,
            "trades": test_result.trades,
            "buy_hold_return": bh_test,
        },
    )
    show("holdout", test_result)
    print(f"{'buy & hold':<12} {bh_test * 100:+7.3f}% holdout")
    print(f"{'excess':<12} {(test_result.net_return - bh_test) * 100:+.2f}pp vs holding the ETF")
    print()

    # --- what may be declared
    edge = per_trade_edge_pct(report)
    cost = estimate_cost("BUY", max(args.cash, 1.0), float(frame["close"].iloc[-1]))
    required = cost.required_edge_pct

    print("--- verdict ---")
    if edge is None:
        print("NO EDGE DECLARED. The signal-quality gate failed, so the strategy is UNPROVEN.")
        print("AGENT_EXPECTED_EDGE_PCT must stay unset. R5 will keep rejecting every order,")
        print("which is the correct behaviour for an unvalidated strategy.")
    else:
        print(f"Gate PASSED. Per-trade validation edge: {edge * 100:+.4f}%")
        print(f"R5 requires at least {required * 100:.4f}% (round-trip cost x {MIN_EDGE_TO_COST_RATIO}).")
        if edge >= required:
            print(f"This edge clears the cost hurdle. AGENT_EXPECTED_EDGE_PCT could be set to {edge:.6f}.")
        else:
            print("This edge does NOT clear the cost hurdle. Trading at this frequency")
            print("would lose money on average. Do not set AGENT_EXPECTED_EDGE_PCT.")
        print()
        print("Honest reading: even a pass means 'not ruled out', not 'profitable'.")
        print(f"The holdout returned {test_result.net_return * 100:+.3f}% net, which is the only")
        print("number in this report that was never used to make a decision.")

    # The baseline comparison stands regardless of the gate. A strategy that
    # returns +10% while the ETF returned +20% has destroyed value relative to
    # doing nothing, and no amount of gate-passing changes that.
    print()
    if test_result.net_return < bh_test:
        print(
            f"NOTE: the strategy underperformed simply holding {args.ticker} on the holdout "
            f"({test_result.net_return * 100:+.3f}% vs {bh_test * 100:+.3f}%, "
            f"{(test_result.net_return - bh_test) * 100:+.2f}pp)."
        )
        print("Trading actively made the investor poorer than doing nothing, which is the")
        print("result that matters and the one no metric in this file can excuse.")

    payload = {
        "ticker": args.ticker,
        "period": {"start": start, "end": end},
        "params": asdict(params),
        "capital_usd": args.cash,
        "rows": len(frame),
        "holdout_audit": holdout.audit(),
        "train": asdict(train_result.metrics("train")),
        "validation": asdict(val_result.metrics("validation")),
        "holdout": asdict(test_result.metrics("holdout")),
        "buy_and_hold": {
            "train": buy_and_hold(data_split.train),
            "validation": buy_and_hold(data_split.validation),
            "holdout": buy_and_hold(holdout_rows),
            # Drawdown of the reference position, not just its return. The
            # gate's risk check is a ratio against this number, so it has to be
            # in the artefact for the verdict to be reproducible.
            "train_max_drawdown": buy_and_hold_drawdown(data_split.train),
            "validation_max_drawdown": bh_dd_val,
            "holdout_max_drawdown": buy_and_hold_drawdown(holdout_rows),
        },
        "gate": report.as_dict(),
        "declared_edge_per_trade": edge,
        "required_edge": required,
        "edge_clears_cost": bool(edge is not None and edge >= required),
        # --- chart payload -------------------------------------------------
        # The split boundaries are emitted as explicit dates rather than
        # indices so the chart can shade the holdout without knowing how the
        # loader partitions rows. A chart that guessed at boundaries would be
        # able to draw the holdout in the wrong place, and shading the wrong
        # region is worse than not shading at all.
        "slices": {
            "train": _slice_bounds(data_split.train),
            "validation": _slice_bounds(data_split.validation),
            "holdout": _slice_bounds(holdout_rows),
        },
        "trades": {
            "train": [t.to_json() for t in train_result.trade_log],
            "validation": [t.to_json() for t in val_result.trade_log],
            "holdout": [t.to_json() for t in test_result.trade_log],
        },
        "moving_averages": _moving_averages(frame, params),
        "candles": _candles(frame),
    }
    out = Path(args.out)
    out.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
    print(f"\nwritten: {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
