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

## The candidate grid

`run_backtest.py` evaluates **one** parameter set. `run_grid.py` searches **17**
candidates across three families (SMA crossover, EMA crossover, z-score mean
reversion) on all five ETFs — 85 backtests — and lets the gate decide each one.

```bash
# search everything, on cached data
services/backtest/.venv/Scripts/python.exe services/backtest/run_grid.py --offline

# a subset, without writing to the rejection ledger
services/backtest/.venv/Scripts/python.exe services/backtest/run_grid.py \
  --offline --tickers QQQ,DIA --no-ledger
```

The difference in claim is the point. One strategy gives *"I tested a rule and
it failed"*. A grid gives *"I searched 85 combinations and 2 survived"* — a
search result rather than an anecdote. It also exposes the risk a single test
hides: with many candidates, some look good by luck.

**The holdout is never read while searching.** A candidate has to pass the gate
on train and validation before its ticker's holdout is opened, and then only
once. When nothing passes, the holdout is not opened at all and the run says so.

### Two ledgers

| File | What it records | Why |
| --- | --- | --- |
| `rejections.jsonl` | One line per blocked candidate: family, parameters, the exact failed check, the numbers behind it | So a later run can say "these 83 combinations were already rejected" instead of repeating them. The useful half of the "memory" idea, without a vector database |
| `holdout_audit.jsonl` | One line per holdout reveal: timestamp, ticker, candidate, result | `Holdout` only blocks a second reveal *within one process*. Re-running the script gives a fresh counter. This file makes a repeat look visible — the run prints a warning if a ticker's holdout was opened before |

Neither file blocks anything. Re-running after fixing a bug is legitimate; what
must not happen is a second look happening **quietly**.

### Three filters that run before the holdout

The holdout is the one resource that cannot be spent twice, so anything that can
be checked without it is checked first. `run_grid.py` applies them in this order:

| # | Filter | Question | Refuses when |
| --- | --- | --- | --- |
| 1 | `signal_quality.py` | Did it clear five thresholds? | any check fails |
| 2 | `stability.py` | Does it survive a small change to itself? | isolated peak, family loses money, or its gap improves while its family's degrades |
| 3 | `luck_test.py` | Is it distinguishable from random timing? | a **powered** test finds nothing |

Filter 2 is the one that earned its place: it refused both survivors of the
previous round, and both had gone on to lose to buy-and-hold. See `RESULTS.md`.

Filter 3 is honest about its own limits. With five trades it has almost no power,
so it reports `UNDERPOWERED` and does **not** block: "I cannot tell" must never
be laundered into "it failed". Only a test with enough trades to mean something
is allowed to refuse a candidate.

### The search budget

`budget.py` counts **distinct** (ticker, candidate) pairs ever evaluated, not
rows in the ledger. Re-testing a rejected candidate after a bug fix does not
consume budget, because it is the same hypothesis and does not widen the search.
Counting rows would punish exactly the behaviour the project wants to encourage.

Exceeding the budget does not stop the run and does not change a verdict. It
changes what the run is allowed to claim: a pass found after the budget is spent
is the survivor of an over-searched space, and the run says so.

## Interpreting the output

The number that matters is **excess return versus buy-and-hold**, not the
strategy's own return. `+19%` sounds like success until you notice the ETF
returned `+60%`. The script prints both, always, and refuses to let the gate's
verdict obscure the comparison.

If the gate fails, no edge is declared and `AGENT_EXPECTED_EDGE_PCT` must stay
unset. The live R5 gate will then reject every order — which is the correct
behaviour for an unvalidated strategy.

## The drawdown check is relative, not absolute

The risk check compares the strategy's maximum drawdown with **buy-and-hold's
drawdown over the same validation window**, and requires it to be at most half:

```
strategy_max_drawdown / buy_and_hold_max_drawdown <= 0.50
```

It was originally an absolute `<= 1.5%`, taken from a widely shared article
whose gate was calibrated on five-minute crypto bars spanning about two days.
Applied to daily equity bars over fourteen months, that ceiling was unreachable:
simply holding the ETF drew down 16–23% over our validation window, so a 1.5%
limit demanded a long-only strategy be 10.6× to 15.2× safer than the market it
was trading. Every instrument failed for a reason that had nothing to do with
the strategy.

The relative form asks the meaningful question instead: *did the strategy take
less risk than simply holding the asset?* It is not a loosening — measured on
our own data it still rejects all five ETFs in the single-strategy runs
(0.52×–0.88×) and 83 of 85 grid candidates. A change that had produced approvals
would have been the wrong change.

## Files

| File | Purpose |
| --- | --- |
| `split.py` | Chronological 60/20/20 split, locked one-shot holdout |
| `strategy.py` | SMA crossover, event-driven engine, buy-and-hold return and drawdown |
| `families.py` | The three strategy families and the 17-candidate grid definition |
| `cost_model.py` | Python mirror of the TypeScript cost model, constants read from `config.ts` |
| `signal_quality.py` | The five-check gate, including the relative drawdown rule |
| `stability.py` | Neighbourhood stability: refuses isolated parameter points before the holdout |
| `luck_test.py` | Random-timing baseline: is the result distinguishable from chance? |
| `budget.py` | Declared search budget, counted as distinct hypotheses |
| `holdout_ledger.py` | Persistent audit of every holdout reveal |
| `run_backtest.py` | Single-strategy entry point; prints and writes the result |
| `run_grid.py` | Grid search entry point; writes `grid_result.json` and the rejection ledger |
| `RESULTS.md` | The current findings, stated plainly |
| `LICENSING.md` | Why `vectorbt` is *not* vendored here, and what it would mean if it were |
| `requirements.txt` | Pinned dependencies |
| `tests/` | 93 tests, including three look-ahead attacks, a mutation test, and every gate and filter edge case |

## Dependencies

`yfinance`, `pandas`, `numpy`, `pytest`. All permissively licensed.

`vectorbt` was evaluated and **not adopted** — its licence is Apache-2.0 plus
the Commons Clause, which is not open source. See [`LICENSING.md`](LICENSING.md)
for the full reasoning. The engine here uses plain pandas, which for a
single-instrument long-only strategy is a few dozen lines and removes a licence
question from the repository entirely.
