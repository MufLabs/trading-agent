"""
Tests for the neighbourhood-stability check.

Each signal is exercised alone, with the other two deliberately clear, so a
failure names the rule that fired instead of "stability said no". That matters
more here than elsewhere: the whole point of the check is that it refuses
candidates, so an over-broad rule would silently block everything and look like
a working filter.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from stability import (  # noqa: E402
    MAX_SHORTFALL_VS_RUNNER_UP,
    assess_stability,
    filter_stable,
)


def row(name: str, family: str, train: float, validation: float) -> dict:
    return {
        "name": name,
        "family": family,
        "train_return": train,
        "validation_return": validation,
    }


def family(prefix: str, returns: list[float], gaps: list[float]) -> list[dict]:
    """Build a family where each member has an explicit gap."""
    return [
        row(f"{prefix}_{i}", prefix, r + g, r)
        for i, (r, g) in enumerate(zip(returns, gaps))
    ]


def test_a_family_that_degrades_smoothly_is_stable() -> None:
    # Survivor slightly ahead, all neighbours profitable, every gap positive and
    # similar. Nothing here looks like an accident.
    others = family("sma", [0.18, 0.16, 0.15], [0.04, 0.05, 0.04])
    verdict = assess_stability(row("sma_best", "sma", 0.24, 0.20), others)

    assert verdict.stable is True
    assert verdict.signals == ()
    assert verdict.neighbour_count == 3


def test_isolated_peak_is_refused() -> None:
    # Survivor 70% above its runner-up, well past the 25% allowance.
    others = family("sma", [0.10, 0.09, 0.08], [0.02, 0.02, 0.02])
    verdict = assess_stability(row("sma_spike", "sma", 0.19, 0.17), others)

    assert verdict.stable is False
    assert "ISOLATED_PEAK" in verdict.signals


def test_a_survivor_at_the_allowance_is_not_a_peak() -> None:
    # Exactly at the threshold is not past it. Boundaries are tested because an
    # off-by-one here silently changes what the whole grid accepts.
    runner_up = 0.10
    survivor = runner_up * (1 + MAX_SHORTFALL_VS_RUNNER_UP)
    others = family("sma", [runner_up, 0.09, 0.08], [0.02, 0.02, 0.02])
    verdict = assess_stability(row("sma_edge", "sma", survivor + 0.02, survivor), others)

    assert "ISOLATED_PEAK" not in verdict.signals


def test_family_that_loses_money_is_refused() -> None:
    # The survivor earns; the family as a whole does not. One lucky member of a
    # losing idea is the clearest form of this failure.
    others = family("zscore", [-0.03, -0.04, -0.05], [0.01, 0.01, 0.01])
    verdict = assess_stability(row("z_winner", "zscore", 0.08, 0.05), others)

    assert verdict.stable is False
    assert "FAMILY_LOSES" in verdict.signals


def test_gap_inversion_is_refused() -> None:
    # The survivor improves out of sample while every neighbour degrades. The
    # family must still be profitable and the survivor must be close enough to
    # its runner-up that the peak test stays clear -- otherwise two rules fire
    # and the test cannot tell which one caught it.
    others = family("ema", [0.12, 0.13, 0.14], [0.05, 0.06, 0.05])
    verdict = assess_stability(row("ema_lucky", "ema", 0.145, 0.155), others)

    assert verdict.stable is False
    assert "GAP_INVERSION" in verdict.signals
    assert "FAMILY_LOSES" not in verdict.signals
    assert "ISOLATED_PEAK" not in verdict.signals


def test_no_neighbours_is_refused_not_passed() -> None:
    # A stability check that approves when it has nothing to compare against is
    # worse than no check: it lends its name to an untested candidate.
    verdict = assess_stability(row("solo", "sma", 0.2, 0.2), [])

    assert verdict.stable is False
    assert verdict.signals == ("NO_NEIGHBOURS",)
    assert verdict.neighbour_count == 0


def test_survivor_present_in_its_own_family_is_not_compared_with_itself() -> None:
    # A caller passing the whole family is the likely mistake. If the survivor
    # were left in, it would be its own runner-up and the peak would never look
    # isolated -- the check would pass everything.
    others = family("sma", [0.10, 0.09], [0.02, 0.02])
    survivor = row("sma_spike", "sma", 0.16, 0.14)
    verdict = assess_stability(survivor, others + [survivor])

    assert verdict.neighbour_count == 2
    assert "ISOLATED_PEAK" in verdict.signals


def test_only_the_same_family_is_compared() -> None:
    # A strong EMA member must not rescue a weak SMA survivor.
    mixed = family("ema", [0.30, 0.32], [0.02, 0.02]) + family("sma", [-0.02], [0.01])
    verdict = assess_stability(row("sma_x", "sma", 0.05, 0.03), mixed)

    assert verdict.neighbour_count == 1
    assert verdict.stable is False
    assert verdict.signals == ("NO_NEIGHBOURS",)


def test_filter_stable_splits_and_preserves_order() -> None:
    others = family("sma", [0.18, 0.16, 0.15], [0.04, 0.05, 0.04])
    good = row("sma_good", "sma", 0.24, 0.20)
    spike = row("sma_spike", "sma", 0.90, 0.85)

    stable, refused = filter_stable([good, spike], others + [good, spike])

    assert [v.name for v in stable] == ["sma_good"]
    assert [v.name for v in refused] == ["sma_spike"]


def test_describe_is_readable_and_never_raises() -> None:
    others = family("sma", [0.18, 0.16], [0.04, 0.05])
    text = assess_stability(row("sma_good", "sma", 0.24, 0.20), others).describe()
    assert "STABLE" in text
    assert assess_stability(row("solo", "sma", 0.1, 0.1), []).describe()
