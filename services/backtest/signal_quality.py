"""
Signal-quality gate: four checks a strategy must pass before it may be called
"validated".

PURPOSE
=======
A backtest always produces a number. That number is almost never the answer to
"does this strategy work?" -- it is the answer to "what did this particular
strategy do on this particular slice of history?", which is a different and much
easier question.

This gate converts an uninformative number into a verdict. All five conditions
must hold on the *validation* slice. If any fails, the strategy is declared
UNPROVEN, and UNPROVEN is a complete answer: it is not a prompt to keep tuning.

THE CHECKS AND WHY EACH ONE EXISTS
==================================
1. ``train_return > 0``
   If the strategy cannot make money on the data it was built on, it has no
   signal at all. Everything downstream is noise. This is the cheapest possible
   way to reject a broken rule.

2. ``validation_return > 0``
   The only check that speaks to generalisation. A strategy that works in
   training but loses in validation has memorised, not learned.

3. ``train_return - validation_return <= 2pp``
   The overfitting gap. A large drop between train and validation is the
   signature of curve-fitting. 2 percentage points is generous for a
   low-frequency ETF strategy and would already flag most overfit rules.

4. ``validation_max_drawdown / buy_and_hold_drawdown <= 50%``
   Return without drawdown is half a result. A strategy that earns 3% while
   dropping 20% on the way is not tradeable at this account size.

   This check is RELATIVE, and that is deliberate. An absolute limit (the
   original 1.5%) was calibrated on five-minute crypto bars spanning about two
   days. Applied to daily equity bars spanning fourteen months it becomes
   unreachable: over our validation window, simply holding the ETF drew down
   between 16% and 23%, so a 1.5% ceiling demanded a long-only strategy be
   10.6x to 15.2x safer than the market it was trading. Nothing can satisfy
   that while remaining long-only, so the check failed 5 of 5 instruments --
   which told us nothing about the strategies.

   The relative form asks the economically meaningful question instead: did the
   strategy take less risk than simply holding the asset? 50% is still a
   demanding bar. Measured on our own data it rejects all five instruments
   (their ratios are 0.52x to 0.88x), so this is a correction of units, not a
   loosening to manufacture a pass. A change that had produced approvals would
   have been the wrong change.

5. ``validation_trades >= 2``
   A backtest with one trade is an anecdote. Two is a low bar, deliberately:
   the goal is to reject the degenerate case, not to demand statistical power
   these slices cannot supply. Reporting more confidence than one trade can
   support would be the actual dishonesty.

WHAT THIS GATE DOES NOT CLAIM
=============================
Passing does not mean "this strategy works". It means "this strategy has not
been ruled out". The honest claim a passing result supports is narrow, and the
report says exactly that.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

# Thresholds. These are policy, not tunables: each one is justified above, and
# changing one should require saying why in the commit message.
MIN_TRAIN_RETURN = 0.0  # strictly greater
MIN_VALIDATION_RETURN = 0.0  # strictly greater
MAX_TRAIN_VALIDATION_GAP = 0.02  # 2 percentage points

# Risk is judged RELATIVE to buy-and-hold, not against an absolute percentage.
# See check 4 in the module docstring: an absolute limit calibrated on 5-minute
# bars is unreachable on daily bars, and produced a gate that failed everything
# for a reason that had nothing to do with the strategy.
MAX_RELATIVE_DRAWDOWN = 0.50  # strategy drawdown must be <= half the market's

MIN_VALIDATION_TRADES = 2


class Verdict(str, Enum):
    PASSED = "PASSED"
    FAILED = "FAILED"


@dataclass(frozen=True)
class SliceMetrics:
    """What one slice of the backtest produced."""

    total_return: float
    max_drawdown: float  # positive fraction, e.g. 0.012 == 1.2%
    trades: int
    label: str = ""

    def __post_init__(self) -> None:
        if self.max_drawdown < 0:
            raise ValueError(f"max_drawdown must be non-negative, got {self.max_drawdown}")
        if self.trades < 0:
            raise ValueError(f"trades must be non-negative, got {self.trades}")


@dataclass(frozen=True)
class CheckResult:
    name: str
    passed: bool
    observed: str
    requirement: str
    why: str


@dataclass(frozen=True)
class GateReport:
    verdict: Verdict
    checks: tuple[CheckResult, ...]
    train: SliceMetrics
    validation: SliceMetrics
    # The reference the drawdown check is measured against, and the resulting
    # ratio. Carried on the report so a reader can recompute the verdict from
    # the artefact instead of trusting a printed label.
    buy_hold_drawdown: float | None = None
    relative_drawdown: float | None = None

    @property
    def passed(self) -> bool:
        return self.verdict is Verdict.PASSED

    @property
    def failures(self) -> tuple[CheckResult, ...]:
        return tuple(c for c in self.checks if not c.passed)

    def summary(self) -> str:
        lines = [f"signal-quality gate: {self.verdict.value}"]
        for check in self.checks:
            mark = "PASS" if check.passed else "FAIL"
            lines.append(f"  [{mark}] {check.name}: observed {check.observed}, needs {check.requirement}")
        return "\n".join(lines)

    def as_dict(self) -> dict[str, object]:
        return {
            "verdict": self.verdict.value,
            "checks": [
                {
                    "name": c.name,
                    "passed": c.passed,
                    "observed": c.observed,
                    "requirement": c.requirement,
                    "why": c.why,
                }
                for c in self.checks
            ],
            "failures": [c.name for c in self.failures],
            "train": {
                "total_return": self.train.total_return,
                "max_drawdown": self.train.max_drawdown,
                "trades": self.train.trades,
            },
            "validation": {
                "total_return": self.validation.total_return,
                "max_drawdown": self.validation.max_drawdown,
                "trades": self.validation.trades,
            },
            "buy_hold_drawdown": self.buy_hold_drawdown,
            "relative_drawdown": self.relative_drawdown,
        }


def _pct(x: float) -> str:
    return f"{x * 100:+.3f}%"


def relative_drawdown(strategy_dd: float, buy_hold_dd: float | None) -> float | None:
    """
    Strategy drawdown divided by buy-and-hold drawdown, or ``None`` if it cannot
    be computed.

    EDGE CASES, AND WHY THEY ARE HANDLED THIS WAY
    ---------------------------------------------
    * ``buy_hold_dd is None`` -> ``None``. The caller did not supply a
      reference, so the comparison is impossible. The gate treats this as a
      FAILURE, not a pass: "I could not measure the risk" must never read as
      "the risk was acceptable".
    * ``buy_hold_dd <= 0`` and the strategy never drew down -> ``0.0``. Both
      took no risk; the ratio is 0 by convention, which passes.
    * ``buy_hold_dd <= 0`` but the strategy DID draw down -> ``inf``. The market
      never fell and the strategy did, so it added risk without a reference
      decline to justify it. Infinity fails any finite limit, which is correct.
    """
    if buy_hold_dd is None:
        return None
    if buy_hold_dd <= 0:
        return 0.0 if strategy_dd <= 0 else float("inf")
    return strategy_dd / buy_hold_dd


def evaluate_signal_quality(
    train: SliceMetrics,
    validation: SliceMetrics,
    *,
    buy_hold_drawdown: float | None = None,
) -> GateReport:
    """
    Apply all five checks. All are evaluated; none short-circuits.

    Reporting every failure at once matters: a caller who fixes only the first
    reported problem, re-runs, and hits the second has wasted a run and, worse,
    has been handed an invitation to "just adjust a parameter" twice.

    `buy_hold_drawdown` is the maximum drawdown of simply holding the same asset
    over the same validation window. It is required to judge risk, and omitting
    it fails the gate closed rather than silently skipping the check.
    """
    gap = train.total_return - validation.total_return
    ratio = relative_drawdown(validation.max_drawdown, buy_hold_drawdown)

    if ratio is None:
        dd_passed = False
        dd_observed = "buy-and-hold drawdown not supplied"
        dd_requirement = f"<= {MAX_RELATIVE_DRAWDOWN * 100:.0f}% of buy-and-hold drawdown"
        dd_why = (
            "Risk cannot be judged without a reference. Omitting the buy-and-hold "
            "drawdown fails the gate closed rather than assuming the risk was fine."
        )
    else:
        dd_passed = ratio <= MAX_RELATIVE_DRAWDOWN
        dd_observed = (
            f"{validation.max_drawdown * 100:.3f}% vs market {buy_hold_drawdown * 100:.3f}% "
            f"= {ratio:.3f}x"
        )
        dd_requirement = f"<= {MAX_RELATIVE_DRAWDOWN:.2f}x the market's drawdown"
        dd_why = (
            "A strategy that falls almost as far as simply holding the asset has "
            "not been paid for the risk it took."
        )

    checks = (
        CheckResult(
            name="train_return_positive",
            passed=train.total_return > MIN_TRAIN_RETURN,
            observed=_pct(train.total_return),
            requirement=f"> {_pct(MIN_TRAIN_RETURN)}",
            why="A rule that cannot profit on its own training data has no signal to generalise.",
        ),
        CheckResult(
            name="validation_return_positive",
            passed=validation.total_return > MIN_VALIDATION_RETURN,
            observed=_pct(validation.total_return),
            requirement=f"> {_pct(MIN_VALIDATION_RETURN)}",
            why="Profiting only on seen data is memorisation, not a strategy.",
        ),
        CheckResult(
            name="train_validation_gap",
            passed=gap <= MAX_TRAIN_VALIDATION_GAP,
            observed=f"{gap * 100:.3f}pp",
            requirement=f"<= {MAX_TRAIN_VALIDATION_GAP * 100:.1f}pp",
            why="A large drop out of sample is the signature of curve-fitting.",
        ),
        CheckResult(
            name="validation_drawdown_relative",
            passed=dd_passed,
            observed=dd_observed,
            requirement=dd_requirement,
            why=dd_why,
        ),
        CheckResult(
            name="validation_trade_count",
            passed=validation.trades >= MIN_VALIDATION_TRADES,
            observed=str(validation.trades),
            requirement=f">= {MIN_VALIDATION_TRADES}",
            why="One trade is an anecdote. This bar is deliberately low -- it rejects the "
            "degenerate case, it does not claim statistical power.",
        ),
    )

    verdict = Verdict.PASSED if all(c.passed for c in checks) else Verdict.FAILED
    return GateReport(
        verdict=verdict,
        checks=checks,
        train=train,
        validation=validation,
        buy_hold_drawdown=buy_hold_drawdown,
        relative_drawdown=ratio,
    )


def measured_edge_pct(report: GateReport) -> float | None:
    """
    The TOTAL validation-slice return, or ``None`` if the gate failed.

    This is the total, not a per-trade figure, and it is deliberately not the
    number R5 consumes -- see ``per_trade_edge_pct`` for that. Kept separate so
    the two cannot be confused at a call site: writing a total where a per-trade
    edge is expected would overstate the edge by the trade count.

    Returning ``None`` on failure is the important property: only a strategy that
    already passed every check may declare any edge at all.
    """
    if not report.passed:
        return None
    return report.validation.total_return


def per_trade_edge_pct(report: GateReport) -> float | None:
    """
    Average return per round trip, as a fraction, from the validation slice.

    This is the figure R5 compares against ``requiredEdgePct``. Using the total
    slice return instead would overstate the edge by the number of trades, which
    is exactly the sort of quiet inflation that makes a live system lose money.

    Returns ``None`` if the gate failed or the trade count is unusable.
    """
    if not report.passed or report.validation.trades < 1:
        return None
    return report.validation.total_return / report.validation.trades
