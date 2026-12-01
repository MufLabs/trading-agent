"""
Temporal train / validation / test split with a LOCKED holdout.

WHY THIS FILE EXISTS
====================
The single most common way a backtest lies is not a coding error. It is
tuning the strategy until it looks good, then reporting that same number as
if it were an out-of-sample result. The test set stops being a test the
moment anything about the strategy is decided by looking at it.

A comment saying "don't peek" does not prevent this. Two mechanisms do:

1. **Chronology.** The split is a contiguous slice of time, never shuffled.
   Shuffling a time series lets the model learn from the future, which is
   the same bug as look-ahead, just harder to see.

2. **A one-shot accessor.** The test window is not a normal dataframe you
   can accidentally pass around. It is guarded behind `Holdout`, which
   records every access and refuses the second one. If the backtest needs
   the holdout twice, the design is wrong and it fails loudly instead of
   quietly producing a nicer number.

The refusal is deliberate and blunt. It is far better for this module to
throw than for it to hand back a holdout that has already been seen.

SIZES
=====
60 / 20 / 20 by default. The validation slice is where a human is allowed to
change their mind; the test slice is where nobody is. 20% of daily bars over
five years is roughly 250 trading days, which is enough to say something and
short enough to be honest about the uncertainty.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

import pandas as pd

SplitName = Literal["train", "validation", "test"]

# The floor below which a slice cannot support any claim at all. These are not
# tuning knobs; they exist so a caller cannot ask for a 95/2.5/2.5 split and
# then report a metric computed from six candles.
MIN_TRAIN_BARS = 120
MIN_VALIDATION_BARS = 40
MIN_TEST_BARS = 40


class HoldoutAlreadyUsedError(RuntimeError):
    """Raised when the locked holdout is requested a second time."""


class InsufficientDataError(ValueError):
    """Raised when the requested split cannot produce usable slices."""


@dataclass(frozen=True)
class SplitWindows:
    """The row boundaries of each slice, as absolute positions."""

    train: slice
    validation: slice
    test: slice
    start: pd.Timestamp
    train_end: pd.Timestamp
    validation_end: pd.Timestamp
    end: pd.Timestamp

    def describe(self) -> str:
        return (
            f"train {self.start.date()}..{self.train_end.date()} "
            f"(n={self.train.stop - self.train.start}) | "
            f"validation {self.train_end.date()}..{self.validation_end.date()} "
            f"(n={self.validation.stop - self.validation.start}) | "
            f"test {self.validation_end.date()}..{self.end.date()} "
            f"(n={self.test.stop - self.test.start})"
        )


def compute_windows(
    frame: pd.DataFrame,
    *,
    train_frac: float = 0.60,
    validation_frac: float = 0.20,
) -> SplitWindows:
    """
    Compute contiguous, chronological boundaries.

    The frame must be sorted ascending by timestamp and have a DatetimeIndex.
    Sorting is checked, not performed: silently sorting a frame that arrived
    out of order would hide a data bug upstream.
    """
    if not isinstance(frame.index, pd.DatetimeIndex):
        raise InsufficientDataError("frame index must be a DatetimeIndex")
    if not frame.index.is_monotonic_increasing:
        raise InsufficientDataError(
            "frame must be sorted ascending by time; do not sort here -- fix the loader"
        )
    if not (0 < train_frac < 1) or not (0 < validation_frac < 1):
        raise InsufficientDataError("fractions must be in (0, 1)")
    if train_frac + validation_frac >= 1:
        raise InsufficientDataError("train + validation must leave room for a test slice")

    n = len(frame)
    train_stop = int(n * train_frac)
    validation_stop = int(n * (train_frac + validation_frac))

    train_n = train_stop
    validation_n = validation_stop - train_stop
    test_n = n - validation_stop

    if train_n < MIN_TRAIN_BARS:
        raise InsufficientDataError(f"train slice has {train_n} bars, need >= {MIN_TRAIN_BARS}")
    if validation_n < MIN_VALIDATION_BARS:
        raise InsufficientDataError(
            f"validation slice has {validation_n} bars, need >= {MIN_VALIDATION_BARS}"
        )
    if test_n < MIN_TEST_BARS:
        raise InsufficientDataError(f"test slice has {test_n} bars, need >= {MIN_TEST_BARS}")

    return SplitWindows(
        train=slice(0, train_stop),
        validation=slice(train_stop, validation_stop),
        test=slice(validation_stop, n),
        start=frame.index[0],
        train_end=frame.index[train_stop - 1],
        validation_end=frame.index[validation_stop - 1],
        end=frame.index[-1],
    )


@dataclass
class Holdout:
    """
    A one-shot guard around the test slice.

    The frame itself is stored privately and is only revealable once. Access is
    counted, so a second attempt raises rather than warning. This is the whole
    point: a warning would be ignored mid-experiment, and a silently-reusable
    holdout is indistinguishable from a training set with extra steps.
    """

    _frame: pd.DataFrame
    _windows: SplitWindows
    _access_count: int = field(default=0, init=False)
    _access_log: list[str] = field(default_factory=list, init=False)

    @property
    def access_count(self) -> int:
        return self._access_count

    @property
    def was_used(self) -> bool:
        return self._access_count > 0

    def describe(self) -> str:
        """Metadata is freely inspectable; the rows are not."""
        return self._windows.describe()

    def reveal(self, *, reason: str) -> pd.DataFrame:
        """
        Return the holdout rows exactly once.

        `reason` is required and recorded. It is a small piece of friction that
        forces the caller to say, in words, what they are doing -- which is
        enough to catch the common case of "I'll just check something quickly".
        """
        if self._access_count > 0:
            raise HoldoutAlreadyUsedError(
                "The locked holdout has already been used "
                f"(first access reason: {self._access_log[0]!r}). "
                "A second look makes this slice no longer out-of-sample. "
                "If you genuinely need to re-evaluate, collect new data -- do not reuse these rows."
            )
        if not reason.strip():
            raise ValueError("reveal() requires a non-empty reason")

        self._access_count += 1
        self._access_log.append(reason)
        return self._frame.iloc[self._windows.test].copy()

    def audit(self) -> dict[str, object]:
        """Machine-readable record for the results file."""
        return {
            "access_count": self._access_count,
            "reasons": list(self._access_log),
            "windows": self.describe(),
            "locked": True,
        }


@dataclass(frozen=True)
class Split:
    """The three usable slices. `test` is *not* here -- it lives in Holdout."""

    train: pd.DataFrame
    validation: pd.DataFrame
    windows: SplitWindows


def split(frame: pd.DataFrame, **kwargs: float) -> tuple[Split, Holdout]:
    """
    Split a price frame into train/validation plus a locked holdout.

    Both returned slices are copies, so downstream feature engineering cannot
    mutate the caller's frame or leak across slices.
    """
    windows = compute_windows(frame, **kwargs)  # type: ignore[arg-type]
    return (
        Split(
            train=frame.iloc[windows.train].copy(),
            validation=frame.iloc[windows.validation].copy(),
            windows=windows,
        ),
        Holdout(_frame=frame, _windows=windows),
    )
