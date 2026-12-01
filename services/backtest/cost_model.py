"""
Transaction-cost model — the Python mirror of ``src/lib/cost-model.ts``.

WHY A MIRROR AT ALL
===================
The backtest must charge a strategy exactly what production would charge it.
If the backtest assumed 0% costs and the live gate assumed 6 bp, the backtest
would be measuring a strategy that cannot be run, and the difference is the
entire question being asked.

Two implementations of the same maths is a genuine risk, so it is contained:

- The constants are **not** re-declared here. They are read out of
  ``src/lib/config.ts`` at import time. There is one source of truth.
- ``tests/test_cost_model_parity.py`` recomputes a grid of cases in both
  implementations and asserts they agree to the micro-dollar, and fails if a
  constant appears in the TypeScript file that this module does not know about.

If TypeScript gains a cost component and this file does not, the parity test
fails. That is the point.

UNITS
=====
All arithmetic is integer micro-dollars (1e-6 USD), matching the TypeScript.
Floats accumulate error across thousands of tiny costs; at these magnitudes
"lost to rounding" is the cost itself.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

MICROS_PER_USD = 1_000_000

Side = Literal["BUY", "SELL"]

_CONFIG_TS = Path(__file__).resolve().parents[2] / "src" / "lib" / "config.ts"

# Every constant this module depends on. The parity test asserts the TS file
# contains no *other* R5 cost constant that was forgotten here.
REQUIRED_CONSTANTS = (
    "BROKER_COMMISSION_USD",
    "HALF_SPREAD_BPS",
    "SLIPPAGE_BPS",
    "SEC_SECTION_31_RATE",
    "FINRA_TAF_PER_SHARE",
    "CAT_FEE_PER_EQUIVALENT_SHARE",
    "PRICE_TICK_USD",
    "MIN_EDGE_TO_COST_RATIO",
    "MIN_ECONOMICAL_NOTIONAL_USD",
)


def _parse_ts_constants(source: str) -> dict[str, float]:
    found: dict[str, float] = {}
    for name in REQUIRED_CONSTANTS:
        match = re.search(
            rf"export\s+const\s+{name}\s*(?::\s*number\s*)?=\s*([0-9_]+(?:\.[0-9]+)?)\s*;",
            source,
        )
        if match is None:
            raise RuntimeError(f"{name} not found in {_CONFIG_TS}; the cost contract changed")
        found[name] = float(match.group(1).replace("_", ""))
    return found


def load_constants() -> dict[str, float]:
    """Parse the R5 cost constants out of the TypeScript source of truth."""
    if not _CONFIG_TS.exists():
        raise RuntimeError(f"cannot locate {_CONFIG_TS}; run from the repository root")
    return _parse_ts_constants(_CONFIG_TS.read_text(encoding="utf-8"))


_CONSTANTS = load_constants()

BROKER_COMMISSION_USD = _CONSTANTS["BROKER_COMMISSION_USD"]
HALF_SPREAD_BPS = _CONSTANTS["HALF_SPREAD_BPS"]
SLIPPAGE_BPS = _CONSTANTS["SLIPPAGE_BPS"]
SEC_SECTION_31_RATE = _CONSTANTS["SEC_SECTION_31_RATE"]
FINRA_TAF_PER_SHARE = _CONSTANTS["FINRA_TAF_PER_SHARE"]
CAT_FEE_PER_EQUIVALENT_SHARE = _CONSTANTS["CAT_FEE_PER_EQUIVALENT_SHARE"]
PRICE_TICK_USD = _CONSTANTS["PRICE_TICK_USD"]
MIN_EDGE_TO_COST_RATIO = _CONSTANTS["MIN_EDGE_TO_COST_RATIO"]
MIN_ECONOMICAL_NOTIONAL_USD = _CONSTANTS["MIN_ECONOMICAL_NOTIONAL_USD"]


def to_micros(usd: float) -> int:
    return js_round(usd * MICROS_PER_USD)


def js_round(value: float) -> int:
    """
    JavaScript's ``Math.round``, which is NOT Python's ``round``.

    Python uses banker's rounding: ``round(0.5) == 0`` and ``round(2.5) == 2``.
    JavaScript rounds halves toward +Infinity: ``Math.round(2.5) == 3``.

    Using ``round()`` here would make the Python and TypeScript cost models
    disagree on exact half-micro ties, which would quietly produce a different
    trading strategy in the backtest than in production. Verified difference;
    not a theoretical concern.
    """
    return math.floor(value + 0.5)


def from_micros(micros: int) -> float:
    return micros / MICROS_PER_USD


def round_to_tick(price_usd: float) -> float:
    if price_usd <= 0:
        return 0.0
    return js_round(price_usd / PRICE_TICK_USD) * PRICE_TICK_USD


@dataclass(frozen=True)
class CostEstimate:
    components: dict[str, float]
    entry_usd: float
    round_trip_usd: float
    round_trip_pct_of_notional: float
    notional_usd: float
    shares: float

    @property
    def required_edge_pct(self) -> float:
        """Edge that must be earned to justify the round trip, as a fraction."""
        return required_edge_pct(self, MIN_EDGE_TO_COST_RATIO)


def estimate_cost(side: Side, notional_usd: float, price_usd: float) -> CostEstimate:
    """
    Full cost of a hypothetical order, matching ``estimateCost()`` in TypeScript.

    Fails closed: an unmodellable order returns infinite cost rather than
    appearing free.
    """
    if (
        not math.isfinite(notional_usd)
        or notional_usd <= 0
        or not math.isfinite(price_usd)
        or price_usd <= 0
    ):
        return CostEstimate({}, math.inf, math.inf, math.inf, notional_usd, 0.0)

    notional_micros = to_micros(notional_usd)
    shares = notional_usd / price_usd

    spread_micros = js_round(notional_micros * HALF_SPREAD_BPS / 10_000)
    slippage_micros = js_round(notional_micros * SLIPPAGE_BPS / 10_000)

    is_sell = side == "SELL"
    sec_micros = js_round(notional_micros * SEC_SECTION_31_RATE) if is_sell else 0
    taf_micros = to_micros(shares * FINRA_TAF_PER_SHARE) if is_sell else 0
    cat_micros = to_micros(shares * CAT_FEE_PER_EQUIVALENT_SHARE)

    tick_error_usd = min(PRICE_TICK_USD, max(0.0, round_to_tick(price_usd) - price_usd))
    tick_micros = js_round(to_micros(tick_error_usd * 0.5) * min(shares, 1))

    commission_micros = to_micros(BROKER_COMMISSION_USD)

    entry_micros = (
        spread_micros
        + slippage_micros
        + tick_micros
        + cat_micros
        + (sec_micros + taf_micros if is_sell else 0)
        + commission_micros
    )
    exit_micros = (
        spread_micros + slippage_micros + tick_micros + cat_micros + sec_micros + taf_micros + commission_micros
    )

    round_trip_micros = entry_micros + exit_micros

    components = {
        "commission": from_micros(commission_micros),
        "spread": from_micros(spread_micros),
        "slippage": from_micros(slippage_micros),
        "secSection31": from_micros(sec_micros),
        "finraTaf": from_micros(taf_micros),
        "cat": from_micros(cat_micros),
        "tickRounding": from_micros(tick_micros),
    }

    return CostEstimate(
        components=components,
        entry_usd=from_micros(entry_micros),
        round_trip_usd=from_micros(round_trip_micros),
        round_trip_pct_of_notional=(
            math.inf if notional_micros == 0 else round_trip_micros / notional_micros
        ),
        notional_usd=notional_usd,
        shares=shares,
    )


def required_edge_pct(cost: CostEstimate, edge_to_cost_ratio: float) -> float:
    if not math.isfinite(cost.round_trip_pct_of_notional):
        return math.inf
    return cost.round_trip_pct_of_notional * edge_to_cost_ratio
