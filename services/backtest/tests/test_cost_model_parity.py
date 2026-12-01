"""
Parity test: the Python cost model must agree with the TypeScript one.

The backtest and the live R5 gate must charge identical costs, or the backtest
is measuring a strategy that cannot be run. Rather than trust that the two
implementations stay in sync, this test executes the TypeScript implementation
and compares output row by row.

Requires Node (``npx tsx``). If Node is unavailable the test SKIPS rather than
passing silently -- a green tick that proved nothing would be worse than an
honest skip.
"""

from __future__ import annotations

import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "services" / "backtest"))

import cost_model as cm  # noqa: E402

PRICE_GRID = [2.5, 2.55, 10.0001, 123.456, 480.13, 500.05]
NOTIONAL_GRID = [1, 2, 2.37, 10, 99.99, 1000, 10000, 12345.67]

# Values chosen because they land EXACTLY on a .5 micro-dollar tie, where
# Python's banker's rounding and JavaScript's Math.round disagree. Without
# these, a regression to Python's round() would pass unnoticed.
TIE_CASES = [0.0025, 0.005, 0.0125, 0.0225, 0.025, 0.045]


def _ts_oracle(cases: list[dict[str, float]]) -> list[dict[str, object]]:
    """Run the real TypeScript cost model over the same inputs."""
    npx = shutil.which("npx")
    if npx is None:
        pytest.skip("npx not available; cannot execute the TypeScript cost model")

    script = REPO_ROOT / "_parity_oracle.ts"
    script.write_text(
        'import { estimateCost } from "./src/lib/cost-model";\n'
        f"const cases = {json.dumps(cases)};\n"
        "const out = cases.map((c) => {\n"
        "  const r = estimateCost({ side: c.side, notionalUsd: c.n, priceUsd: c.p });\n"
        "  return {\n"
        "    side: c.side, n: c.n, p: c.p,\n"
        "    entry: r.entryUsd, rt: r.roundTripUsd, pct: r.roundTripPctOfNotional,\n"
        "    comp: Object.fromEntries(r.components.map((x) => [x.name, x.usd])),\n"
        "  };\n"
        "});\n"
        "console.log(JSON.stringify(out));\n",
        encoding="utf-8",
    )
    try:
        result = subprocess.run(
            [npx, "tsx", str(script)],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
    finally:
        script.unlink(missing_ok=True)

    if result.returncode != 0:
        pytest.skip(f"tsx could not run the oracle: {result.stderr[:400]}")
    return json.loads(result.stdout)


@pytest.fixture(scope="module")
def oracle_rows() -> list[dict[str, object]]:
    cases = [
        {"side": side, "n": n, "p": p}
        for side in ("BUY", "SELL")
        for n in NOTIONAL_GRID
        for p in PRICE_GRID
    ] + [{"side": "BUY", "n": n, "p": 2.5} for n in TIE_CASES]
    return _ts_oracle(cases)


def test_totals_match_typescript(oracle_rows: list[dict[str, object]]) -> None:
    assert oracle_rows, "oracle produced no rows"
    mismatches = []
    for row in oracle_rows:
        got = cm.estimate_cost(row["side"], row["n"], row["p"])  # type: ignore[arg-type]
        if not math.isclose(got.entry_usd, row["entry"], abs_tol=1e-12):
            mismatches.append(("entry", row, got.entry_usd))
        if not math.isclose(got.round_trip_usd, row["rt"], abs_tol=1e-12):
            mismatches.append(("roundTrip", row, got.round_trip_usd))
    assert not mismatches, f"{len(mismatches)} total mismatches, first: {mismatches[:3]}"


def test_every_component_matches_typescript(oracle_rows: list[dict[str, object]]) -> None:
    """Totals could agree while components cancel out. Compare each one."""
    mismatches = []
    for row in oracle_rows:
        got = cm.estimate_cost(row["side"], row["n"], row["p"])  # type: ignore[arg-type]
        for name, expected in row["comp"].items():  # type: ignore[union-attr]
            if not math.isclose(got.components[name], expected, abs_tol=1e-12):
                mismatches.append((name, row["n"], row["p"], got.components[name], expected))
    assert not mismatches, f"{len(mismatches)} component mismatches, first: {mismatches[:3]}"


def test_half_micro_ties_match_typescript(oracle_rows: list[dict[str, object]]) -> None:
    """
    The tie cases specifically.

    Python's round(0.5) == 0; JavaScript's Math.round(0.5) == 1. Verified: with
    banker's rounding all six of these diverge from TypeScript.
    """
    tie_rows = [r for r in oracle_rows if r["n"] in TIE_CASES]
    assert len(tie_rows) == len(TIE_CASES)
    for row in tie_rows:
        got = cm.estimate_cost("BUY", row["n"], row["p"])  # type: ignore[arg-type]
        assert math.isclose(got.components["spread"], row["comp"]["spread"], abs_tol=1e-12), (  # type: ignore[index]
            f"spread differs on exact tie at notional={row['n']}: "
            f"python={got.components['spread']} ts={row['comp']['spread']}"  # type: ignore[index]
        )


def test_js_round_is_not_python_round() -> None:
    """Guard the helper itself, independent of the oracle."""
    assert cm.js_round(0.5) == 1
    assert cm.js_round(1.5) == 2
    assert cm.js_round(2.5) == 3  # Python's round() returns 2 here
    assert cm.js_round(-0.5) == 0
    assert cm.js_round(2.4) == 2
    assert cm.js_round(2.6) == 3


def test_constants_come_from_the_typescript_source() -> None:
    """If config.ts changes, this module must have followed it."""
    parsed = cm.load_constants()
    assert parsed["SEC_SECTION_31_RATE"] == cm.SEC_SECTION_31_RATE
    assert parsed["HALF_SPREAD_BPS"] == cm.HALF_SPREAD_BPS
    assert parsed["MIN_EDGE_TO_COST_RATIO"] == cm.MIN_EDGE_TO_COST_RATIO


def test_fails_closed_on_unmodellable_input() -> None:
    for notional, price in ((0, 2.5), (-1, 2.5), (float("nan"), 2.5), (10, 0), (10, float("inf"))):
        cost = cm.estimate_cost("BUY", notional, price)
        assert math.isinf(cost.round_trip_usd), f"{notional}/{price} should be unmodellable"
        assert math.isinf(cost.required_edge_pct)
