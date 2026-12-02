# Backtest

An honest backtesting harness for the trading agent. It exists to answer one
question — *does the strategy have an edge?* — in a way that can say **no**.

The answer it currently gives is **no**. See [`RESULTS.md`](RESULTS.md).

## Why this exists separately from the TypeScript system

The live system (`src/`) runs a cycle: fetch a snapshot, ask a model for a
decision, validate it through R0–R5, execute. That pipeline can tell you whether
a trade is *allowed*. It cannot tell you whether the strategy is *any good*,
because answering that requires years of history and thousands of simulated
decisions.

This directory supplies the missing half. It is Python because `yfinance` and
`pandas` are the standard tools for historical market data; keeping it separate
also keeps the NumPy/Pandas dependency out of the production deployment.

## What makes it honest

Four mechanisms, each of which specifically blocks a way that backtests lie:

| Mechanism | Blocks |
| --- | --- |
| **Contiguous chronological split** (`split.py`) | Shuffling a time series, which lets the model learn from the future |
| **One-shot holdout** (`split.py::Holdout`) | Tuning against the test set; a second `reveal()` raises |
| **Next-bar execution** (`strategy.py`, `shift=1`) | Trading at a close that only became known after the decision |
| **Shared cost model** (`cost_model.py`) | A backtest that assumes $0 costs measures a strategy nobody can run |

Plus `tests/test_no_lookahead.py`, which *attacks* the implementation: it
poisons future bars and confirms the signal at `t` does not move, and it installs
a deliberate `center=True` leak to prove the guard would catch it.

## The cost model is not a copy

`cost_model.py` reads its constants out of `src/lib/config.ts` at import time.
There is one source of truth. `tests/test_cost_model_parity.py` executes the real
TypeScript implementation via `npx tsx` and compares 100+ cases to the
micro-dollar, including inputs chosen to land exactly on rounding ties where
Python's banker's rounding and JavaScript's `Math.round` disagree.

If a cost component is added to the TypeScript and not here, the parity test fails.

## Running it

Requires Python 3.11+ and Node (Node only for the parity test).

```bash
# one-time setup
python -m venv services/backtest/.venv
services/backtest/.venv/Scripts/python.exe -m pip install -r services/backtest/requirements.txt

# run against live Yahoo data (cached to services/backtest/data/)
services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py --ticker VOO --years 6

# subsequent runs can use the cache
services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py --ticker VOO --years 6 --offline

# tests
services/backtest/.venv/Scripts/python.exe -m pytest services/backtest/tests/ -q
```

Output goes to stdout in a readable form and to JSON for machine consumption:
`backtest_result.json` by default, or `--out services/backtest/results/<TICKER>.json`
to keep one run per ETF. The dashboard reads `results/<TICKER>.json`, so charting
a ticker that has never been run returns "no run" instead of another ETF's prices.

```bash
# one run per ETF, which is what the chart's ticker buttons read
for t in VOO SPY QQQ DIA SCHD; do
  services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py \
    --ticker $t --years 6 --out services/backtest/results/$t.json
done
```

## Interpreting the output

The number that matters is **excess return versus buy-and-hold**, not the
strategy's own return. `+19%` sounds like success until you notice the ETF
returned `+60%`. The script prints both, always, and refuses to let the gate's
verdict obscure the comparison.

If the gate fails, no edge is declared and `AGENT_EXPECTED_EDGE_PCT` must stay
unset. The live R5 gate will then reject every order — which is the correct
behaviour for an unvalidated strategy.

## Files

| File | Purpose |
| --- | --- |
| `split.py` | Chronological 60/20/20 split, locked one-shot holdout |
| `strategy.py` | SMA crossover strategy, event-driven engine, buy-and-hold baseline |
| `cost_model.py` | Python mirror of the TypeScript cost model, constants read from `config.ts` |
| `signal_quality.py` | The five-check gate and the edge handoff |
| `run_backtest.py` | The single entry point; prints and writes the result |
| `RESULTS.md` | The current findings, stated plainly |
| `LICENSING.md` | Why `vectorbt` is *not* vendored here, and what it would mean if it were |
| `requirements.txt` | Pinned dependencies |
| `tests/` | 58 tests, including three look-ahead attacks and a mutation test |

## Dependencies

`yfinance`, `pandas`, `numpy`, `pytest`. All permissively licensed.

`vectorbt` was evaluated and **not adopted** — its licence is Apache-2.0 plus
the Commons Clause, which is not open source. See [`LICENSING.md`](LICENSING.md)
for the full reasoning. The engine here uses plain pandas, which for a
single-instrument long-only strategy is a few dozen lines and removes a licence
question from the repository entirely.
