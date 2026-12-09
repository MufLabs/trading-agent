"""
Neighbourhood stability -- does the candidate survive a small change to itself?

WHY THIS EXISTS
===============
A gate can be passed by luck. With 17 candidates per ticker and five thresholds,
the one that passes is, by construction, the one that happened to look best on
the validation slice. The gate says "this cleared five numbers". It does not say
"the mechanism behind those numbers is real".

That distinction is testable with no new data. If a rule works because of a
market behaviour that repeats, then moving its parameters a little should not
destroy it: the neighbours of the survivor should look broadly similar. If it
works because that exact pair of numbers fitted this particular slice, the
neighbours will be clearly worse and the survivor will sit alone at the top.

This is the check that would have caught BOTH survivors of our own grid before
the single holdout read was spent on them. That is the whole argument for it:
it is cheap, it uses numbers already computed, and it fails in the direction of
protecting the most expensive resource the project has.

WHAT IT IS NOT
==============
It is not a statistical test. There is no p-value here and none is implied: with
three or four neighbours there is no sampling distribution to appeal to. It is a
set of three explicit heuristics, each with a stated reason, and a candidate has
to fail only one of them to be refused. Heuristics that say what they are beat a
number that pretends to be more than it is.

THE THREE SIGNALS
=================
1. ``ISOLATED_PEAK`` -- the survivor is the family maximum and the runner-up is
   far below it. A real edge degrades smoothly as you move away from it; it does
   not fall off a cliff one parameter step over.

2. ``FAMILY_LOSES`` -- the survivor earns money while the median of its family
   loses it. Then the family is not a family with one good member; it is a
   losing idea with one lucky member. This is the strongest of the three,
   because it does not depend on how far apart the parameters are.

3. ``GAP_INVERSION`` -- the survivor's train-minus-validation gap is negative
   (validation better than train) while the family's median gap is positive.
   Validation beating train, alone, in the middle of neighbours that all
   degrade, is what luck looks like when you measure it.

A fourth condition is not a signal but a precondition: with fewer than two
neighbours there is nothing to compare against, and the candidate is refused
rather than waved through. "I could not check" must never read as "it is fine".
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping

# How much better than its runner-up a survivor may be before the peak counts as
# isolated, as a fraction. 0.25 means "the second best is allowed to be 25%
# lower"; past that, the family is not carrying the result, one point is.
MAX_SHORTFALL_VS_RUNNER_UP = 0.25

# How far the survivor's gap may sit below its family's median gap, in
# percentage points of return, before the inversion counts. 1pp is deliberately
# tight: the gate already allows a 2pp absolute gap, so a survivor sitting more
# than 1pp better than its whole family on that measure is an outlier, not a
# representative.
MAX_GAP_ADVANTAGE_PP = 0.01

# A family needs at least this many neighbours before its median means anything.
MIN_NEIGHBOURS = 2


@dataclass(frozen=True)
class StabilityVerdict:
    """The outcome of the neighbourhood check for one candidate."""

    name: str
    family: str
    stable: bool
    signals: tuple[str, ...]
    # Numbers behind the verdict, kept so a reader can disagree with the rule
    # without having to re-run the grid.
    survivor_return: float
    runner_up_return: float | None
    family_median_return: float | None
    survivor_gap: float
    family_median_gap: float | None
    neighbour_count: int

    def describe(self) -> str:
        """One line, suitable for a table row or a log line."""
        if not self.neighbour_count:
            return f"{self.name:<14} UNCHECKED (no neighbours)"
        shortfall = (
            "n/a"
            if not self.runner_up_return
            else f"{(self.survivor_return - self.runner_up_return) * 100:+.2f}pp"
        )
        median = (
            "n/a"
            if self.family_median_return is None
            else f"{self.family_median_return * 100:+.2f}%"
        )
        return (
            f"{self.name:<14} {'STABLE' if self.stable else 'REFUSED':<8} "
            f"lead over 2nd {shortfall:>9}  family median {median:>8}  "
            f"gap {self.survivor_gap * 100:+6.2f}pp  "
            f"{' '.join(self.signals) if self.signals else 'all three signals clear'}"
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "family": self.family,
            "stable": self.stable,
            "signals": list(self.signals),
            "survivor_return": self.survivor_return,
            "runner_up_return": self.runner_up_return,
            "family_median_return": self.family_median_return,
            "survivor_gap": self.survivor_gap,
            "family_median_gap": self.family_median_gap,
            "neighbour_count": self.neighbour_count,
        }


def _gap(row: Mapping[str, Any]) -> float:
    """Train minus validation return. Positive means the rule degraded out of sample."""
    return float(row["train_return"]) - float(row["validation_return"])


def assess_stability(
    survivor: Mapping[str, Any],
    family_rows: Iterable[Mapping[str, Any]],
) -> StabilityVerdict:
    """
    Judge one survivor against the other members of its own family.

    ``survivor`` and each of ``family_rows`` are the flat per-candidate records
    the grid runner already builds, and must carry at least ``name``,
    ``family``, ``train_return`` and ``validation_return``. The survivor is
    expected to be absent from ``family_rows``; it is filtered out defensively
    so a caller passing the whole family cannot make the check compare the
    candidate with itself and quietly pass it.
    """
    name = str(survivor["name"])
    family = str(survivor["family"])
    survivor_return = float(survivor["validation_return"])
    survivor_gap = _gap(survivor)

    neighbours = [
        row
        for row in family_rows
        if str(row["family"]) == family and str(row["name"]) != name
    ]

    if len(neighbours) < MIN_NEIGHBOURS:
        # Refuse rather than pass. A stability check that approves when it has
        # nothing to compare against is worse than no check at all: it would
        # lend its name to an untested candidate.
        return StabilityVerdict(
            name=name,
            family=family,
            stable=False,
            signals=("NO_NEIGHBOURS",),
            survivor_return=survivor_return,
            runner_up_return=None,
            family_median_return=None,
            survivor_gap=survivor_gap,
            family_median_gap=None,
            neighbour_count=len(neighbours),
        )

    neighbour_returns = sorted(
        (float(row["validation_return"]) for row in neighbours), reverse=True
    )
    runner_up = neighbour_returns[0]
    family_median_return = statistics.median(neighbour_returns)
    family_median_gap = statistics.median(_gap(row) for row in neighbours)

    signals: list[str] = []

    # 1. Is the peak isolated? Only meaningful if the survivor actually leads.
    if survivor_return >= runner_up:
        # Guard the denominator: a runner-up at or below zero makes the relative
        # shortfall meaningless (or infinite), and in that case the family is
        # already losing, which signal 2 catches on its own terms.
        if runner_up > 0:
            shortfall = (survivor_return - runner_up) / runner_up
            if shortfall > MAX_SHORTFALL_VS_RUNNER_UP:
                signals.append("ISOLATED_PEAK")
        else:
            signals.append("ISOLATED_PEAK")

    # 2. Does the family as a whole make money?
    if survivor_return > 0 and family_median_return <= 0:
        signals.append("FAMILY_LOSES")

    # 3. Does the survivor improve out of sample while its family degrades?
    if survivor_gap < 0 and family_median_gap > survivor_gap + MAX_GAP_ADVANTAGE_PP:
        signals.append("GAP_INVERSION")

    return StabilityVerdict(
        name=name,
        family=family,
        stable=not signals,
        signals=tuple(signals),
        survivor_return=survivor_return,
        runner_up_return=runner_up,
        family_median_return=family_median_return,
        survivor_gap=survivor_gap,
        family_median_gap=family_median_gap,
        neighbour_count=len(neighbours),
    )


def filter_stable(
    survivors: Iterable[Mapping[str, Any]],
    family_rows: Iterable[Mapping[str, Any]],
) -> tuple[list[StabilityVerdict], list[StabilityVerdict]]:
    """Split survivors into (stable, refused). Both lists keep input order."""
    rows = list(family_rows)
    stable: list[StabilityVerdict] = []
    refused: list[StabilityVerdict] = []
    for survivor in survivors:
        verdict = assess_stability(survivor, rows)
        (stable if verdict.stable else refused).append(verdict)
    return stable, refused
