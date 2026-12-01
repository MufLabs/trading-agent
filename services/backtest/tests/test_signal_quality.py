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
    MAX_TRAIN_VALIDATION_GAP,
    MAX_VALIDATION_DRAWDOWN,
    MIN_VALIDATION_TRADES,
    SliceMetrics,
    Verdict,
    evaluate_signal_quality,
    measured_edge_pct,
    per_trade_edge_pct,
)

# A baseline that passes every check cleanly.
GOOD_TRAIN = SliceMetrics(total_return=0.040, max_drawdown=0.010, trades=8, label="train")
GOOD_VALIDATION = SliceMetrics(total_return=0.025, max_drawdown=0.008, trades=5, label="validation")


def replace(metrics: SliceMetrics, **changes: object) -> SliceMetrics:
    data = {
        "total_return": metrics.total_return,
        "max_drawdown": metrics.max_drawdown,
        "trades": metrics.trades,
        "label": metrics.label,
    }
    data.update(changes)
    return SliceMetrics(**data)  # type: ignore[arg-type]


# --- baseline ---------------------------------------------------------------


def test_a_genuinely_good_strategy_passes() -> None:
    report = evaluate_signal_quality(GOOD_TRAIN, GOOD_VALIDATION)
    assert report.verdict is Verdict.PASSED
    assert report.failures == ()


def test_all_five_checks_are_reported_even_when_passing() -> None:
    report = evaluate_signal_quality(GOOD_TRAIN, GOOD_VALIDATION)
    assert len(report.checks) == 5
    assert {c.name for c in report.checks} == {
        "train_return_positive",
        "validation_return_positive",
        "train_validation_gap",
        "validation_drawdown",
        "validation_trade_count",
    }


def test_every_check_carries_a_stated_reason() -> None:
    """A rule with no rationale is a rule somebody deletes when it is inconvenient."""
    report = evaluate_signal_quality(GOOD_TRAIN, GOOD_VALIDATION)
    for check in report.checks:
        assert check.why.strip(), f"{check.name} has no justification"
        assert len(check.why) > 20


# --- each check fails alone -------------------------------------------------


def test_fails_when_train_does_not_make_money() -> None:
    report = evaluate_signal_quality(replace(GOOD_TRAIN, total_return=-0.01), GOOD_VALIDATION)
    assert report.verdict is Verdict.FAILED
    assert [c.name for c in report.failures] == ["train_return_positive"]


def test_fails_when_validation_does_not_make_money() -> None:
    report = evaluate_signal_quality(GOOD_TRAIN, replace(GOOD_VALIDATION, total_return=-0.005))
    assert report.verdict is Verdict.FAILED
    names = [c.name for c in report.failures]
    assert "validation_return_positive" in names


def test_fails_on_overfitting_gap() -> None:
    """Train +8%, validation +2.5% -> gap 5.5pp, well past the 2pp limit."""
    report = evaluate_signal_quality(replace(GOOD_TRAIN, total_return=0.08), GOOD_VALIDATION)
    assert report.verdict is Verdict.FAILED
    assert "train_validation_gap" in [c.name for c in report.failures]


def test_fails_on_excessive_drawdown() -> None:
    report = evaluate_signal_quality(GOOD_TRAIN, replace(GOOD_VALIDATION, max_drawdown=0.05))
    assert report.verdict is Verdict.FAILED
    assert [c.name for c in report.failures] == ["validation_drawdown"]


def test_fails_when_validation_has_too_few_trades() -> None:
    report = evaluate_signal_quality(GOOD_TRAIN, replace(GOOD_VALIDATION, trades=1))
    assert report.verdict is Verdict.FAILED
    assert [c.name for c in report.failures] == ["validation_trade_count"]


# --- boundaries -------------------------------------------------------------


def test_zero_train_return_is_not_positive_enough() -> None:
    """The requirement is strictly greater than zero; breakeven is not an edge."""
    report = evaluate_signal_quality(replace(GOOD_TRAIN, total_return=0.0), GOOD_VALIDATION)
    assert "train_return_positive" in [c.name for c in report.failures]


def test_gap_exactly_at_the_limit_passes() -> None:
    """The stated requirement is <=, so the boundary itself must pass."""
    train = replace(GOOD_TRAIN, total_return=GOOD_VALIDATION.total_return + MAX_TRAIN_VALIDATION_GAP)
    report = evaluate_signal_quality(train, GOOD_VALIDATION)
    assert "train_validation_gap" not in [c.name for c in report.failures]


def test_gap_just_past_the_limit_fails() -> None:
    train = replace(
        GOOD_TRAIN, total_return=GOOD_VALIDATION.total_return + MAX_TRAIN_VALIDATION_GAP + 1e-9
    )
    report = evaluate_signal_quality(train, GOOD_VALIDATION)
    assert "train_validation_gap" in [c.name for c in report.failures]


def test_drawdown_exactly_at_the_limit_passes() -> None:
    report = evaluate_signal_quality(
        GOOD_TRAIN, replace(GOOD_VALIDATION, max_drawdown=MAX_VALIDATION_DRAWDOWN)
    )
    assert "validation_drawdown" not in [c.name for c in report.failures]


def test_exactly_the_minimum_trade_count_passes() -> None:
    report = evaluate_signal_quality(
        GOOD_TRAIN, replace(GOOD_VALIDATION, trades=MIN_VALIDATION_TRADES)
    )
    assert report.verdict is Verdict.PASSED


def test_negative_gap_is_fine() -> None:
    """Validation doing BETTER than train is suspicious for other reasons, but not this gate's job."""
    report = evaluate_signal_quality(replace(GOOD_TRAIN, total_return=0.01), GOOD_VALIDATION)
    assert "train_validation_gap" not in [c.name for c in report.failures]


# --- multiple failures reported together ------------------------------------


def test_all_failures_are_reported_at_once() -> None:
    """
    No short-circuit. A caller should see every problem in one run, not discover
    a second one after fixing the first.
    """
    report = evaluate_signal_quality(
        replace(GOOD_TRAIN, total_return=-0.02),
        replace(GOOD_VALIDATION, total_return=-0.01, max_drawdown=0.30, trades=0),
    )
    assert report.verdict is Verdict.FAILED
    names = {c.name for c in report.failures}
    assert names == {
        "train_return_positive",
        "validation_return_positive",
        "validation_drawdown",
        "validation_trade_count",
    }


# --- the edge handoff ------------------------------------------------------


def test_no_edge_may_be_declared_by_a_failed_strategy() -> None:
    """The critical property: R5 must never receive an edge from an unproven strategy."""
    report = evaluate_signal_quality(GOOD_TRAIN, replace(GOOD_VALIDATION, total_return=-0.01))
    assert measured_edge_pct(report) is None
    assert per_trade_edge_pct(report) is None


def test_per_trade_edge_divides_by_trade_count() -> None:
    """
    25% over 5 trades is 5% per trade, not 25%. Reporting the total where a
    per-trade figure is expected would overstate the edge fivefold.
    """
    report = evaluate_signal_quality(GOOD_TRAIN, GOOD_VALIDATION)
    assert measured_edge_pct(report) == pytest.approx(0.025)
    assert per_trade_edge_pct(report) == pytest.approx(0.005)


def test_per_trade_edge_refuses_zero_trades() -> None:
    report = evaluate_signal_quality(GOOD_TRAIN, replace(GOOD_VALIDATION, trades=0))
    assert per_trade_edge_pct(report) is None


# --- validation of inputs --------------------------------------------------


def test_negative_drawdown_is_rejected() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        SliceMetrics(total_return=0.01, max_drawdown=-0.01, trades=3)


def test_negative_trade_count_is_rejected() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        SliceMetrics(total_return=0.01, max_drawdown=0.01, trades=-1)


# --- reporting -------------------------------------------------------------


def test_summary_is_human_readable() -> None:
    report = evaluate_signal_quality(replace(GOOD_TRAIN, total_return=0.08), GOOD_VALIDATION)
    text = report.summary()
    assert "FAILED" in text
    assert "[FAIL] train_validation_gap" in text
    assert "[PASS]" in text


def test_as_dict_is_json_serialisable() -> None:
    import json

    report = evaluate_signal_quality(GOOD_TRAIN, GOOD_VALIDATION)
    payload = json.dumps(report.as_dict())
    assert '"verdict": "PASSED"' in payload
