"""
The search budget: how many ideas were tried before one was reported.

WHY A BUDGET AT ALL
===================
A search that never stops cannot produce evidence. Try enough parameter sets and
one of them clears any fixed threshold; that is arithmetic, not discovery. The
result of an unbounded search is therefore not "I found something", it is "I kept
looking until something appeared", and those two sentences are not the same
claim.

Declaring the budget before the search fixes the interpretation in advance. "I
evaluated 85 combinations and 2 survived" is a result you can argue with. "I
evaluated some combinations and here is the good one" is not, because the reader
cannot tell whether 5 or 5,000 were tried.

This module does not stop a run. Stopping would be theatre: the honest problem
is not that extra attempts are forbidden, it is that extra attempts make a pass
LESS meaningful, and the fix is to say so out loud rather than to pretend the
attempt never happened. A budget that is exceeded therefore downgrades what the
run is allowed to claim; it does not edit the verdict the gate produced.

WHERE THE COUNT COMES FROM
==========================
The append-only rejection ledger, but counted as DISTINCT (ticker, candidate)
pairs rather than as rows.

That distinction is not pedantry. The multiple-comparisons problem is created by
the number of different hypotheses tested, not by the number of times a script
was run: evaluating `ema_12_26` on SPY a second time after fixing a bug does not
raise the chance that it looked good by luck, because it is the same hypothesis.
Counting rows would make the budget a function of how often we re-ran things,
which is exactly the wrong incentive -- it would punish re-checking work.

So the count is the size of the union of every distinct (ticker, candidate) pair
the project has ever evaluated. Candidates that PASSED are not in the ledger, so
a run that produced survivors under-counts by that many. That is a known and
stated limitation: it can only ever make the budget look less exhausted than it
is, never more, and the number of passes is printed alongside.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping

# Total candidate evaluations the project may spend before a pass stops counting
# as evidence. 120 is 17 candidates x 5 tickers (85) with room for roughly one
# more full round. It is deliberately small: the point of a budget is to be
# reachable, so that "we spent it" is a state we can actually arrive at.
MAX_ATTEMPTS_TOTAL = 120

# Per instrument. The public desk spec that prompted this used 40 per sleeve;
# the same number here is 17 candidates x 2 rounds, which is enough to re-test
# after a genuine bug fix and not enough to fish.
MAX_ATTEMPTS_PER_TICKER = 40


@dataclass(frozen=True)
class BudgetStatus:
    """Cumulative distinct-hypothesis counts against the declared limits."""

    attempts_prior: int
    attempts_new: int
    attempts_total: int
    per_ticker: Mapping[str, int]

    @property
    def total_exhausted(self) -> bool:
        return self.attempts_total > MAX_ATTEMPTS_TOTAL

    def exhausted_tickers(self) -> list[str]:
        """Tickers whose cumulative distinct attempts exceed their allowance."""
        over = [
            (ticker, count)
            for ticker, count in self.per_ticker.items()
            if count > MAX_ATTEMPTS_PER_TICKER
        ]
        return [f"{t} ({c}/{MAX_ATTEMPTS_PER_TICKER})" for t, c in sorted(over)]

    @property
    def exhausted(self) -> bool:
        return self.total_exhausted or bool(self.exhausted_tickers())

    def describe(self) -> str:
        total = (
            f"{self.attempts_total}/{MAX_ATTEMPTS_TOTAL} distinct hypotheses "
            f"(prior {self.attempts_prior} + new {self.attempts_new})"
        )
        if self.exhausted:
            return f"{total}  EXHAUSTED -- a pass in this state is not evidence"
        return total

    def to_dict(self) -> dict[str, Any]:
        return {
            "attempts_prior": self.attempts_prior,
            "attempts_new": self.attempts_new,
            "attempts_total": self.attempts_total,
            "max_total": MAX_ATTEMPTS_TOTAL,
            "max_per_ticker": MAX_ATTEMPTS_PER_TICKER,
            "per_ticker": dict(self.per_ticker),
            "exhausted": self.exhausted,
            "exhausted_tickers": self.exhausted_tickers(),
        }


def _pairs(entries: Iterable[Mapping[str, Any]]) -> set[tuple[str, str]]:
    pairs: set[tuple[str, str]] = set()
    for entry in entries:
        ticker = str(entry.get("ticker", "")).upper()
        name = str(entry.get("name", ""))
        if ticker and name:
            pairs.add((ticker, name))
    return pairs


def assess_budget(
    ledger: Iterable[Mapping[str, Any]],
    *,
    planned: Iterable[tuple[str, str]],
) -> BudgetStatus:
    """
    Combine what the ledger already holds with what this run intends to try.

    ``planned`` is an iterable of ``(ticker, candidate_name)`` pairs, so a repeat
    of an already-rejected candidate adds nothing to the total -- it is the same
    hypothesis, and re-testing it does not widen the search.
    """
    prior = _pairs(ledger)
    planned_set = {(str(t).upper(), str(n)) for t, n in planned}
    combined = prior | planned_set

    per_ticker: dict[str, int] = {}
    for ticker, _ in combined:
        per_ticker[ticker] = per_ticker.get(ticker, 0) + 1

    return BudgetStatus(
        attempts_prior=len(prior),
        attempts_new=len(planned_set - prior),
        attempts_total=len(combined),
        per_ticker=per_ticker,
    )
