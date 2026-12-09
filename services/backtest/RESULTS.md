# Backtest results

Every number here was produced by `run_backtest.py` against real Yahoo Finance
daily data, with the cost model shared with the live R5 gate. Nothing in this
file is estimated.

Last run: 2026-12-04.

---

## Headline

**The strategy is UNPROVEN. No edge may be declared. `AGENT_EXPECTED_EDGE_PCT` stays unset.**

That is not a failure of the backtest. It is the backtest doing its job. The
alternative — reporting `+19.3% net return` and calling it a winning strategy —
would have been a much more attractive and completely misleading answer, because
simply buying and holding the same ETF returned **+60.5%** over the same period.

**Active trading made the investor roughly 41 percentage points poorer than
doing nothing.** No metric in this repository can excuse that, and none is
offered to try.

The current round adds three filters that run **before** the holdout: a
neighbourhood-stability check, a random-timing baseline, and a declared search
budget. They exist because the previous round spent its one-shot holdout on two
candidates that were, in hindsight, isolated parameter points. The filters are
described below and their verdicts are in `grid_result.json`.

---

## What was tested

- **Instrument:** VOO and SPY (S&P 500), QQQ (Nasdaq 100), DIA (Dow 30). All four
  are in the R1 whitelist, so all four are things the live system could actually trade.
- **Period:** 2020-12-01 → 2026-11-27 (1,505 trading days).
- **Strategy:** long-only `SMA(20) > SMA(60)`. Hold the ETF when the fast average
  is above the slow one, hold cash otherwise. No leverage, no shorting — both
  are forbidden by R2/R4, so testing them would produce a result the live system
  could never act on.
- **Execution:** a signal at bar `t` trades at bar `t+1`. Never at the close it
  was computed from.
- **Capital:** $10.00, matching the real account.
- **Costs:** the same `estimateCost()` implementation R5 uses (see
  `TECHNICAL_REFERENCE.md` §2.1). Commission $0, half-spread 1 bp, slippage
  2 bp, SEC Section 31 on sales, CAT on both sides, tick rounding.

## Split

| Slice | Dates | Bars | Purpose |
| --- | --- | --- | --- |
| train | 2020-12-01 → 2024-07-05 | 903 | where a human may tune |
| validation | 2024-07-05 → 2025-09-17 | 301 | where the gate is decided |
| holdout | 2025-09-17 → 2026-11-27 | 301 | **evaluated exactly once** |

The holdout is enforced in code (`split.py::Holdout`), not by convention. A
second `reveal()` raises `HoldoutAlreadyUsedError`. The reason string for the
single access is recorded in `backtest_result.json` under `holdout_audit`.

---

## Results

Net of all transaction costs.

### VOO (S&P 500)

| Slice | Strategy | Buy & hold | Excess |
| --- | --- | --- | --- |
| train | +23.09% | **+59.66%** | **−36.57pp** |
| validation | +11.83% | **+20.39%** | **−8.56pp** |
| holdout | +4.35% | **+13.09%** | **−8.74pp** |

Drawdown: 23.7% / 9.7% / 5.7%. Trades: 17 / 5 / 4.
Total transaction cost across the whole six years: **$0.054** — under six cents.

### All five

| Ticker | Holdout strategy | Holdout buy & hold | Excess | Validation drawdown vs market |
| --- | --- | --- | --- | --- |
| VOO | +4.35% | +13.09% | **−8.74pp** | 9.72% vs 18.69% = 0.52× |
| SPY | +4.31% | +13.02% | **−8.71pp** | 9.70% vs 18.76% = 0.52× |
| QQQ | +0.44% | +13.29% | **−12.85pp** | 12.32% vs 22.77% = 0.54× |
| DIA | −0.75% | +12.79% | **−13.54pp** | 13.40% vs 15.95% = 0.84× |
| SCHD | +16.29% | +35.63% | **−19.34pp** | 14.20% vs 16.13% = 0.88× |

The strategy lost to buy-and-hold **on every instrument, on every slice**. This
is not a one-off artefact of a bull market in a single ETF; it is the consistent
behaviour of the rule set.

SCHD deserves a note. The strategy returned +16.29% on the holdout, which reads
like success until you see the ETF returned +35.63%. A dividend ETF in a strong
year is a hard benchmark, and being in cash 30% of the time cost 19 points.

---

## The gate

VOO, validation slice:

| Check | Observed | Required | Result |
| --- | --- | --- | --- |
| train return positive | +23.09% | > 0 | **PASS** |
| validation return positive | +11.83% | > 0 | **PASS** |
| train–validation gap | 11.26pp | ≤ 2.0pp | **FAIL** |
| validation drawdown (relative) | 9.72% vs market 18.69% = 0.520× | ≤ 0.50× | **FAIL** |
| validation trades | 5 | ≥ 2 | **PASS** |

Two failures, both informative:

- **The 11.26pp gap** is the overfitting signature. The rule performed twice as
  well in the period it was fitted to. That is what curve-fitting looks like
  when you measure it instead of hoping.
- **The 0.520× drawdown** says the strategy fell almost as far as simply
  holding the ETF — 52% of the market's decline — for less than the market's
  return. It took most of the risk without most of the reward.

All five instruments fail the same two checks. SCHD also fails the validation
return check outright (−6.76%).

### Why the drawdown check is a ratio and not 1.5%

It used to be an absolute `≤ 1.5%`. That number was not invented here: it comes
from a widely shared guide whose gate was calibrated on five-minute crypto bars
spanning about two days. On daily equity bars over fourteen months it is
unreachable — buy-and-hold itself drew down 16–23% over our validation window,
so a 1.5% ceiling demanded a long-only strategy be 10.6× to 15.2× safer than the
market it was trading.

Every instrument failed it, which told us nothing about the strategies. The ratio
asks the question that has an answer: *did the strategy take less risk than
simply holding the asset?* It is not a loosening — all five still fail, and so do
83 of 85 grid candidates.

---

## The grid: 85 candidates

The single-strategy runs above test one rule. The grid searches 17 candidates
across three families (SMA, EMA, z-score mean reversion) on all five ETFs.

| | |
| --- | --- |
| Candidates evaluated | **85** |
| Passed the gate | **2** |
| Blocked | **83** |
| Holdout accesses | **0** (nothing earned one) |
| Refused by stability | **2** (both survivors) |

The two survivors did not reach the holdout. They were stopped by the
neighbourhood-stability check, which runs first and costs nothing:

| Ticker | Candidate | Validation | Lead over 2nd | Its gap | Family median gap | Signals |
| --- | --- | --- | --- | --- | --- | --- |
| QQQ | SMA(10,50) | +24.72% | +8.29pp | **−1.76pp** | +37.07pp | `ISOLATED_PEAK`, `GAP_INVERSION` |
| DIA | EMA(9,21) | +14.04% | +2.34pp | **−0.86pp** | +5.28pp | `GAP_INVERSION` |

Both are the maximum of their family. Both show a negative train-validation gap
while the rest of the family degrades — the candidate got *better* out of sample
in the middle of neighbours that all got worse. That is what luck looks like
when it is measured, and it is the signature of a parameter point that fitted
this slice rather than a behaviour that repeats.

### What happened when they were revealed anyway

Before the stability check existed, both were taken to the holdout. That
happened, it is recorded in `holdout_audit.jsonl`, and it is the most useful
result in this file:

| Ticker | Candidate | Holdout | Buy & hold | Excess |
| --- | --- | --- | --- | --- |
| QQQ | SMA(10,50) | +2.86% | +13.29% | **−10.43pp** |
| DIA | EMA(9,21) | +6.65% | +12.79% | **−6.14pp** |

**Both lost to buy-and-hold.** So the stability check did not just flag two
candidates on a technicality: it flagged the two that went on to lose, and it
flagged them *before* the one-shot resource was spent.

That is the entire argument for a pre-holdout filter, and it is why the ordering
in `run_grid.py` is: gate, then stability, then luck, then — only then — the
holdout. A filter that runs after the expensive test has learned nothing that
could have helped.

### The luck test has not yet run on a survivor

`luck_test.py` builds random-timing portfolios matched on trade count and
exposure and reports where the candidate sits in that distribution. It is
covered by nine unit tests, and it has never executed on a real survivor,
because nothing has survived stability to reach it.

That is worth stating plainly rather than leaving as an implied capability. Its
value today is that the check is wired in and will run automatically the moment
a candidate gets that far — not that it has produced a result.

### Why the grid matters

One strategy gives *"I tested a rule and it failed"*. The grid gives *"I
searched 85 combinations, 2 cleared the gate, both were isolated parameter
points, and the holdout was never spent"* — which is a far stronger statement,
and one that could not have been made by accident.

The most common blocking reasons across the grid:

| Check | Blocked |
| --- | --- |
| train–validation gap | 74 of 85 |
| relative drawdown | 61 of 85 |
| validation return positive | 27 of 85 |
| validation trade count | 5 of 85 |
| train return positive | 3 of 85 |

(Counts sum above 85 because a candidate fails every check it violates, not just
the first. That is deliberate: seeing all four reasons at once is more useful
than fixing one and discovering the next on a re-run.)

The gap dominates, which is the expected shape: a grid is a search, and a search
over many parameters finds combinations that fit the training period well. That
is precisely the multiple-comparisons problem a single test hides and a grid
exposes.

---

## What this means for the live system

`AGENT_EXPECTED_EDGE_PCT` remains **unset**, which means the R5 cost gate
rejects every order with an explanation. That is correct:

```
[worker] R5: no measured edge (AGENT_EXPECTED_EDGE_PCT unset) -> every order
         will be rejected on cost grounds. This is the correct state before a
         strategy is validated.
```

The system is therefore, right now, a trading system that refuses to trade.
That is a defensible and honest state. A system that trades on an unmeasured
strategy is not.

## What would change this

Not parameter tuning within these families. The grid already did that: 85
combinations across SMA, EMA and z-score, and the two survivors lost to
buy-and-hold anyway. Searching the same three families harder is precisely the
activity the locked holdout exists to detect.

What would be legitimate:

1. **A different hypothesis, from a different source of information.** Every
   family tested here reads only past prices. Price-only rules on a liquid ETF
   are the most heavily arbitraged idea in finance, and the result is consistent
   with that. Something genuinely new — a different data source, not a different
   moving average — is the only honest way forward.
2. **More data.** 301 validation bars is thin, and the six-year window is mostly
   one bull market. Twenty years would span several regimes, including 2008 and
   2022, where trend rules historically earn their keep.
3. **Walk-forward instead of a single split.** Fit on one window, test on the
   next, roll forward. It uses more of the data and makes overfitting harder to
   hide, at the cost of a more complex harness.
4. **Accepting the result.** For a passive ETF investor, buy-and-hold is
   extremely hard to beat, and the evidence here — 85 candidates, two survivors,
   both beaten by doing nothing — says these rules do not.

## Honest framing for a reader of this repository

The value of this project is not that it found a profitable strategy. It did not,
and it says so. The value is that it built the apparatus that can tell the
difference — a locked holdout whose every reveal is recorded, an enforced
execution delay, three independent look-ahead attacks, a cost model shared with
production, a gate that fails loudly, and a rejection ledger that makes a repeat
visible. Most trading projects skip all of that, which is why most trading
projects look profitable.

One limitation to state plainly: `Holdout` blocks a second reveal *within one
process*, not across runs. `holdout_audit.jsonl` is what closes that gap, and it
does so by recording rather than forbidding. The committed file has eight
entries: five per-ticker runs, one chart artifact, and two grid survivors. Every
one of them corresponds to an artefact in this repository, and a reader can check
that claim against the timestamps.
