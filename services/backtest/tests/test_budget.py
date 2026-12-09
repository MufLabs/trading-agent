"""
Tests for the search budget.

The load-bearing decision here is that the budget counts DISTINCT hypotheses,
not rows in the ledger. Re-running a rejected candidate after a bug fix must not
consume budget, or the mechanism would punish exactly the behaviour it should
reward.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from budget import (  # noqa: E402
    MAX_ATTEMPTS_PER_TICKER,
    MAX_ATTEMPTS_TOTAL,
    assess_budget,
)


def entry(ticker: str, name: str) -> dict:
    return {"ticker": ticker, "name": name}


def test_repeating_a_rejected_candidate_costs_nothing() -> None:
    ledger = [entry("SPY", "sma_20_60")]
    status = assess_budget(ledger, planned=[("SPY", "sma_20_60")])

    assert status.attempts_prior == 1
    assert status.attempts_new == 0
    assert status.attempts_total == 1


def test_only_genuinely_new_hypotheses_are_counted() -> None:
    ledger = [entry("SPY", "sma_20_60")]
    status = assess_budget(
        ledger, planned=[("SPY", "sma_20_60"), ("SPY", "ema_9_21"), ("QQQ", "sma_20_60")]
    )

    assert status.attempts_new == 2
    assert status.attempts_total == 3


def test_duplicate_ledger_rows_collapse() -> None:
    # Two runs of the same grid produce two identical rows per candidate. The
    # count must be of hypotheses, not of file lines.
    ledger = [entry("SPY", "sma_20_60"), entry("SPY", "sma_20_60")]
    status = assess_budget(ledger, planned=[])

    assert status.attempts_total == 1


def test_ticker_case_and_whitespace_do_not_split_a_hypothesis() -> None:
    status = assess_budget([entry("spy", "sma_20_60")], planned=[("SPY", "sma_20_60")])

    assert status.attempts_total == 1


def test_budget_is_not_exhausted_below_the_limit() -> None:
    status = assess_budget([], planned=[("SPY", f"c{i}") for i in range(10)])

    assert status.exhausted is False
    assert "EXHAUSTED" not in status.describe()


def test_total_limit_is_enforced() -> None:
    planned = [("SPY", f"c{i}") for i in range(MAX_ATTEMPTS_TOTAL + 1)]
    status = assess_budget([], planned=planned)

    assert status.total_exhausted is True
    assert status.exhausted is True
    assert "not evidence" in status.describe()


def test_per_ticker_limit_is_enforced_independently() -> None:
    planned = [("QQQ", f"c{i}") for i in range(MAX_ATTEMPTS_PER_TICKER + 1)]
    status = assess_budget([], planned=planned)

    assert status.total_exhausted is False
    assert status.exhausted is True
    assert status.exhausted_tickers() == [f"QQQ ({MAX_ATTEMPTS_PER_TICKER + 1}/{MAX_ATTEMPTS_PER_TICKER})"]


def test_serialises_to_plain_json_types() -> None:
    payload = assess_budget([entry("SPY", "a")], planned=[("SPY", "b")]).to_dict()

    assert payload["attempts_total"] == 2
    assert payload["per_ticker"] == {"SPY": 2}
    assert isinstance(payload["exhausted"], bool)
