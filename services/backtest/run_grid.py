"""
Candidate grid: search many strategies, let the gate decide, write down every
rejection.

WHY A GRID AND NOT ONE STRATEGY
===============================
`run_backtest.py` evaluates one parameter set. That produces a pass/fail
judgement on a single hypothesis, and the honest sentence it supports is "I
tested this rule and it did not work".

This script searches a grid across three families and reports "of N candidates,
M survived". That is a different and much stronger claim: it says a search was
performed, not that one idea was glanced at.

THE HOLDout IS THE POINT
========================
Nothing here reads the holdout while searching. The holdout is a single-use
resource per ticker, and a candidate has to EARN its use by passing the gate on
train and validation first. In practice nothing passes, so the holdout is never
opened at all -- and that is reported explicitly rather than left implied.

This is the property that separates a search from a fishing expedition: a
fishing expedition looks at the holdout many times and reports the best. Here
the number of holdout accesses is a number we can print, and it is zero unless
a candidate earned it.

THE REJECTION LEDGER
====================
Every blocked candidate is appended to `rejections.jsonl`, one JSON object per
line, with the exact check that failed and the numbers behind it.

This is the useful half of the "memory" idea from the article that prompted it,
implemented without mem0 or any embedding provider: an append-only file that
survives between runs. Its purpose is narrow and concrete -- the next run can
say "you have already rejected these 96 combinations, here are the repeats"
instead of proposing them again. A lesson that says "strategy failed" is
worthless; a lesson that says "ema_12_26 on SPY failed train_validation_gap at
6.1pp against a 2.0pp limit" can be acted on.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from budget import MAX_ATTEMPTS_PER_TICKER, MAX_ATTEMPTS_TOTAL, assess_budget  # noqa: E402
from families import CandidateSpec, build_grid  # noqa: E402
from holdout_ledger import previous_reveals, record_reveal  # noqa: E402
from luck_test import random_entry_baseline  # noqa: E402
from run_backtest import load_prices  # noqa: E402
from signal_quality import evaluate_signal_quality  # noqa: E402
from split import split  # noqa: E402
from stability import assess_stability  # noqa: E402
from strategy import buy_and_hold, buy_and_hold_drawdown, run_backtest  # noqa: E402

LEDGER_PATH = HERE / "rejections.jsonl"
HOLDOUT_AUDIT_PATH = HERE / "holdout_audit.jsonl"
DEFAULT_TICKERS = ("VOO", "SPY", "QQQ", "DIA", "SCHD")


def load_ledger(path: Path) -> list[dict]:
    """Read the append-only rejection ledger. A missing file is an empty ledger."""
    if not path.exists():
        return []
    entries: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except json.JSONDecodeError:
            # A truncated final line from an interrupted run must not make the
            # whole history unreadable.
            continue
    return entries


def append_ledger(path: Path, entries: list[dict]) -> None:
    if not entries:
        return
    with path.open("a", encoding="utf-8") as handle:
        for entry in entries:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def evaluate_candidate(
    candidate: CandidateSpec,
    train_frame,
    validation_frame,
    *,
    starting_cash_usd: float,
) -> dict:
    """
    Run one candidate on train and validation only, and gate it.

    Deliberately no holdout argument: this function has no way to reach it.
    """
    signal_train = candidate.signal(train_frame["close"].astype(float))
    signal_val = candidate.signal(validation_frame["close"].astype(float))

    train_result = run_backtest(
        train_frame, starting_cash_usd=starting_cash_usd, signal=signal_train
    )
    val_result = run_backtest(
        validation_frame, starting_cash_usd=starting_cash_usd, signal=signal_val
    )

    bh_dd_val = buy_and_hold_drawdown(validation_frame)
    report = evaluate_signal_quality(
        train_result.metrics("train"),
        val_result.metrics("validation"),
        buy_hold_drawdown=bh_dd_val,
    )

    return {
        "candidate": candidate,
        "train_result": train_result,
        "val_result": val_result,
        "report": report,
        "bh_return_val": buy_and_hold(validation_frame),
        "bh_dd_val": bh_dd_val,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Search a grid of strategies; the gate decides each one"
    )
    parser.add_argument(
        "--tickers",
        default=",".join(DEFAULT_TICKERS),
        help="comma-separated tickers (must be in the R1 whitelist)",
    )
    parser.add_argument("--start", default=None)
    parser.add_argument("--years", type=int, default=6)
    parser.add_argument("--cash", type=float, default=10.0)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument(
        "--out", default=str(HERE / "grid_result.json"), help="where to write the grid JSON"
    )
    parser.add_argument(
        "--no-ledger",
        action="store_true",
        help="do not append to rejections.jsonl (use for throwaway experiments)",
    )
    args = parser.parse_args()

    tickers = [t.strip().upper() for t in args.tickers.split(",") if t.strip()]
    start = args.start or (date.today() - timedelta(days=365 * args.years)).isoformat()
    end = date.today().isoformat()

    grid = build_grid()

    # What have we already rejected? This is the ledger doing its only job:
    # making a repeat visible instead of silently re-running it.
    ledger = load_ledger(LEDGER_PATH)
    previously_rejected = {(e.get("ticker"), e.get("name")) for e in ledger}
    prior_reveals = previous_reveals(HOLDOUT_AUDIT_PATH)

    print("=" * 78)
    print("CANDIDATE GRID")
    print("=" * 78)
    print(f"period      : {start} .. {end}")
    print(f"tickers     : {', '.join(tickers)}")
    print(f"candidates  : {len(grid)} per ticker ({len(grid) * len(tickers)} backtests)")
    families = sorted({c.family for c in grid})
    print(f"families    : {', '.join(families)}")
    print(f"ledger      : {len(ledger)} prior rejections at {LEDGER_PATH.name}")
    if ledger:
        repeats = sum(1 for c in grid for t in tickers if (t, c.name) in previously_rejected)
        print(f"              {repeats} of this grid's combinations were already rejected before")
    if prior_reveals:
        # Say it out loud. A holdout that has been opened before is weaker
        # evidence than one that has not, and the reader is entitled to know
        # which they are looking at.
        detail = ", ".join(f"{t} x{n}" for t, n in sorted(prior_reveals.items()))
        print(f"holdout     : ALREADY REVEALED in earlier runs ({detail})")
        print("              This run's holdout numbers are therefore NOT a first look.")

    # The budget is declared before the search, not after it. Its purpose is to
    # fix the interpretation of a pass in advance; see budget.py.
    planned = [(ticker, candidate.name) for ticker in tickers for candidate in grid]
    budget = assess_budget(ledger, planned=planned)
    print(
        f"budget      : {budget.attempts_prior} distinct hypotheses tried so far "
        f"(limit {MAX_ATTEMPTS_TOTAL} total, {MAX_ATTEMPTS_PER_TICKER}/ticker)"
    )
    print(
        f"              this run adds {budget.attempts_new} new, "
        f"reaching {budget.attempts_total}"
    )
    print()

    run_stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    per_ticker: dict[str, dict] = {}
    new_ledger_entries: list[dict] = []
    holdout_accesses = 0
    total_passed = 0

    for ticker in tickers:
        print("-" * 78)
        print(f"{ticker}")
        print("-" * 78)

        frame = load_prices(ticker, start, end, offline=args.offline)
        data_split, holdout = split(frame)
        print(f"rows {len(frame)}  |  {data_split.windows.describe()}")

        results: list[dict] = []
        for candidate in grid:
            outcome = evaluate_candidate(
                candidate,
                data_split.train,
                data_split.validation,
                starting_cash_usd=args.cash,
            )
            report = outcome["report"]
            results.append(outcome)

            if not report.passed:
                failures = [c.name for c in report.failures]
                new_ledger_entries.append(
                    {
                        "run": run_stamp,
                        "ticker": ticker,
                        "name": candidate.name,
                        "family": candidate.family,
                        "params": dict(candidate.params),
                        "failures": failures,
                        "observed": {c.name: c.observed for c in report.failures},
                        "train_return": outcome["train_result"].net_return,
                        "validation_return": outcome["val_result"].net_return,
                        "validation_drawdown": outcome["val_result"].max_drawdown,
                        "validation_trades": outcome["val_result"].trades,
                        "buy_hold_drawdown": outcome["bh_dd_val"],
                    }
                )

        passed = [r for r in results if r["report"].passed]
        total_passed += len(passed)

        # Print a compact table, sorted by validation return so the best
        # candidate is visible even when everything is blocked. Sorting by a
        # number the gate ignores would hide which one came closest.
        results.sort(key=lambda r: r["val_result"].net_return, reverse=True)
        print(f"{'candidate':<16} {'train':>9} {'valid':>9} {'val DD':>8} {'vs mkt':>7} {'trd':>4}  verdict")
        for r in results:
            c = r["candidate"]
            ratio = r["report"].relative_drawdown
            ratio_text = f"{ratio:.2f}x" if ratio is not None else "  n/a"
            verdict = "PASS" if r["report"].passed else "BLOCK"
            print(
                f"{c.describe():<16} "
                f"{r['train_result'].net_return * 100:+8.2f}% "
                f"{r['val_result'].net_return * 100:+8.2f}% "
                f"{r['val_result'].max_drawdown * 100:7.2f}% "
                f"{ratio_text:>7} "
                f"{r['val_result'].trades:4d}  {verdict}"
            )

        bh_val_return = buy_and_hold(data_split.validation)
        bh_val_dd = buy_and_hold_drawdown(data_split.validation)
        print(f"  buy & hold: {bh_val_return * 100:+.2f}%  drawdown {bh_val_dd * 100:.2f}%")
        print(f"  summary   : {len(results)} candidates, {len(passed)} passed, "
              f"{len(results) - len(passed)} blocked")

        # Most common failure across the whole grid, which is the most useful
        # single line in the report: it says what actually binds.
        failure_counts: dict[str, int] = {}
        for r in results:
            for check in r["report"].failures:
                failure_counts[check.name] = failure_counts.get(check.name, 0) + 1
        if failure_counts:
            top = sorted(failure_counts.items(), key=lambda kv: -kv[1])
            print(f"  top block : " + ", ".join(f"{n} ({c}/{len(results)})" for n, c in top[:3]))

        # --- pre-holdout filters --------------------------------------------
        # The holdout is the one resource that cannot be spent twice. Anything
        # that can be checked without it must be checked BEFORE it, which is the
        # whole reason stability and the luck test sit here and not afterwards.
        flat = [
            {
                "name": r["candidate"].name,
                "family": r["candidate"].family,
                "train_return": r["train_result"].net_return,
                "validation_return": r["val_result"].net_return,
            }
            for r in results
        ]
        stability_by_name: dict[str, dict] = {}
        luck_by_name: dict[str, dict] = {}
        eligible: list[dict] = []

        if passed:
            print("  stability :")
            for r in passed:
                row = next(f for f in flat if f["name"] == r["candidate"].name)
                verdict = assess_stability(row, flat)
                stability_by_name[r["candidate"].name] = verdict.to_dict()
                print(f"    {verdict.describe()}")
                if verdict.stable:
                    eligible.append(r)

            refused = [r for r in passed if r not in eligible]
            if refused and not eligible:
                print(
                    "  stability : every survivor is an isolated point -- refusing all "
                    "of them before the holdout is spent"
                )

            print("  luck test :")
            for r in eligible:
                luck = random_entry_baseline(
                    data_split.validation,
                    r["val_result"],
                    starting_cash_usd=args.cash,
                )
                luck_by_name[r["candidate"].name] = luck.to_dict()
                print(f"    {r['candidate'].name:<14} {luck.describe()}")

            # A powered test that finds nothing is a reason not to spend the
            # holdout. An underpowered one is not: "I cannot tell" must not be
            # laundered into "it failed".
            blocked_by_luck = [
                r
                for r in eligible
                if luck_by_name[r["candidate"].name]["significant"] is False
                and not luck_by_name[r["candidate"].name]["underpowered"]
            ]
            if blocked_by_luck:
                print(
                    f"  luck test : {len(blocked_by_luck)} survivor(s) indistinguishable "
                    "from chance with adequate power -- not spending the holdout"
                )
            eligible = [r for r in eligible if r not in blocked_by_luck]

        # --- holdout: only for a candidate that earned it, at most once ------
        holdout_block = None
        if eligible:
            best = max(eligible, key=lambda r: r["val_result"].net_return)
            rows = holdout.reveal(
                reason=f"grid: best candidate clearing gate + stability + luck ({best['candidate'].name}) on {ticker}"
            )
            holdout_accesses += 1
            hold_result = run_backtest(
                rows,
                starting_cash_usd=args.cash,
                signal=best["candidate"].signal(rows["close"].astype(float)),
            )
            holdout_block = {
                "candidate": best["candidate"].name,
                "return": hold_result.net_return,
                "max_drawdown": hold_result.max_drawdown,
                "trades": hold_result.trades,
                "buy_hold_return": buy_and_hold(rows),
                "audit": holdout.audit(),
            }
            record_reveal(
                HOLDOUT_AUDIT_PATH,
                ticker=ticker,
                candidate=best["candidate"].name,
                reason="grid: cleared gate + stability + luck",
                result={
                    "return": hold_result.net_return,
                    "max_drawdown": hold_result.max_drawdown,
                    "trades": hold_result.trades,
                    "buy_hold_return": buy_and_hold(rows),
                },
            )
            print(
                f"  HOLDOUT   : {best['candidate'].describe()} -> "
                f"{hold_result.net_return * 100:+.2f}% "
                f"(buy & hold {buy_and_hold(rows) * 100:+.2f}%)"
            )
            if prior_reveals.get(ticker):
                print(
                    f"  WARNING   : {ticker}'s holdout had already been revealed "
                    f"{prior_reveals[ticker]}x -- this is not a clean out-of-sample result"
                )
        elif passed:
            print("  holdout   : NOT OPENED -- survivors existed but none cleared the "
                  "pre-holdout filters")
        else:
            print("  holdout   : NOT OPENED -- nothing earned it")
        print()

        per_ticker[ticker] = {
            "rows": len(frame),
            "windows": data_split.windows.describe(),
            "buy_hold": {
                "validation_return": bh_val_return,
                "validation_max_drawdown": bh_val_dd,
            },
            "candidates": [
                {
                    "name": r["candidate"].name,
                    "family": r["candidate"].family,
                    "params": dict(r["candidate"].params),
                    "train": asdict(r["train_result"].metrics("train")),
                    "validation": asdict(r["val_result"].metrics("validation")),
                    "relative_drawdown": r["report"].relative_drawdown,
                    "verdict": r["report"].verdict.value,
                    "failures": [c.name for c in r["report"].failures],
                    "checks": [
                        {
                            "name": c.name,
                            "passed": c.passed,
                            "observed": c.observed,
                            "requirement": c.requirement,
                        }
                        for c in r["report"].checks
                    ],
                }
                for r in results
            ],
            "stability": stability_by_name,
            "luck": luck_by_name,
            "holdout": holdout_block,
        }

    # --- write the artefacts -------------------------------------------------
    payload = {
        "generated_at": run_stamp,
        "period": {"start": start, "end": end},
        "capital_usd": args.cash,
        "grid_size": len(grid),
        "tickers": tickers,
        "totals": {
            "candidates_evaluated": len(grid) * len(tickers),
            "passed": total_passed,
            "blocked": len(grid) * len(tickers) - total_passed,
            "holdout_accesses": holdout_accesses,
            "refused_by_stability": sum(
                1
                for t in per_ticker.values()
                for v in t.get("stability", {}).values()
                if not v.get("stable", True)
            ),
        },
        "budget": budget.to_dict(),
        "results": per_ticker,
    }
    out = Path(args.out)
    out.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")

    if not args.no_ledger:
        append_ledger(LEDGER_PATH, new_ledger_entries)

    print("=" * 78)
    print("TOTAL")
    print("=" * 78)
    print(f"candidates evaluated : {len(grid) * len(tickers)}")
    print(f"passed the gate      : {total_passed}")
    print(f"blocked              : {len(grid) * len(tickers) - total_passed}")
    print(f"holdout accesses     : {holdout_accesses}")
    print(f"search budget        : {budget.describe()}")
    print()
    if budget.exhausted:
        print("BUDGET EXHAUSTED. Any candidate that passes from here on is a survivor of")
        print("an over-searched space, and a pass is not evidence. The gate verdict is")
        print("unchanged -- what changes is what this run is allowed to claim.")
        print()
    if total_passed == 0:
        print("No candidate passed. That is a complete and useful answer: it says the")
        print("search was performed and nothing in it survived, not that one idea failed.")
        print("Nothing may be declared as having an edge, and the holdout stays closed.")
    elif holdout_accesses == 0:
        print(f"{total_passed} candidate(s) cleared the gate but none survived the pre-holdout")
        print("filters (stability, then luck). The holdout was NOT spent on any of them.")
        print("That is the filters doing their job: clearing five thresholds is not evidence,")
        print("and finding that out before the one-shot test is the point of having them.")
    else:
        print(f"{total_passed} candidate(s) passed on validation. Their holdout numbers are")
        print("above and in the JSON. Passing is the START of paper testing, not the end.")
    print()
    print(f"written: {out}")
    if not args.no_ledger:
        print(f"ledger : {LEDGER_PATH} (+{len(new_ledger_entries)} entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
