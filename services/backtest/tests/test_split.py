"""
Tests for the temporal split and the locked holdout.

The behaviour under test is not arithmetic -- it is a promise: that the test
slice cannot be used twice. A test that only checked slice sizes would pass
for an implementation whose holdout is freely reusable, which is the failure
mode this module exists to prevent.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from split import (  # noqa: E402
    MIN_TEST_BARS,
    MIN_TRAIN_BARS,
    MIN_VALIDATION_BARS,
    Holdout,
    HoldoutAlreadyUsedError,
    InsufficientDataError,
    compute_windows,
    split,
)


def make_frame(n: int = 1000) -> pd.DataFrame:
    idx = pd.bdate_range("2020-01-01", periods=n)
    rng = np.random.default_rng(7)
    close = 100 * np.cumprod(1 + rng.normal(0, 0.01, n))
    return pd.DataFrame({"close": close, "volume": rng.integers(1_000, 9_000, n)}, index=idx)


# --- chronology -------------------------------------------------------------


def test_slices_are_contiguous_and_ordered() -> None:
    frame = make_frame()
    s, holdout = split(frame)

    assert s.windows.train.stop == s.windows.validation.start
    assert s.windows.validation.stop == s.windows.test.start
    assert s.windows.test.stop == len(frame)
    assert list(s.train.index) == list(frame.index[s.windows.train])
    assert list(s.validation.index) == list(frame.index[s.windows.validation])


def test_default_split_is_roughly_60_20_20() -> None:
    frame = make_frame(1000)
    s, _ = split(frame)
    assert len(s.train) == 600
    assert len(s.validation) == 200
    assert (s.windows.train.stop - s.windows.train.start) == 600


def test_no_timestamp_appears_in_two_slices() -> None:
    frame = make_frame()
    s, holdout = split(frame)
    train_idx = set(s.train.index)
    val_idx = set(s.validation.index)
    test_idx = set(holdout.reveal(reason="index overlap check").index)

    assert not (train_idx & val_idx)
    assert not (train_idx & test_idx)
    assert not (val_idx & test_idx)
    assert len(train_idx | val_idx | test_idx) == len(frame)


def test_every_train_timestamp_precedes_every_validation_timestamp() -> None:
    s, _ = split(make_frame())
    assert s.train.index.max() < s.validation.index.min()


def test_unsorted_frame_is_rejected_not_silently_sorted() -> None:
    frame = make_frame().iloc[::-1]
    with pytest.raises(InsufficientDataError, match="sorted ascending"):
        compute_windows(frame)


def test_non_datetime_index_is_rejected() -> None:
    frame = make_frame().reset_index(drop=True)
    with pytest.raises(InsufficientDataError, match="DatetimeIndex"):
        compute_windows(frame)


# --- the holdout lock -------------------------------------------------------


def test_holdout_can_be_revealed_once() -> None:
    _, holdout = split(make_frame())
    rows = holdout.reveal(reason="the single planned evaluation")
    assert len(rows) == 200
    assert holdout.access_count == 1


def test_holdout_refuses_a_second_reveal() -> None:
    _, holdout = split(make_frame())
    holdout.reveal(reason="first")
    with pytest.raises(HoldoutAlreadyUsedError, match="already been used"):
        holdout.reveal(reason="second look")


def test_second_reveal_raises_even_with_a_different_reason() -> None:
    """The lock is not bypassable by justifying it differently."""
    _, holdout = split(make_frame())
    holdout.reveal(reason="initial")
    with pytest.raises(HoldoutAlreadyUsedError):
        holdout.reveal(reason="a completely legitimate reason")


def test_failed_reveal_does_not_consume_the_single_use() -> None:
    """
    An empty reason is a programming error, not a peek.

    If the guard consumed the access on a bad call, a caller who mistyped would
    silently burn their only look and be left unable to evaluate at all.
    """
    _, holdout = split(make_frame())
    with pytest.raises(ValueError):
        holdout.reveal(reason="   ")
    assert holdout.access_count == 0
    holdout.reveal(reason="real evaluation")
    assert holdout.access_count == 1


def test_revealed_frame_is_a_copy() -> None:
    _, holdout = split(make_frame())
    rows = holdout.reveal(reason="mutation check")
    rows.loc[rows.index[0], "close"] = -999.0
    assert holdout.audit()["access_count"] == 1  # still locked


def test_metadata_is_inspectable_without_spending_the_holdout() -> None:
    """Looking at the date ranges must not cost the single access."""
    _, holdout = split(make_frame())
    assert "test" in holdout.describe()
    assert "__str__" not in holdout.describe()
    assert holdout.was_used is False


def test_audit_records_the_reason() -> None:
    _, holdout = split(make_frame())
    holdout.reveal(reason="final strategy evaluation")
    audit = holdout.audit()
    assert audit["access_count"] == 1
    assert audit["reasons"] == ["final strategy evaluation"]
    assert audit["locked"] is True


def test_split_frames_are_copies_not_views() -> None:
    frame = make_frame()
    s, _ = split(frame)
    original = frame["close"].iloc[0]
    s.train.loc[s.train.index[0], "close"] = -1.0
    assert frame["close"].iloc[0] == original


# --- insufficient data ------------------------------------------------------


def test_too_little_data_is_refused() -> None:
    """
    150 bars cannot produce 120 train + 40 validation + 40 test (min 200).
    Note 200 itself is exactly at the floor and IS accepted -- see below.
    """
    with pytest.raises(InsufficientDataError):
        compute_windows(make_frame(150))


def test_exactly_at_the_floor_is_accepted() -> None:
    """The floor is a minimum, not a strict inequality. 200 -> 120/40/40."""
    windows = compute_windows(make_frame(200))
    assert windows.train.stop - windows.train.start == MIN_TRAIN_BARS
    assert windows.validation.stop - windows.validation.start == MIN_VALIDATION_BARS
    assert windows.test.stop - windows.test.start == MIN_TEST_BARS


def test_custom_fractions_are_honoured() -> None:
    s, _ = split(make_frame(1000), train_frac=0.5, validation_frac=0.25)
    assert len(s.train) == 500
    assert len(s.validation) == 250


def test_fractions_that_leave_no_test_slice_are_refused() -> None:
    with pytest.raises(InsufficientDataError, match="room for a test"):
        compute_windows(make_frame(), train_frac=0.8, validation_frac=0.2)


def test_slice_floors_are_enforced_individually() -> None:
    """
    A lopsided split must fail on the slice that is actually too small.

    Without per-slice floors, a 98/1/1 split would produce twelve validation
    candles and then happily compute a Sharpe ratio from them.

    260 bars at 90/3/7 gives 234 train / 7 validation / 19 test. Train clears
    its floor, so the failure must be reported against validation -- not just
    as a generic "not enough data".
    """
    frame = make_frame(260)
    with pytest.raises(InsufficientDataError, match="validation slice"):
        compute_windows(frame, train_frac=0.90, validation_frac=0.03)


def test_floors_are_positive_and_sane() -> None:
    assert MIN_TRAIN_BARS >= MIN_VALIDATION_BARS
    assert MIN_TEST_BARS > 1
