"""
Tests for the luck test.

The properties worth pinning down are not "does it return a number" but:
  - the same seed gives the same answer, because a p-value that moves on every
    run is not evidence;
  - the baseline is matched on trades and exposure, so it is not quietly
    trading more or sitting in the market longer;
  - a tiny sample is flagged as underpowered rather than reported as a finding.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from luck_test import (  # noqa: E402
    MIN_ENTRIES_FOR_POWER,
    LuckResult,
    random_entry_baseline,
)
from strategy import StrategyParams, run_backtest  # noqa: E402


def make_frame(n: int = 200, seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    close = 100.0 * np.exp(np.cumsum(rng.normal(0, 0.01, n)))
    return pd.DataFrame(
        {
            "date": pd.date_range("2024-01-01", periods=n, freq="B"),
            "open": close,
            "close": close,
        }
    )


def observed_result(frame: pd.DataFrame, fast: int = 5, slow: int = 20):
    return run_backtest(frame, StrategyParams(fast_window=fast, slow_window=slow))


def test_same_seed_gives_the_same_answer() -> None:
    frame = make_frame()
    observed = observed_result(frame)

    first = random_entry_baseline(frame, observed, runs=40, seed=1)
    second = random_entry_baseline(frame, observed, runs=40, seed=1)

    assert first.p_value == second.p_value
    assert first.median_random_return == second.median_random_return


def test_a_different_seed_moves_the_draw_but_not_the_shape() -> None:
    frame = make_frame()
    observed = observed_result(frame)

    a = random_entry_baseline(frame, observed, runs=40, seed=1)
    b = random_entry_baseline(frame, observed, runs=40, seed=2)

    # Not asserting inequality: two seeds can legitimately coincide. What must
    # hold is that both stay inside the range a p-value is allowed to take.
    for result in (a, b):
        assert 0.0 < result.p_value <= 1.0


def test_p_value_is_bounded_and_never_zero() -> None:
    # Add-one correction: a finite number of runs cannot support p = 0.
    frame = make_frame(seed=11)
    observed = observed_result(frame)

    result = random_entry_baseline(frame, observed, runs=40)

    assert 0.0 < result.p_value <= 1.0
    assert 0.0 <= result.percentile <= 1.0


def test_baseline_is_matched_on_trades_and_exposure() -> None:
    frame = make_frame()
    observed = observed_result(frame)

    result = random_entry_baseline(frame, observed, runs=40)

    assert result.entries == max(1, observed.trades // 2)
    assert result.exposure_pct == pytest.approx(observed.exposure_pct)


def test_a_few_trades_is_reported_as_underpowered() -> None:
    # Five validation trades is the real number from our own runs. The test must
    # say it cannot tell, not pretend the p-value settled anything.
    tiny = LuckResult(
        observed_return=0.05,
        runs=400,
        entries=2,
        exposure_pct=0.3,
        median_random_return=0.02,
        best_random_return=0.09,
        worst_random_return=-0.03,
        p_value=0.4,
        percentile=0.6,
    )

    assert tiny.underpowered is True
    assert "UNDERPOWERED" in tiny.describe()


def test_enough_trades_is_not_underpowered() -> None:
    enough = LuckResult(
        observed_return=0.05,
        runs=400,
        entries=MIN_ENTRIES_FOR_POWER,
        exposure_pct=0.3,
        median_random_return=0.02,
        best_random_return=0.09,
        worst_random_return=-0.03,
        p_value=0.01,
        percentile=0.99,
    )

    assert enough.underpowered is False
    assert enough.significant is True
    assert "beats chance" in enough.describe()


def test_too_few_runs_is_rejected() -> None:
    frame = make_frame()
    observed = observed_result(frame)

    with pytest.raises(ValueError, match="runs must be >= 20"):
        random_entry_baseline(frame, observed, runs=5)


def test_a_frame_too_short_to_test_is_rejected() -> None:
    frame = make_frame(n=8)
    observed = run_backtest(frame, StrategyParams(fast_window=2, slow_window=3))

    with pytest.raises(ValueError, match="too short"):
        random_entry_baseline(frame, observed, runs=20)


def test_serialises_to_plain_json_types() -> None:
    frame = make_frame()
    observed = observed_result(frame)
    payload = random_entry_baseline(frame, observed, runs=25).to_dict()

    assert isinstance(payload["p_value"], float)
    assert isinstance(payload["underpowered"], bool)
    assert set(payload) >= {"observed_return", "p_value", "entries", "runs"}
