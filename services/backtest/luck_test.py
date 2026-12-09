"""
The luck test: could a coin have done this?

WHY THIS EXISTS
===============
The gate answers "did this clear five thresholds". It cannot answer the question
a reader actually has, which is "is this different from chance". Those are not
the same question, and the difference is not academic: with 17 candidates per
ticker, some candidate clears a threshold by luck almost by construction.

The only way to answer the second question is to build the chance case and
compare. This module does exactly that, and nothing cleverer:

    take the candidate's OWN number of trades and OWN market exposure,
    place those trades at random times,
    run them through the SAME engine with the SAME costs,
    repeat a few hundred times,
    and see where the candidate lands in that distribution.

Everything about that comparison is deliberately held fixed except the timing.
A random-entry baseline that also traded more often, or paid less in costs, or
sat in the market longer, would confound the very thing it is meant to isolate.

WHAT THIS TEST CAN AND CANNOT SAY
=================================
It is a fair test and a weak one, and both halves of that matter.

Fair: the null hypothesis is not "zero return", it is "the same amount of
market exposure, placed without skill". Beating zero is easy in a rising market
and means nothing; beating random exposure is the honest bar.

Weak: with five trades there are very few distinguishable outcomes, so the test
has almost no power to detect a real edge even if one existed. A p-value of 0.4
here does not prove there is no edge -- it says this sample cannot tell. Reporting
the number alongside the trade count is what keeps that honest; reporting the
p-value alone would invite over-reading it.

A ``p_value`` near 0.5 means "indistinguishable from chance". Only a small value
is evidence FOR the strategy, and given the sample sizes here the honest default
is that we will not see one.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from strategy import BacktestResult, run_backtest

# Runs of the null distribution. 400 gives a p-value resolution of 1/401; more
# would be false precision on a five-trade sample and slower than it is worth.
DEFAULT_RUNS = 400

# Below this many entries the test is reported as underpowered regardless of the
# number it produces. Five round trips cannot distinguish skill from timing.
MIN_ENTRIES_FOR_POWER = 20


@dataclass(frozen=True)
class LuckResult:
    """Where the candidate sits inside its own random-timing distribution."""

    observed_return: float
    runs: int
    entries: int
    exposure_pct: float
    median_random_return: float
    best_random_return: float
    worst_random_return: float
    p_value: float
    percentile: float

    @property
    def underpowered(self) -> bool:
        return self.entries < MIN_ENTRIES_FOR_POWER

    @property
    def significant(self) -> bool:
        """Beats random timing at the conventional 5% level."""
        return self.p_value <= 0.05

    def describe(self) -> str:
        verdict = "beats chance" if self.significant else "indistinguishable from chance"
        if self.underpowered:
            verdict += f" (UNDERPOWERED: {self.entries} entries)"
        return (
            f"observed {self.observed_return * 100:+.2f}%  "
            f"random median {self.median_random_return * 100:+.2f}%  "
            f"p={self.p_value:.3f}  -> {verdict}"
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "observed_return": self.observed_return,
            "runs": self.runs,
            "entries": self.entries,
            "exposure_pct": self.exposure_pct,
            "median_random_return": self.median_random_return,
            "best_random_return": self.best_random_return,
            "worst_random_return": self.worst_random_return,
            "p_value": self.p_value,
            "percentile": self.percentile,
            "underpowered": self.underpowered,
            "significant": self.significant,
        }


def _random_positions(
    n_days: int,
    entries: int,
    block: int,
    rng: random.Random,
    warmup: int,
) -> pd.Series:
    """
    A 1.0/0.0/NaN target-position series with `entries` long blocks of `block`
    bars, placed uniformly at random.

    NaN is used for the warm-up region, not 0.0, for the same reason the strategy
    families use it: the engine treats 0.0 as a decision to be in cash, and a
    decision it never made must not be attributed to it.
    """
    series = np.zeros(n_days, dtype=float)
    if warmup > 0:
        series[:warmup] = np.nan

    usable = n_days - warmup - block
    if usable <= 0:
        # Degenerate frame: one block covering everything after the warm-up.
        series[warmup:] = 1.0
        return pd.Series(series)

    for _ in range(entries):
        start = warmup + rng.randint(0, usable)
        series[start : start + block] = 1.0
    return pd.Series(series)


def random_entry_baseline(
    frame: pd.DataFrame,
    observed: BacktestResult,
    *,
    runs: int = DEFAULT_RUNS,
    starting_cash_usd: float = 10.0,
    seed: int = 20261204,
    warmup: int = 0,
) -> LuckResult:
    """
    Compare ``observed`` against ``runs`` random-timing portfolios matched on
    trade count and exposure.

    The seed is fixed so the result is reproducible: a p-value that changes on
    every run is not evidence, it is noise wearing a number. Pass a different
    seed to check that the conclusion is not an artefact of one draw.
    """
    if runs < 20:
        raise ValueError("runs must be >= 20; fewer cannot support a p-value")

    n_days = len(frame)
    if n_days < 10:
        raise ValueError("frame is too short to test")

    # Each round trip is an entry and an exit, so side-count / 2 is entries.
    entries = max(1, observed.trades // 2)
    exposure_bars = max(entries, round(observed.exposure_pct * n_days))
    block = max(1, exposure_bars // entries)

    rng = random.Random(seed)
    random_returns: list[float] = []
    for _ in range(runs):
        positions = _random_positions(n_days, entries, block, rng, warmup)
        result = run_backtest(
            frame, starting_cash_usd=starting_cash_usd, signal=positions
        )
        random_returns.append(result.net_return)

    # Add-one correction: a p-value of exactly 0 from a finite sample would claim
    # more than 400 runs can support.
    at_or_above = sum(1 for r in random_returns if r >= observed.net_return)
    p_value = (1 + at_or_above) / (1 + runs)
    below = sum(1 for r in random_returns if r < observed.net_return)
    percentile = below / runs

    ordered = sorted(random_returns)
    return LuckResult(
        observed_return=observed.net_return,
        runs=runs,
        entries=entries,
        exposure_pct=observed.exposure_pct,
        median_random_return=ordered[len(ordered) // 2],
        best_random_return=ordered[-1],
        worst_random_return=ordered[0],
        p_value=p_value,
        percentile=percentile,
    )
