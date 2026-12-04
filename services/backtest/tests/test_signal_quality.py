"""
Tests for the signal-quality gate.

Each check is tested in isolation -- one condition violated, all others
satisfied -- so a failure identifies exactly which rule fired. A test suite
that only exercised the all-pass and all-fail cases would not notice if two
checks were accidentally wired to the same condition.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from signal_quality import (  # noqa: E402
    MAX_RELATIVE_DRAWDOWN,
    MAX_TRAIN_VALIDATION_GAP,
    MIN_VALIDATION_TRADES,
    SliceMetrics,
    Verdict,
    evaluate_signal_quality,
    measured_edge_pct,
    per_trade_edge_pct,
    relative_drawdown,
)

# A baseline that passes every check cleanly.
GOOD_TRAIN = SliceMetrics(total_return=0.040, max_drawdown=0.010, trades=8, label="train")
GOOD_VALIDATION = SliceMetrics(total_return=0.025, max_drawdown=0.008, trades=5, label="validation")

# The risk check is relative: 0.8% strategy drawdown against a 5% market
# drawdown is 0.16x, comfortably inside the 0.50x limit.
BUY_HOLD_DD = 0.05


def replace(metrics: SliceMetrics, **changes: object) -> SliceMetrics:
    data = {
        "total_return": metrics.total_return,
        "max_drawdown": metrics.max_drawdown,
        "trades": metrics.trades,
        "label": metrics.label,
    }
    data.update(changes)
    return SliceMetrics(**data)  # type: ignore[arg-type]


def gate(
    train: SliceMetrics,
    validation: SliceMetrics,
    buy_hold_drawdown: float | None = BUY_HOLD_DD,
):
    """Call the gate with the reference drawdown the risk check now requires."""
    return evaluate_signal_quality(
        train, validation, buy_hold_drawdown=buy_hold_drawdown
    )


# --- baseline ---------------------------------------------------------------


def test_a_genuinely_good_strategy_passes() -> None:
    report = gate(GOOD_TRAIN, GOOD_VALIDATION)
    assert report.verdict is Verdict.PASSED
    assert report.failures == ()


def test_all_five_checks_are_reported_even_when_passing() -> None:
    report = gate(GOOD_TRAIN, GOOD_VALIDATION)
    assert len(report.checks) == 5
    assert {c.name for c in report.checks} == {
        "train_return_positive",
        "validation_return_positive",
        "train_validation_gap",
        "validation_drawdown_relative",
        "validation_trade_count",
    }


def test_every_check_carries_a_stated_reason() -> None:
    """A rule with no rationale is a rule somebody deletes when it is inconvenient."""
    report = gate(GOOD_TRAIN, GOOD_VALIDATION)
    for check in report.checks:
        assert check.why.strip(), f"{check.name} has no justification"
        assert len(check.why) > 20


# --- each check fails alone -------------------------------------------------


def test_fails_when_train_does_not_make_money() -> None:
    report = gate(replace(GOOD_TRAIN, total_return=-0.01), GOOD_VALIDATION)
    assert report.verdict is Verdict.FAILED
    assert [c.name for c in report.failures] == ["train_return_positive"]


def test_fails_when_validation_does_not_make_money() -> None:
    report = gate(GOOD_TRAIN, replace(GOOD_VALIDATION, total_return=-0.005))
    assert report.verdict is Verdict.FAILED
    names = [c.name for c in report.failures]
    assert "validation_return_positive" in names


def test_fails_on_overfitting_gap() -> None:
    """Train +8%, validation +2.5% -> gap 5.5pp, well past the 2pp limit."""
    report = gate(replace(GOOD_TRAIN, total_return=0.08), GOOD_VALIDATION)
    assert report.verdict is Verdict.FAILED
    assert "train_validation_gap" in [c.name for c in report.failures]


def test_fails_on_excessive_drawdown() -> None:
    report = gate(GOOD_TRAIN, replace(GOOD_VALIDATION, max_drawdown=0.05))
    assert report.verdict is Verdict.FAILED
    assert [c.name for c in report.failures] == ["validation_drawdown_relative"]


def test_fails_when_validation_has_too_few_trades() -> None:
    report = gate(GOOD_TRAIN, replace(GOOD_VALIDATION, trades=1))
    assert report.verdict is Verdict.FAILED
    assert [c.name for c in report.failures] == ["validation_trade_count"]


# --- boundaries -------------------------------------------------------------


def test_zero_train_return_is_not_positive_enough() -> None:
    """The requirement is strictly greater than zero; breakeven is not an edge."""
    report = gate(replace(GOOD_TRAIN, total_return=0.0), GOOD_VALIDATION)
    assert "train_return_positive" in [c.name for c in report.failures]


def test_gap_exactly_at_the_limit_passes() -> None:
    """The stated requirement is <=, so the boundary itself must pass."""
    train = replace(GOOD_TRAIN, total_return=GOOD_VALIDATION.total_return + MAX_TRAIN_VALIDATION_GAP)
    report = gate(train, GOOD_VALIDATION)
    assert "train_validation_gap" not in [c.name for c in report.failures]


def test_gap_just_past_the_limit_fails() -> None:
    train = replace(
        GOOD_TRAIN, total_return=GOOD_VALIDATION.total_return + MAX_TRAIN_VALIDATION_GAP + 1e-9
    )
    report = gate(train, GOOD_VALIDATION)
    assert "train_validation_gap" in [c.name for c in report.failures]


def test_drawdown_exactly_at_the_limit_passes() -> None:
    """The requirement is <=, so the boundary ratio itself must pass."""
    report = gate(
        GOOD_TRAIN,
        replace(GOOD_VALIDATION, max_drawdown=MAX_RELATIVE_DRAWDOWN * BUY_HOLD_DD),
    )
    assert "validation_drawdown_relative" not in [c.name for c in report.failures]


def test_drawdown_just_past_the_limit_fails() -> None:
    report = gate(
        GOOD_TRAIN,
        replace(
            GOOD_VALIDATION,
            max_drawdown=MAX_RELATIVE_DRAWDOWN * BUY_HOLD_DD + 1e-9,
        ),
    )
    assert "validation_drawdown_relative" in [c.name for c in report.failures]


def test_exactly_the_minimum_trade_count_passes() -> None:
    report = gate(
        GOOD_TRAIN, replace(GOOD_VALIDATION, trades=MIN_VALIDATION_TRADES)
    )
    assert report.verdict is Verdict.PASSED


def test_negative_gap_is_fine() -> None:
    """Validation doing BETTER than train is suspicious for other reasons, but not this gate's job."""
    report = gate(replace(GOOD_TRAIN, total_return=0.01), GOOD_VALIDATION)
    assert "train_validation_gap" not in [c.name for c in report.failures]


# --- multiple failures reported together ------------------------------------


def test_all_failures_are_reported_at_once() -> None:
    """
    No short-circuit. A caller should see every problem in one run, not discover
    a second one after fixing the first.
    """
    report = gate(
        replace(GOOD_TRAIN, total_return=-0.02),
        replace(GOOD_VALIDATION, total_return=-0.01, max_drawdown=0.30, trades=0),
    )
    assert report.verdict is Verdict.FAILED
    names = {c.name for c in report.failures}
    assert names == {
        "train_return_positive",
        "validation_return_positive",
        "validation_drawdown_relative",
        "validation_trade_count",
    }


# --- the edge handoff ------------------------------------------------------


def test_no_edge_may_be_declared_by_a_failed_strategy() -> None:
    """The critical property: R5 must never receive an edge from an unproven strategy."""
    report = gate(GOOD_TRAIN, replace(GOOD_VALIDATION, total_return=-0.01))
    assert measured_edge_pct(report) is None
    assert per_trade_edge_pct(report) is None


def test_per_trade_edge_divides_by_trade_count() -> None:
    """
    25% over 5 trades is 5% per trade, not 25%. Reporting the total where a
    per-trade figure is expected would overstate the edge fivefold.
    """
    report = gate(GOOD_TRAIN, GOOD_VALIDATION)
    assert measured_edge_pct(report) == pytest.approx(0.025)
    assert per_trade_edge_pct(report) == pytest.approx(0.005)


def test_per_trade_edge_refuses_zero_trades() -> None:
    report = gate(GOOD_TRAIN, replace(GOOD_VALIDATION, trades=0))
    assert per_trade_edge_pct(report) is None


# --- validation of inputs --------------------------------------------------


def test_negative_drawdown_is_rejected() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        SliceMetrics(total_return=0.01, max_drawdown=-0.01, trades=3)


def test_negative_trade_count_is_rejected() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        SliceMetrics(total_return=0.01, max_drawdown=0.01, trades=-1)


# --- the relative drawdown check -------------------------------------------
#
# Risk is judged against buy-and-hold, not against an absolute percentage. An
# absolute 1.5% ceiling was calibrated on 5-minute crypto bars and, applied to
# daily equity bars, demanded a long-only strategy be ~12x safer than holding
# the market. It blocked everything for a reason unrelated to the strategy.


def test_relative_drawdown_is_a_ratio() -> None:
    assert relative_drawdown(0.02, 0.10) == pytest.approx(0.20)
    assert relative_drawdown(0.05, 0.10) == pytest.approx(0.50)


def test_relative_drawdown_handles_a_missing_reference() -> None:
    assert relative_drawdown(0.02, None) is None


def test_relative_drawdown_with_a_flat_market() -> None:
    """Market never fell and neither did the strategy: no risk was added."""
    assert relative_drawdown(0.0, 0.0) == 0.0


def test_relative_drawdown_flat_market_but_strategy_fell() -> None:
    """
    Market never fell, strategy did: it added risk with no decline to justify
    it. Infinity fails any finite limit, which is the intended verdict.
    """
    assert relative_drawdown(0.03, 0.0) == float("inf")


def test_missing_reference_fails_the_gate_closed() -> None:
    """
    "I could not measure the risk" must never read as "the risk was fine".
    This is the whole reason the parameter is not optional-with-a-default.
    """
    report = gate(GOOD_TRAIN, GOOD_VALIDATION, buy_hold_drawdown=None)
    assert report.verdict is Verdict.FAILED
    assert "validation_drawdown_relative" in [c.name for c in report.failures]


def test_relative_drawdown_is_reported_for_recomputation() -> None:
    """A reader must be able to recheck the verdict from the artefact."""
    report = gate(GOOD_TRAIN, GOOD_VALIDATION)
    assert report.buy_hold_drawdown == pytest.approx(BUY_HOLD_DD)
    assert report.relative_drawdown == pytest.approx(GOOD_VALIDATION.max_drawdown / BUY_HOLD_DD)


def test_strategy_as_risky_as_the_market_fails() -> None:
    """Taking the market's full drawdown for a lower return is not a strategy."""
    report = gate(
        GOOD_TRAIN,
        replace(GOOD_VALIDATION, max_drawdown=BUY_HOLD_DD),
    )
    assert "validation_drawdown_relative" in [c.name for c in report.failures]


# --- reporting -------------------------------------------------------------


def test_summary_is_human_readable() -> None:
    report = gate(replace(GOOD_TRAIN, total_return=0.08), GOOD_VALIDATION)
    text = report.summary()
    assert "FAILED" in text
    assert "[FAIL] train_validation_gap" in text
    assert "[PASS]" in text


def test_as_dict_is_json_serialisable() -> None:
    import json

    report = gate(GOOD_TRAIN, GOOD_VALIDATION)
    payload = json.dumps(report.as_dict())
    assert '"verdict": "PASSED"' in payload
