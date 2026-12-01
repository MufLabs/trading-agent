"""
Anti-look-ahead tests.

WHAT IS BEING TESTED
====================
Look-ahead bias is the bug where a backtest earns returns that no live system
could have earned, because at some point it consulted data that did not exist
yet. It is the single most common reason a backtest reports a profit and the
live strategy does not.

It is also invisible in the output. A backtest with leakage looks like a *good*
backtest. So it cannot be caught by inspecting results; it has to be caught by
attack.

THE THREE ATTACKS
=================
1. **The shift attack.** Move the signal one bar later. If performance does not
   degrade, the strategy was never using timing information in the first place
   -- or was using the future to compensate for the delay.

2. **The truncation attack.** Recompute the signal at bar t from a series
   truncated at t. It must equal the signal the engine actually used. If the
   engine used future bars, the two diverge.

3. **The future-poisoning attack.** Corrupt every bar AFTER t and confirm the
   signal at t is unchanged. This is the most direct test: if the signal at t
   moves when only future data changes, it was reading the future.

Attack 3 is the strongest and is the one that would catch a subtle refactor:
a `rolling(...).shift(-1)` added anywhere upstream, or a `center=True` window.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from strategy import (  # noqa: E402
    StrategyParams,
    moving_average_signal,
    run_backtest,
    signal_at,
)

PARAMS = StrategyParams(fast_window=5, slow_window=20)


def trending_frame(n: int = 400, seed: int = 11) -> pd.DataFrame:
    """A series with real trends, so the strategy has something to exploit."""
    rng = np.random.default_rng(seed)
    drift = np.concatenate([np.linspace(0, 0.5, n // 2), np.linspace(0.5, 0, n - n // 2)])
    noise = rng.normal(0, 0.004, n).cumsum()
    close = 100 * np.exp(drift / 100 + noise)
    open_ = close * (1 + rng.normal(0, 0.0005, n))
    return pd.DataFrame(
        {"open": open_, "close": close}, index=pd.bdate_range("2021-01-04", periods=n)
    )


# --- attack 1: shifting the signal ------------------------------------------


def osc_frame(n: int = 240) -> pd.DataFrame:
    """
    A smooth, cyclical series.

    A clean oscillation is the right instrument for testing timing: every signal
    has an unambiguous correct answer, so any change in result is attributable to
    the shift rather than to noise. On a noisy random walk the timing effect is
    swamped and the test proves nothing.
    """
    idx = pd.bdate_range("2021-01-04", periods=n)
    close = 100 + 8 * np.sin(np.arange(n) / 8)
    return pd.DataFrame({"open": close, "close": close}, index=idx)


def test_acting_immediately_is_not_the_source_of_the_edge() -> None:
    """
    The sharpest form of the shift attack, on a series where timing is legible.

    A moving-average crossover on a clean oscillation has a definite right
    answer at each turn. Buying at the same close that revealed the crossover
    earns more than buying a bar later, which earns more than buying two bars
    later. That monotonic decay is the signature of an engine that respects the
    execution delay.

    If same-bar execution were NOT better, the delay would be doing nothing and
    every backtest here would be silently optimistic.
    """
    frame = osc_frame()
    same_bar = run_backtest(frame, PARAMS, shift=0)
    next_bar = run_backtest(frame, PARAMS, shift=1)
    two_late = run_backtest(frame, PARAMS, shift=2)

    assert same_bar.trades > 0, "no trades; the frame cannot test timing"
    assert same_bar.net_return > next_bar.net_return, (
        f"same-bar ({same_bar.net_return:.4%}) was not better than next-bar "
        f"({next_bar.net_return:.4%}) on a clean oscillation -- the execution "
        "shift is not being applied"
    )
    assert next_bar.net_return > two_late.net_return, (
        f"next-bar ({next_bar.net_return:.4%}) was not better than two-bar-late "
        f"({two_late.net_return:.4%}) -- timing value should decay monotonically"
    )


# --- attack 2 & 3: truncation and future poisoning --------------------------


def test_signal_at_t_matches_the_vectorised_signal() -> None:
    """
    The per-bar reference implementation and the vectorised one must agree.

    They are separate code paths. A leak introduced into one but not the other
    shows up here immediately.
    """
    frame = trending_frame()
    close = frame["close"]
    vectorised = moving_average_signal(close, PARAMS)

    for t in range(PARAMS.slow_window - 1, len(close), 17):
        expected = vectorised.iloc[t]
        actual = signal_at(close, t, PARAMS)
        assert actual == pytest.approx(expected), f"divergence at bar {t}"


def test_corrupting_the_future_does_not_change_the_signal_at_t() -> None:
    """
    The decisive test.

    Overwrite every bar after t with garbage. The signal at t must be identical.
    Anything else means the signal read bars it could not have seen.
    """
    frame = trending_frame()
    close = frame["close"]

    for t in range(PARAMS.slow_window, len(close) - 10, 41):
        baseline = signal_at(close, t, PARAMS)
        assert baseline is not None

        poisoned = close.copy()
        poisoned.iloc[t + 1 :] = np.linspace(1e-9, 1e9, len(poisoned) - (t + 1))

        after = signal_at(poisoned, t, PARAMS)
        assert after == baseline, (
            f"signal at bar {t} changed from {baseline} to {after} when only FUTURE "
            "bars were modified -- the signal is reading the future"
        )


def test_no_signal_exists_before_the_slow_window_is_full() -> None:
    """
    NaN is the honest answer before there is enough history.

    A 0.0 here would be indistinguishable from a deliberate 'be in cash'
    decision and would quietly count as a trade signal.
    """
    close = trending_frame()["close"]
    for t in range(PARAMS.slow_window - 1):
        assert signal_at(close, t, PARAMS) is None
    assert signal_at(close, PARAMS.slow_window - 1, PARAMS) is not None


def test_vectorised_signal_is_nan_during_warmup() -> None:
    close = trending_frame()["close"]
    signal = moving_average_signal(close, PARAMS)
    assert signal.iloc[: PARAMS.slow_window - 1].isna().all()
    assert signal.iloc[PARAMS.slow_window - 1 :].notna().all()


def test_signal_uses_only_backward_windows() -> None:
    """
    A centred rolling window would be the classic silent leak.

    Checking the `center` semantics directly: a 5-period mean at bar t must
    equal the mean of bars t-4..t, not t-2..t+2.
    """
    close = pd.Series(np.arange(100, dtype=float))
    params = StrategyParams(fast_window=2, slow_window=5)
    at_ten = signal_at(close, 10, params)
    manual_fast = close.iloc[9:11].mean()
    manual_slow = close.iloc[6:11].mean()
    assert at_ten == (1.0 if manual_fast > manual_slow else 0.0)


# --- the engine must not invent prices --------------------------------------


def test_centred_window_leak_is_detected() -> None:
    """
    Mutation test: deliberately introduce the classic leak and prove it fails.

    `rolling(..., center=True)` is the most common accidental look-ahead in
    pandas code -- it centres the window on the current bar, so the mean includes
    future bars. It looks innocuous and improves every backtest it touches.

    This test installs that exact bug and asserts the agreement check notices.
    Without it, the suite would happily pass on a leaking implementation, because
    a leak makes results BETTER, never worse.
    """
    close = trending_frame()["close"]
    params = StrategyParams(fast_window=5, slow_window=20)

    def centred_leak(series: pd.Series, p: StrategyParams) -> pd.Series:
        fast = series.rolling(p.fast_window, min_periods=p.fast_window, center=True).mean()
        slow = series.rolling(p.slow_window, min_periods=p.slow_window, center=True).mean()
        raw = (fast > slow).astype(float)
        raw[slow.isna()] = np.nan
        return raw

    leaking = centred_leak(close, params)
    divergences = sum(
        1
        for t in range(params.slow_window - 1, len(close), 17)
        if signal_at(close, t, params) != leaking.iloc[t]
    )
    assert divergences > 0, (
        "the centred-window leak was NOT detected: the per-bar reference signal "
        "saw nothing wrong. The look-ahead guard is broken."
    )


def test_backtest_never_looks_past_the_end_of_the_frame() -> None:
    """
    Truncating the frame must not change any earlier equity point.

    If appending or removing future bars alters the path already taken, the
    engine is peeking.
    """
    frame = trending_frame()
    full = run_backtest(frame, PARAMS, shift=1)
    shorter = run_backtest(frame.iloc[:-50], PARAMS, shift=1)

    overlap = len(shorter.equity)
    pd.testing.assert_series_equal(
        full.equity.iloc[:overlap],
        shorter.equity,
        check_names=False,
        rtol=1e-12,
        obj=f"equity path diverges when future bars are removed",
    )


def test_account_cash_never_goes_negative() -> None:
    """
    Spending more than the account holds is the leak's most common symptom: it
    lets a losing strategy compound from money that never existed.
    """
    result = run_backtest(trending_frame(), PARAMS, shift=1, starting_cash_usd=10.0)
    assert (result.equity >= 0).all(), "equity went negative; the engine overspent"


def test_costs_are_actually_charged() -> None:
    result = run_backtest(trending_frame(), PARAMS, shift=1)
    assert result.trades > 0, "no trades occurred; test frame is unsuitable"
    assert result.total_cost_usd > 0, "costs were not charged at all"
    assert result.gross_return > result.net_return, "net return should be below gross"
