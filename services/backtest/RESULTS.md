# Backtest results

Every number here was produced by `run_backtest.py` against real Yahoo Finance
daily data, with the cost model shared with the live R5 gate. Nothing in this
file is estimated.

Last run: 2026-11-30.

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
| train | +19.34% | **+60.54%** | **−41.19pp** |
| validation | +9.997% | **+20.30%** | **−10.30pp** |
| holdout | +2.74% | **+11.58%** | **−8.84pp** |

Drawdown: 23.7% / 9.7% / 5.7%. Trades: 17 / 5 / 4.
Total transaction cost across the whole six years: **$0.054** — under six cents.

### The other three

| Ticker | Holdout strategy | Holdout buy & hold | Excess |
| --- | --- | --- | --- |
| QQQ | −1.54% | +9.99% | −11.53pp |
| SPY | +2.71% | +11.47% | −8.76pp |
| DIA | −2.08% | +11.81% | −13.88pp |

The strategy lost to buy-and-hold **on every instrument, on every slice**. This
is not a one-off artefact of a bull market in a single ETF; it is the consistent
behaviour of the rule set.

---

## The gate

VOO, validation slice:

| Check | Observed | Required | Result |
| --- | --- | --- | --- |
| train return positive | +19.34% | > 0 | **PASS** |
| validation return positive | +9.997% | > 0 | **PASS** |
| train–validation gap | 9.35pp | ≤ 2.0pp | **FAIL** |
| validation max drawdown | 9.72% | ≤ 1.5% | **FAIL** |
| validation trades | 5 | ≥ 2 | **PASS** |

Two failures, both informative:

- **The 9.35pp gap** is the overfitting signature. The rule performed twice as
  well in the period it was fitted to. That is what curve-fitting looks like
  when you measure it instead of hoping.
- **The 9.7% drawdown** is the account-size problem. On $10 of capital, a 9.7%
  peak-to-trough decline is not something position sizing can recover from. The
  1.5% limit is strict on purpose: it reflects what this account can survive,
  not what a textbook says is acceptable.

SPY and DIA fail the same two checks. QQQ fails the drawdown check alone.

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

Not parameter tuning. The 20/60 windows are not a magic number that a different
pair would fix — the failure mode is structural, and searching window pairs
until one passes the gate on the validation slice is precisely the activity the
locked holdout exists to detect.

What would be legitimate:

1. **A different hypothesis**, stated before it is tested — not a search over
   many hypotheses with the survivor reported.
2. **More data.** 301 validation bars is thin. Twenty years would give a
   validation slice that spans more than one market regime.
3. **A lower trade frequency**, so costs and noise matter less relative to signal.
4. **Accepting the result.** For a passive ETF investor, buy-and-hold is
   extremely hard to beat, and the evidence here says this rule does not.

## Honest framing for a reader of this repository

The value of this project is not that it found a profitable strategy. It did not,
and it says so. The value is that it built the apparatus that can tell the
difference — a locked holdout, an enforced execution delay, three independent
look-ahead attacks, a cost model shared with production, and a gate that fails
loudly. Most trading projects skip all of that, which is why most trading
projects look profitable.
