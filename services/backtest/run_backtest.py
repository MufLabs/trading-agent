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
from signal_quality import (  # noqa: E402
    SliceMetrics,
    evaluate_signal_quality,
    per_trade_edge_pct,
)
from split import split  # noqa: E402
from strategy import StrategyParams, buy_and_hold, run_backtest  # noqa: E402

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
        frame = raw[["open", "close"]].dropna()
        frame.to_csv(cache)

    frame.columns = [c.lower() for c in frame.columns]
    missing = {"open", "close"} - set(frame.columns)
    if missing:
        raise SystemExit(f"cached data for {ticker} is missing columns: {missing}")
    return frame.sort_index()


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

    report = evaluate_signal_quality(
        train_result.metrics("train"), val_result.metrics("validation")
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
        },
        "gate": report.as_dict(),
        "declared_edge_per_trade": edge,
        "required_edge": required,
        "edge_clears_cost": bool(edge is not None and edge >= required),
    }
    out = Path(args.out)
    out.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
    print(f"\nwritten: {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
