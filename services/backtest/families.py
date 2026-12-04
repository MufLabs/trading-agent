"""
Strategy families for the candidate grid.

WHY MORE THAN ONE FAMILY
========================
A single strategy and a gate is a pass/fail judgement on one hypothesis. "I
tested an SMA crossover and it failed" is an anecdote: it says nothing about
whether *anything* works, only that this one rule did not.

A grid changes the claim. "I tested 24 combinations across three families and
none survived" is a search result. It is a stronger statement, it is harder to
make by accident, and it is the honest way to say "no" -- which is the answer
this project is built to be able to give.

It also makes a specific danger visible: with many candidates, one will look
good by luck alone. Keeping the grid honest is the gate's job, not this
module's, but the grid is what creates the temptation.

THE THREE FAMILIES
==================
1. ``sma``    -- fast simple average above slow: trend following.
2. ``ema``    -- the same rule on exponential averages, which weight recent
                 bars more heavily and therefore react sooner.
3. ``zscore`` -- mean reversion: buy when price is unusually far BELOW its own
                 rolling mean, exit when it returns to the mean.

They are deliberately different in character. Three variants of one idea would
inflate the candidate count without widening the search, which would be a way
of looking thorough while staying narrow.

THE TIMING CONTRACT (identical for every family)
================================================
    position at bar t -> computed from bars <= t only
    execution         -> handled by run_backtest, at bar t+1

Every function here is backward-looking by construction: pandas `rolling`
windows end at the current row, and the z-score state machine reads only the
z-value of the current row. None of them receives or returns future data.

Warm-up periods return NaN, never 0.0. A zero would look like a deliberate
"be in cash" decision, and the backtest would then charge a trade for entering
a position the strategy had not actually decided on yet.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class CandidateSpec:
    """
    One point in the search grid.

    `name` is stable and human-readable because it is the key in the rejection
    ledger: if the same candidate is proposed in a later round, the ledger has
    to be able to recognise it. A name derived from a dict iteration order
    would silently change when the grid is edited.
    """

    name: str
    family: str  # "sma" | "ema" | "zscore"
    params: dict[str, float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.family not in ("sma", "ema", "zscore"):
            raise ValueError(f"unknown family {self.family!r}")

    def signal(self, close: pd.Series) -> pd.Series:
        """Target position series: 1.0 long, 0.0 cash, NaN during warm-up."""
        if self.family == "sma":
            return crossover_signal(
                close,
                kind="sma",
                fast=int(self.params["fast"]),
                slow=int(self.params["slow"]),
            )
        if self.family == "ema":
            return crossover_signal(
                close,
                kind="ema",
                fast=int(self.params["fast"]),
                slow=int(self.params["slow"]),
            )
        return zscore_signal(
            close,
            window=int(self.params["window"]),
            entry_z=float(self.params["entry_z"]),
        )

    def describe(self) -> str:
        """Human-readable parameter summary, for tables and the ledger."""
        if self.family in ("sma", "ema"):
            return f"{self.family.upper()}({int(self.params['fast'])},{int(self.params['slow'])})"
        return f"Z({int(self.params['window'])},{self.params['entry_z']:.1f})"

    def as_dict(self) -> dict[str, object]:
        return {"name": self.name, "family": self.family, "params": dict(self.params)}


def crossover_signal(
    close: pd.Series,
    *,
    kind: str,
    fast: int,
    slow: int,
) -> pd.Series:
    """
    Long when the fast average is above the slow one, cash otherwise.

    `min_periods` equals the window, so no value is produced until the window is
    genuinely full. An average computed from a partial window is a different
    (noisier) statistic, and using it would make early bars behave unlike later
    ones without saying so.
    """
    if fast < 1 or slow < 1:
        raise ValueError("windows must be positive")
    if fast >= slow:
        raise ValueError(f"fast ({fast}) must be < slow ({slow})")

    if kind == "sma":
        fast_ma = close.rolling(fast, min_periods=fast).mean()
        slow_ma = close.rolling(slow, min_periods=slow).mean()
    elif kind == "ema":
        # adjust=False gives the recursive EMA a trader means, not the
        # bias-corrected weighted average pandas defaults to.
        fast_ma = close.ewm(span=fast, adjust=False, min_periods=fast).mean()
        slow_ma = close.ewm(span=slow, adjust=False, min_periods=slow).mean()
    else:
        raise ValueError(f"unknown crossover kind {kind!r}")

    raw = (fast_ma > slow_ma).astype(float)
    raw[slow_ma.isna()] = np.nan
    return raw


def zscore_signal(close: pd.Series, *, window: int, entry_z: float) -> pd.Series:
    """
    Mean reversion on the z-score of price against its own rolling mean.

    Enter long when z < -entry_z (price is unusually far below its mean), exit
    when z >= 0 (price has returned to the mean). The exit at zero rather than
    at +entry_z is deliberate: waiting for the mirror-image extreme turns a mean
    reversion trade into a momentum bet halfway through.

    This is stateful, so it is a loop rather than a vectorised expression. The
    state depends only on z at the current bar, which depends only on bars up to
    and including the current one -- the timing contract still holds.

    `std(ddof=0)` is the population standard deviation. With `ddof=1` a window
    of identical prices yields NaN instead of 0, and the z-score becomes
    undefined exactly when the market is quiet.
    """
    if window < 2:
        raise ValueError("window must be >= 2")
    if entry_z <= 0:
        raise ValueError("entry_z must be positive")

    mean = close.rolling(window, min_periods=window).mean()
    std = close.rolling(window, min_periods=window).std(ddof=0)
    z = (close - mean) / std

    positions = np.full(len(close), np.nan)
    in_position = False
    for i in range(len(close)):
        zi = z.iloc[i]
        if pd.isna(zi):
            positions[i] = np.nan
            continue
        if not in_position and zi < -entry_z:
            in_position = True
        elif in_position and zi >= 0.0:
            in_position = False
        positions[i] = 1.0 if in_position else 0.0

    return pd.Series(positions, index=close.index)


def build_grid() -> list[CandidateSpec]:
    """
    The default search grid: three families, 17 candidates.

    4 SMA pairs + 4 EMA pairs + 9 z-score combinations. The count is small on
    purpose: every extra candidate raises the chance that one looks good by
    luck, and a grid is not more convincing for being larger.

    Window sizes are capped so the slow window never exceeds roughly a tenth of
    the training slice (903 bars). A 200-day average over a 903-bar slice is
    fitted to about four independent observations, which is not a test.
    """
    candidates: list[CandidateSpec] = []

    for fast, slow in ((10, 50), (20, 60), (20, 100), (50, 200)):
        candidates.append(
            CandidateSpec(
                name=f"sma_{fast}_{slow}",
                family="sma",
                params={"fast": float(fast), "slow": float(slow)},
            )
        )

    for fast, slow in ((9, 21), (12, 26), (20, 50), (26, 60)):
        candidates.append(
            CandidateSpec(
                name=f"ema_{fast}_{slow}",
                family="ema",
                params={"fast": float(fast), "slow": float(slow)},
            )
        )

    for window in (20, 30, 50):
        for entry_z in (1.0, 1.5, 2.0):
            candidates.append(
                CandidateSpec(
                    name=f"z_{window}_{entry_z:.1f}",
                    family="zscore",
                    params={"window": float(window), "entry_z": entry_z},
                )
            )

    return candidates
