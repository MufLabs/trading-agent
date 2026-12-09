# User Manual — Autonomous Trading Agent (Paper Console)

**For the everyday operator. No programming knowledge needed.**

Version 0.3.0 · 5 November 2026

This manual explains, in plain language, what this app is, how to set it up, what every button does, what every message means, and what to do when something looks wrong. Read it once from top to bottom before you turn anything on.

**New in version 0.3:** you can optionally replace the single AI brain with a **team of AI researchers** running in a second, separate program (Python) whose heavy thinking happens on NVIDIA's cloud computers instead of your own graphics card. This is called **research mode**. It is **optional**, it is **off by default**, and **none of the safety rules change**. See Chapter 19.

If you want the technical documentation instead (every function and parameter), see `docs/TECHNICAL_REFERENCE.md` (Chapter 17 covers the research brain in full detail), or `services/tauric/README.md`.

---

## 1. READ THIS FIRST

### What this app is

This is a **practice trading robot**. Every 15 minutes it wakes up, looks at a practice investment account that starts with **$10**, asks an AI to make one small decision, checks that decision against a list of hard safety rules, and — if the decision is safe — places a tiny order for a fraction of an ETF share.

It also shows you a **control panel** (a web page) where you can see:

- how much money is in the practice account,
- what it owns,
- every decision it made and **why** it made it,
- a big red button to stop everything instantly.

### What this app is NOT

| It is NOT... | Explanation |
| --- | --- |
| Real-money trading | It is connected only to a **paper** (simulated) account at Alpaca. The word "paper" is hardcoded into the program. There is no setting anywhere that switches it to real money. |
| A way to make money | This is a technology demonstration / MVP. In its default mode it has no market prices, no news, and no strategy research. Even with the optional research brain switched on, its output is not financial advice and should not be used to make investment decisions. |
| A program that loads a big AI model onto your computer | In research mode the AI models run on **NVIDIA's cloud** (NIM), not on your graphics card. A 6 GB graphics card is fine — nothing heavy is downloaded or run locally. |
| A guarantee of safety | The safety rules are strong, but software can have bugs. Start in **dry run** mode (explained below) and check the log. |
| An app that runs only while your browser is open | The automatic schedule runs on a server. **Closing your browser tab does not stop the robot.** Use the Kill Switch, or turn off the server/cron. |
| A multi-user app | One shared practice account, one shared control panel. Anyone who can open the page can read it, but nobody can change anything without the admin secret. |

### The single most important thing to know

> **By default, the app does not send any orders at all.** It is in "dry run" mode. It writes down what it *would* have done, so you can watch it safely. You have to deliberately change a setting (`AGENT_DRY_RUN=false`) before it will place even a practice order.

---

## 2. The 60-second version

1. The robot wakes up on a schedule (or when you press **Run one cycle now**).
2. It reads the **real** balance from the practice broker account. It never trusts the AI's opinion about the balance.
3. It asks an AI: "Given this account, should I BUY, SELL or HOLD, how much, and why?" With **research mode** on, this question goes to a team of AI researchers in a second program instead of one AI — but the answer that comes back still has to fit the same strict form.
4. The AI must answer in a strict fill-in-the-blanks form. Any chatty answer, any extra field, any bad number = **the whole cycle is thrown away**.
5. A separate, hand-written safety checker re-checks everything against a **fresh** balance. Maximum **20% of buying power** ($2.00 on a $10 account), only **five allowed ETFs**, minimum **$1** per order, no short selling.
6. Only if every check passes does an order get created. In dry run mode it is only written to the log.
7. Every step, including rejections, is written to a permanent log you can read on the screen.

Think of it as: **the AI is allowed to suggest, but a separate referee is the only one allowed to act.**

---

## 3. Words you will see (plain-English glossary)

| Word | What it means here |
| --- | --- |
| **Paper trading / paper account** | A pretend account with pretend money, provided by a broker called Alpaca. Prices are real, money is not. |
| **ETF** | A basket of many stocks you can buy in one go, e.g. `VOO` (large US companies). Safer for a tiny account than picking single stocks. |
| **Whitelist** | The only five ETFs the robot is ever allowed to touch: `VOO, QQQ, SCHD, DIA, SPY`. Anything else is refused automatically. |
| **Buying power** | How much money is available to spend right now. |
| **Equity** | The total value of the account (cash + value of things it owns). |
| **Fractional share / notional** | You can buy **$1.50 worth** of an ETF, even if one whole share costs $500. The order is in dollars, not in share counts. |
| **Cycle** | One complete round: read balance → ask AI → check → decide → log. Each cycle gets an id like `cycle-1730...-a1b2c3d4`. |
| **LLM / AI / model** | The language model that suggests a decision. Default is OpenAI; you can also use a free model running on your own computer (Ollama), or the research brain (`tauric`). |
| **Research brain / `tauric` mode** | Optional advanced mode: a **second program** (written in Python) where a team of AI analysts researches the market before suggesting one decision. See Chapter 19. |
| **NVIDIA NIM** | NVIDIA's online AI service. In research mode all the heavy thinking happens there, on their computers. You need an API key from `build.nvidia.com`. Your own graphics card is not used. |
| **Shared token** | A long private password that the two programs use to prove to each other they are allowed to talk. It must be **exactly the same** in both settings files. |
| **Rating** | The research team's conclusion, for example `Buy`, `Overweight`, `Hold`, `Sell` or `REVIEW`. A small, fixed translation table turns this into one suggested order size. `REVIEW` and anything unexpected always become "do nothing". |
| **Dry run** | Rehearsal mode. The robot writes down the order but **does not send it**. This is the default. |
| **Live paper** | Orders really are sent — but still only to the pretend paper account. |
| **Kill Switch** | The red emergency button. Freezes the robot and closes everything it owns. |
| **Halt / Halted** | Frozen. While halted, the robot refuses to do anything at all. |
| **Resume / re-arm** | Unfreeze the robot so future cycles can run again. |
| **Cron** | The automatic timer. On the hosted version it runs every 15 minutes on weekdays, 14:00–20:00 UTC. |
| **Admin secret** | A password you paste into the page once per tab. Without it, the three action buttons do nothing. |
| **Supabase** | The online database where the log, balances and the on/off switch are stored. |
| **Zod / schema** | The strict form the AI's answer must fit. If one box is wrong, the answer is thrown away. |
| **Rationale** | The AI's one-sentence reason for its decision. You see it in the log. |
| **Cap** | The spending limit for one decision: 20% of buying power. |
| **Candle / candlestick** | One bar on the chart = one trading day. The body shows opening and closing price; the thin wick shows the day's high and low. Green means the day closed up, red means down. |
| **SMA (moving average)** | The average price over the last N days, redrawn every day so it forms a line. The strategy uses SMA 20 and SMA 60; where they cross is where it buys and sells. |
| **Holdout** | The final slice of history that is **never** used to build or tune a strategy. It gets looked at once, at the very end. If you peek more than once it stops being a test. |
| **Backtest** | Running a strategy against past prices to see what it *would* have done. Always optimistic in ways that only honest measurement exposes. |
| **Gate / signal-quality gate** | The five checks a strategy must pass before anyone may call it "validated". Failing is a complete answer, not a prompt to keep tuning. See §5.8. |
| **Overfitting** | When a strategy memorises the past instead of learning something that repeats. Looks great in the backtest, fails in reality. The gap between training and validation results is the tell. |
| **Drawdown** | How far the account fell from its highest point before recovering. "Peak to trough." A 10% drawdown means it was once worth 10% less than its best moment. It is the plainest measure of how painful the ride was. |
| **Grid / candidate grid** | A list of many strategy variations tested together — 85 here. Testing many and reporting how many survived is a search; testing one is an anecdote. See §5.9. |
| **Rejection list / ledger** | The written record of every strategy the gate blocked, with the exact reason and numbers. It exists so the same failed idea is not quietly tried again. See §5.10. |
| **Excess return vs buy-and-hold** | The strategy's result minus what you would have got by simply buying the ETF and doing nothing. This is the number that matters. `+16%` sounds good until you learn that doing nothing returned `+35%`. |
| **High-water mark** | The highest value the account has ever reached. The automatic stop compares today's balance against it. Stored in the balance snapshots, so it maintains itself. See §5.11. |
| **Search budget** | The declared limit on how many different ideas may be tried (120 in total, 40 per ETF). Going past it does not stop anything — it means a "pass" found afterwards is the survivor of an over-searched space, and stops counting as evidence. |
| **Stability / isolated peak** | A candidate that only works at its exact parameter values, with worse results one step away in either direction. The signature of fitting the past rather than finding something that repeats. |
| **Outcome label** | The small tag on each log row saying who is responsible: `model`, `conditions`, `execution`, `expected`, `no decision`, or `unclassified`. See §5.12. |

---

## 4. What you will see on the screen

Open the app in your browser (locally it is `http://localhost:3000`). The page is dark, monospace, and looks like a trading terminal. Here is a tour, top to bottom.

### 4.1 Top bar

- **AUTONOMOUS TRADING AGENT** — the title.
- Under it: `LLM reasoning → Zod trust boundary → risk middleware → Alpaca PAPER execution` — the four stages every decision passes.
- Small coloured labels (badges) on the right:
  - `paper` — always there. Reminds you this is not real money.
  - `dry run` (amber) or `live paper` (red) — tells you whether orders are actually being sent.
  - `llm: openai` (or `ollama` / `mock` / **`tauric`**) — which AI is being used. `tauric` means the research brain is switched on.
  - `● live feed` (green) or `○ polling` — whether the page is receiving instant updates from the database.
  - **refresh** button — reloads the numbers right now. Safe to press any time.

### 4.2 Status banner (the coloured boxes)

These are the most important messages on the page. They never hide bad news.

| Message | What it means | What you should do |
| --- | --- | --- |
| `Supabase is not configured...` | The database connection details are missing. This is what a brand-new install shows. | Follow Chapter 6 (setup). |
| `agent_control row not found...` | The database tables exist but the on/off switch row was never created. | Run the first setup script (`001_schema.sql`). |
| `AGENT HALTED — cron cycles abort at Gate 0...` | The robot is frozen. Nothing will be ordered. | Normal after pressing Kill Switch. Press **Resume agent** when you are ready. |
| `Last liquidation was PARTIAL / FAILED...` | The last emergency stop did not manage to close everything. | Check your Alpaca paper account by hand before resuming. |
| `Agent ARMED — last cycle ...` | Everything is normal and the robot is allowed to work. | Nothing. |
| `DRY RUN is ON...` | Orders are only being written down, not sent. | This is the safe default. |
| `LIVE PAPER MODE: orders WILL be submitted...` | Real (pretend-money) orders will be sent to Alpaca Paper. | Double-check before leaving it in this mode. |

### 4.3 Left column

**Price and decisions** — the chart. This is the part most people look at first, so it gets its own chapter (Chapter 5). In short: it draws the real daily price of one ETF as candles, and marks every trade the strategy made on top of it.

**Account · Alpaca Paper** — four big numbers:

- **Buying power** — cash available to spend.
- **Equity** — total account value.
- **Hard cap (20%)** — the maximum for one decision. With $10 buying power this shows **$2.00**.
- **Open positions** — how many ETFs it currently owns (out of the 5 allowed).

Below that, the **Positions** table shows the ticker, the fractional quantity, and the market value. If it says "No open positions. The $10 account starts flat.", the account is empty — perfectly normal.

**Rationale console** — the log. One line per cycle, newest first, up to 50 entries. Each entry shows the time, a status badge, the action (`BUY`/`SELL`/`HOLD`/`LIQUIDATE`), ticker, amount, cap, a `dry run` label when relevant, the AI's one-sentence reason, and — when something was refused — up to three reasons beginning with `!`. It also shows which AI model was used.

### 4.4 Right column

**Control plane** — where the three action buttons live (Chapter 10).

**Hardcoded risk policy** — a read-only reminder of the rules that cannot be changed from the screen: 20% max, the five ETFs, strict validation, integer-cent money math, three halt checks per cycle, and whether market hours are required.

**Cron** — tells you the automatic schedule and that a halted robot simply returns a "cancelled" result instead of trading.

### 4.5 Bottom line

`Paper trading only. No real money. All decisions are logged in Supabase with their rationale.`

### 4.6 The chart — price and decisions

This panel sits in the left column, under the account numbers. It answers a question the rest of the screen cannot: **what did the market do, and what did the strategy do about it?**

It is drawn from the **backtest**, not from live prices. That is deliberate and it is explained in §4.6.4 below.

#### 4.6.1 What you are looking at

| Element | What it is |
| --- | --- |
| **Green and red bars (candles)** | One bar = **one trading day**. The solid body spans the day's opening and closing price. The thin line through it (the *wick*) marks the day's high and low. |
| **Green** | The day closed **higher** than it opened. |
| **Red** | The day closed **lower** than it opened. |
| **Blue line** | The 20-day average price (SMA 20) — the fast one. |
| **Orange line** | The 60-day average price (SMA 60) — the slow one. |
| **▲ green arrow** | A **buy** happened on that day, at that price. |
| **▼ red arrow** | A **sell** happened on that day, at that price. |
| **Dashed vertical line + lighter band** | The **holdout** begins here. Everything to its right was never used to build or tune the strategy. |

#### 4.6.2 Why there are two moving-average lines

This is not decoration. **Those two lines are the rule.**

The strategy buys when the 20-day average rises above the 60-day average, and sells when it falls back below. When you see the blue line cross above the orange one, you are watching the exact moment the system decides to buy. The lines on the chart *are* the strategy, drawn.

That is also why the chart is worth looking at: you can see **why** a trade happened, not just that it did.

#### 4.6.3 The buttons

**Ticker buttons (VOO · SPY · QQQ · DIA · SCHD, top right of the panel)** — switch which ETF the chart shows.

These are the only five instruments the system is allowed to trade. There is no bitcoin, no individual shares, no penny stocks. That is a safety rule (R1), not a missing feature — see §5.7.

> **Important:** switching the button does **not** instantly redraw a different instrument. The chart is drawn from the last backtest you actually ran. If the panel says the ticker isn't available, run the backtest for that ticker (§4.6.5). An honest empty chart is better than a chart labelled "QQQ" showing VOO's prices.

**Range buttons (3M · 6M · 1A · 3A · Todo)** — how much history to show.

- `3M` = three months, `1A` = one year, `3A` = three years, `Todo` = everything.
- The default is **1A** (12 months): about 250 bars, enough context, still readable.
- **The range never changes what a bar means.** Every bar is one day, whether you are looking at three months or six years. Zooming out shows *more days*, not *smaller days*.
- The holdout band stays shaded at every range. If a range ends before the holdout starts, the band simply does not appear — it never appears in the wrong place.

**Hovering** over the chart shows that day's opening, high, low and closing price, plus any trade made that day. On days with no trade it says *"sin operación · evaluado y descartado"* — evaluated and discarded. Most days are like that.

#### 4.6.4 Why this chart does not move in real time

Because it would lie.

The arrows on the chart come from a specific backtest run. That run was measured against a specific set of prices. If the chart pulled *today's* prices and drew *those* arrows on them, the arrows would appear at prices that never existed in the run that produced them. The picture would look convincing and be false.

So the chart shows **one consistent history**: the prices and the trades from the same measurement. To update it, you re-run the backtest (§4.6.5). That is a few seconds of work, and it keeps the picture honest.

A live-updating price chart is a different feature and is not built. It was deliberately not built: this strategy trades about once every two months, so a chart refreshing every second would show an enormous amount of market noise and almost no system activity.

#### 4.6.5 How to (re)draw the chart

From the project folder:

```bash
./services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py --ticker VOO --years 6
```

Then press **refresh** in the app. The chart redraws from the new run.

**Reading the chart honestly.** Look at where the arrows are, and then look at what the price did afterwards. Ask yourself: *if I had simply bought the ETF on the first day and never touched it, would I have had more?* In every run so far, the answer is **yes**. The chart exists to let you see that for yourself, not to flatter the strategy.

---

## 5. The safety rules, explained simply

These rules are written into the program itself. They are **not** settings, they are **not** in the database, and the AI cannot talk its way around them. Changing one requires editing code and reviewing it.

1. **The AI can only suggest.** It never touches the broker. A separate piece of code (the "risk middleware") is the only thing allowed to create an order.
2. **Only five ETFs.** `VOO, QQQ, SCHD, DIA, SPY`. If the AI suggests `GME`, `TSLA`, crypto, or anything invented, the cycle is cancelled and the refusal is logged.
3. **At most 20% of buying power per decision.** With $10 available, that is **$2.00**. `$2.01` is refused. This is calculated in whole cents so no rounding trick can sneak past.
4. **Minimum $1.00 per order.** Tiny "dust" orders are refused.
5. **HOLD means do nothing.** A HOLD must have an amount of exactly zero. It is logged, but no order is placed.
6. **No short selling.** A SELL is only allowed if the account already owns at least that much of that ETF.
7. **The answer must fit a strict form.** The AI must fill in exactly four boxes: action, ticker, amount, reason. No extra boxes, no sentences, no text instead of a number. If validation fails, **the entire cycle is cancelled** — there is no "best effort" order.
8. **Fresh balance is checked twice.** The balance used to ask the AI may be a few seconds old, so the safety check reads the balance again. The execution layer reads it a **third** time right before sending.
9. **The on/off switch is checked three times per cycle** — at the start, before the safety check, and immediately before any order.
10. **If anything is uncertain, nothing happens.** Database unreachable = frozen. Balance unreadable = cancelled. AI timeout = cancelled. Log database down = the cycle does not even start.
11. **A trade must earn more than it costs.** "Commission $0.00" does not mean trading is free — there is always a small gap between the price you see and the price you get, and there are tiny government fees on sales. The program adds all of that up and refuses any trade that is not expected to earn at least **twice** that cost. See §5.1.

### 5.1 "Free" trading is not free — the cost gate (R5)

This is the rule that separates a real trading system from a demo.

Alpaca advertises **$0.00 commission**. That is true and it is also misleading. Every trade quietly pays for four things:

| What you pay | Roughly how much | Where it goes |
| --- | --- | --- |
| **Spread** — the gap between the buy price and the sell price | ~1 bp per side | The market maker |
| **Slippage** — the price moving slightly while your order fills | ~2 bp per side | Whoever was faster |
| **Selling fees** — SEC Section 31 and FINRA fees on sales | a few cents per $10,000 sold | The regulators |
| **Tick rounding** — prices only move in $0.0001 steps | up to half a tick | The exchange |

Add it up and a round trip (buy, then later sell) costs roughly **0.06% of the amount traded**. It sounds tiny. It is not:

- On a **$2.00** order the round trip costs about **$0.0012**. You need the price to rise ~0.12% just to break even.
- Do that 250 times a year and the costs alone have eaten **15%** of your capital, before any bad decision.
- **The fees barely matter** — spread and slippage dominate. This was checked against Alpaca's actual published fee schedule, not guessed, and the first version of the model had the SEC and FINRA numbers wrong.

So the program demands: **expected gain must be at least 2x the round-trip cost**, otherwise the trade is refused.

**Where does "expected gain" come from?** Not from the AI. A model that gets to declare its own profit expectations will always declare them high enough to pass. Instead it comes from one setting you must fill in yourself, `AGENT_EXPECTED_EDGE_PCT` — the average gain per trade that **a backtest has actually measured**. Until you have run a backtest that shows a real edge, leave it blank.

**With it blank, every trade is refused.** That is not a bug — it is the correct state before anyone has proven the strategy makes money. Most trading bots skip this step and look profitable right up until the costs arrive.

### 5.7 Why only five ETFs — and no crypto

The system can trade exactly five things, and the list is written into the program:

```
VOO · SPY · QQQ · DIA · SCHD
```

There is no menu, no search box, and no way to add a ticker from the screen. You cannot trade bitcoin, Tesla, or a company you read about yesterday. This is the rule called **R1**, and it is enforced twice: at runtime, and by the TypeScript compiler. An order for anything else will not even compile.

**This is a feature, not a missing feature.** Here is why, in plain terms:

| | A single share or crypto | An index ETF |
| --- | --- | --- |
| What you own | one company | 30 to 500 companies at once |
| Bad day | 5–15% | 0.5–1.5% |
| Can go to zero | yes, and it has happened | effectively no |
| Survives being wrong | sometimes | usually |

With **$10**, one bad day on a single company can wipe out the experiment. A fund holding five hundred companies cannot collapse like that. The five chosen cover different styles — VOO and SPY are the whole US market, QQQ is technology, DIA is thirty large companies, SCHD is dividends — so you can compare strategies across very different behaviours without ever taking a risk that a $10 account cannot absorb.

There is a second reason. The risk rules (20% maximum per trade, a $1 minimum) were **calibrated for funds**, not for things that swing 10% in an afternoon. Letting the system trade something volatile without re-tuning those rules would be the kind of helpful flexibility that one day empties the account.

**If you want to widen the list**, that is a code change plus a re-tuning of the risk rules — not a setting. Chapter 18 explains why it is deliberately hard.

### 5.8 The quality gate — five questions before anything may trade

Before a strategy is allowed to trade, it has to answer five questions. All five
must be "yes". This is not the same as the safety rules above: those stop a bad
*order*. This stops a bad *idea* from ever placing orders in the first place.

The strategy is tested on three separate stretches of history, in order:

| Stretch | How much | What it is for |
| --- | --- | --- |
| **training** | first 60% | where a human is allowed to adjust things |
| **validation** | next 20% | where the five questions are asked |
| **holdout** | last 20% | opened **once**, and only if the five questions passed |

The holdout is the important one. It is the part of history that was sealed off
and never looked at while building or tuning the strategy. If a strategy does
well on history it was allowed to see, that proves very little. If it does well
on history it never saw, that means something.

The five questions:

| # | The question, in plain words |
| --- | --- |
| 1 | Did it make money on the part it was built on? |
| 2 | Did it make money on the part it had not seen? |
| 3 | Did it do much worse on the unseen part? (a big drop means memorising, not learning) |
| 4 | Did it fall less than simply buying and holding? |
| 5 | Did it trade at least twice? (one trade is a coincidence) |

**Question 4 is the one that changed, and it is worth understanding.**

It used to be an absolute number: *"the strategy may never fall more than 1.5%
from its peak."* That sounds sensible. It is not, and here is why.

Over the 14 months used for testing, **simply buying and holding the ETF fell
between 16% and 23%** from its peak. That is normal for shares. So a rule saying
"never fall more than 1.5%" was demanding the strategy be **ten to fifteen times
calmer than the market it was trading**. A strategy that only ever buys and holds
the same ETF cannot do that. It would have to sit in cash almost all the time,
and then it would fail the money-making questions instead.

So every single ETF failed that question — not because the strategies were
terrible, but because the question was impossible to answer "yes".

The question is now a **comparison**:

> Did the strategy fall less than half as much as simply holding the ETF?

Same idea, but it means the same thing whether you measure over days or years,
and whether you look at shares or anything else. It asks what actually matters:
*you took risk — were you paid for it?*

**This was not a loosening to make something pass.** After the change, all five
ETFs still fail it. A change that had let strategies through would have been the
wrong change, and would have been rejected.

### 5.9 The search — 85 strategies instead of one

Earlier, the program tested **one** strategy: buy when a 20-day average rises
above a 60-day average. That produces one honest sentence: *"I tried this rule
and it did not work."*

That sentence is weak. It is an anecdote. It says nothing about whether
**anything** works — only that this one thing did not.

So the program now searches **85 combinations**: 17 strategy variations across 5
ETFs, in three different styles.

| Style | Plain description |
| --- | --- |
| **trend following** (SMA) | buy when the recent average rises above the longer average |
| **trend following, faster** (EMA) | the same, but reacting sooner to recent days |
| **mean reversion** (z-score) | buy when the price has fallen unusually far below its own recent average |

The claim becomes much stronger: *"I searched 85 combinations and 2 survived."*
That is a search result, not an anecdote.

It also exposes a danger that one test hides. **If you try many things, some will
look good purely by luck.** Testing one strategy hides that. Testing 85 makes it
visible, which is exactly why the gate exists.

**The result, stated plainly:**

- 85 combinations tested
- **2 passed** all five questions
- **Both then lost to simply doing nothing** when finally shown the sealed-off
  holdout

That last line is the most useful thing in this whole project. It shows the gate
is a **filter, not a promise**. "Passed" means "not ruled out yet", not "will make
money". A system that stopped at "2 passed!" and started trading would have lost
money on both.

### 5.10 The list of rejected ideas

Every strategy the gate blocks is written down, with the reason and the numbers.
The file is `services/backtest/rejections.jsonl` and it grows over time.

Why keep a list of failures? Because the most common way to fool yourself in this
work is to **try the same idea again in a slightly different form** and get
excited by a result you already know is meaningless. The list makes that
impossible to do by accident: the next run can say *"83 of these were already
rejected, here they are, and here is why."*

A useless version of this would store "strategy failed". That helps nobody. What
is stored is specific: *which* ETF, *which* parameters, *which* question failed,
and *the actual number*. That is something you can act on.

There is a second file, `holdout_audit.jsonl`, that records every time the
sealed-off holdout was opened. The program warns you if a particular ETF's
holdout was already opened before. It does not forbid it — re-running after
fixing a bug is legitimate — but it will not let a second look happen quietly.

### 5.11 The automatic stop (R6)

The Kill Switch is a button: someone has to notice and press it. That is fine
when you are watching. It is not fine at 3 a.m.

So there is a second stop that does not need you. **If your account falls 10%
below its highest point, the robot stops by itself.**

Three things about it that matter:

**It stops buying, it does not sell.** A fall is exactly the wrong moment to
sell: you would lock in the loss at the bottom. The robot simply stops adding
risk, and leaves what you have alone.

**It does not restart by itself.** You have to look at what happened and press
`Resume agent`. That is deliberate. An automatic stop that automatically
restarts is a speed bump, not a stop.

**It needs to know your highest point.** The app reads it from the balance
snapshots it already saves every cycle, so it maintains itself. If it cannot
read that number, it stops too — because "I could not measure the loss" must
never be treated as "there was no loss".

Why 10%? On a $10 account that is $1.00. Big enough that normal day-to-day
wobble does not trigger it, small enough that you find out before it is serious.

You will see it in the log as `stage=DRAWDOWN` with a reason starting `R6`.

### 5.12 Who is to blame? The five labels

When a cycle does not make money, the useful question is not "why did it lose"
but **"who should fix this?"**. Every row in the log now carries a small label:

| Label | Meaning | Is there anything to fix? |
| --- | --- | --- |
| `model` | The AI asked for something the rules forbid: an unknown ticker, too much money, a sale it does not own. | Yes — the decision was wrong. |
| `conditions` | The world said no: market closed, balance unreadable, drawdown stop, or a trade too small to pay its own costs. | No. Waiting is correct. |
| `execution` | The decision was fine and the order did not complete. | Yes — infrastructure. |
| `expected` | It went through exactly as designed. | No. Whether it makes money is the open question. |
| `no decision` | The AI chose HOLD. | Nothing happened at all. |
| `unclassified` | Nothing above fits. | Yes — the logging has a hole. |

The point of `unclassified` is honesty. It would be easy to force every row into
one of the four real categories, and it would be a lie. A blank is better than a
wrong label, because a wrong label sends you to fix the wrong thing.

These labels are computed from what is already stored, so they apply to old rows
too — nothing needed to be re-recorded.

### 5.13 Where we are on the ladder

`docs/ESCALERA_PAPEL_A_REAL.md` lists the steps between "an idea" and "real
money", each with conditions that can be checked in the files this project
already produces.

**We are on step 0.** No strategy has passed, no edge has been measured, and the
cost gate refuses every order. That is not a bug and there is nothing to fix —
it is what the system is supposed to do until something earns the right to
trade.

---

## 6. Before you begin — what you need

You need four things. If you are just exploring and do not have them yet, you can still open the page; it will show the "Supabase is not configured" setup message and you can look around safely.

1. **A computer with Node.js 20.9 or newer** and the project files.
2. **A free Supabase project** (the database). You will need three values from its settings page: the project URL, the "anon" public key, and the "service role" secret key.
3. **A free Alpaca paper trading account.** From the paper dashboard you get a key id and a secret key. Make sure you copy the **paper** keys, not live keys.
4. **An AI provider.** Either an OpenAI API key, or a local Ollama installation with a model that supports tool calling (for example `qwen2.5:7b`). **Or**, if you want the optional research brain: **Python 3.11+**, an NVIDIA NIM API key, and a few extra minutes to set up a second program (Chapter 19). This is entirely optional — everything in Chapters 1–18 works without it.

You will also invent two passwords of your own:

- `CRON_SECRET` — used by the automatic timer to prove it is allowed to start a cycle.
- `AGENT_ADMIN_SECRET` — the password **you** type into the web page to use the action buttons.

Make them long and random. Never share them. They are stored in a file on the server, not in your browser.

---

## 7. Setup, step by step

Do these in order. Each step says what to do and what success looks like.

### Step 1 — Install the program

Ask a technical helper to run this once in the project folder, or run it yourself if you are comfortable with a terminal:

```
npm install
```

Success: a `node_modules` folder appears and the command finishes without red error text.

### Step 2 — Create your settings files

The project contains a template called `.env.example`. Make two copies:

- `.env` — used by the offline practice tool.
- `.env.local` — used by the web page.

Both are private. They are listed in `.gitignore`, so they will not be accidentally shared. **Never** paste their contents into a chat, an email, or a public page.

### Step 3 — Fill in the settings

Open `.env.local` in a text editor and fill in these lines:

```
LLM_MODE=openai
OPENAI_API_KEY=your-key-here

NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

ALPACA_API_KEY_ID=your-paper-key-id
ALPACA_SECRET_KEY=your-paper-secret

CRON_SECRET=pick-a-long-random-password
AGENT_ADMIN_SECRET=pick-a-different-long-random-password

AGENT_DRY_RUN=true
MARKET_HOURS_ONLY=false
```

**If you prefer a free, local AI instead of OpenAI**, use:

```
LLM_MODE=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
OLLAMA_MODEL=qwen2.5:7b
OLLAMA_API_KEY=ollama
```

and first start Ollama on your computer with `ollama serve` and `ollama pull qwen2.5:7b`. Local models must support "tool calling" — if they do not, every cycle will be cancelled with a validation message.

**For the optional research brain**, do not use any of the AI lines above. Instead put this in `.env.local` and follow Chapter 19 to start the second program:

```
LLM_MODE=tauric
TAURIC_BASE_URL=http://127.0.0.1:8000
TAURIC_SERVICE_TOKEN=the-same-long-password-in-both-files
TAURIC_RUN_TIMEOUT_SECONDS=900
```

> The NVIDIA key goes into a **different, private file** (`services/tauric/.env`), never into `.env` or `.env.local`. If you are not comfortable running two programs, simply stay with `LLM_MODE=openai` — the app is complete without research mode.

**Leave `AGENT_DRY_RUN=true` for now.** That is the safe rehearsal mode.

### Step 4 — Create the database tables

In your Supabase project, open the **SQL editor** and run these three files, in this order:

1. `supabase/migrations/001_schema.sql`
2. `supabase/migrations/002_rls_realtime.sql`
3. `supabase/migrations/003_r5_cost_evidence.sql`

The first creates three tables and inserts the single on/off switch row. The second turns on the security rules that let the web page **read** data but never **change** it directly. The third adds the cost-evidence columns used by R5. Optional: run `supabase/seed.sql` afterwards to populate example history.

Success: no red error messages, and the tables `agent_control`, `portfolio_snapshots` and `trades` appear in the table editor.

### Step 5 — Start the app

```
npm run dev
```

Then open `http://localhost:3000` in your browser.

Success: the status banner says `Agent ARMED` and `DRY RUN is ON`. The setup warning is gone. The account numbers may be empty until the first cycle runs — that is fine.

### Step 6 — Paste your admin password

In the **Control plane** card, find the field labelled `Admin secret (AGENT_ADMIN_SECRET)`. Paste the `AGENT_ADMIN_SECRET` value you invented in Step 3. There is a `show`/`hide` button if you want to check what you typed.

This password lives **only in the memory of this browser tab**. It is not saved to disk, not stored in a cookie, not put in the address bar, and it disappears when you close the tab. You will need to paste it again next time you open the page.

---

## 8. Your very first run (safe rehearsal)

With dry run still ON:

1. Paste the admin secret (Step 6 above).
2. Click **Run one cycle now**.
3. Wait a few seconds. A small result box appears under the button, for example:

```
EXECUTED · 1840ms · cycle-1730836...-a1b2c3d4
VOO $1.50 (DRY RUN — not sent)
```

4. Look at the **Rationale console**. A new row appears with a `dry run` badge, the AI's reason, and the cap that applied.
5. Look at your Alpaca paper account directly. **There should be no new order and no new position.** That is the whole point of dry run: you just proved the robot works without it touching anything.

If instead you see `CANCELLED` with a reason beginning with `!`, that is also a success — it means the safety rules did their job. Chapter 11 explains each status.

> **In research mode, one cycle can take several minutes** instead of a few seconds, because a whole team of AI analysts is working. That is normal. Do not press the button repeatedly — the second program handles one analysis at a time and will politely refuse the extra requests.

Repeat a few times, or wait for the automatic schedule, until the log has several entries and you feel comfortable reading it.

---

## 9. Everyday use

A normal day looks like this:

1. Open the page. Paste the admin secret if you intend to use the buttons.
2. Glance at the **status banner**. You want `Agent ARMED` and (initially) `DRY RUN is ON`.
3. Glance at **Account**: buying power, equity, hard cap, open positions.
4. Read the newest entries in the **Rationale console**. Ask yourself: does the reason make sense? Did anything get refused? If a lot is refused, that is the guardrails working, not necessarily a fault.
5. Press **refresh** if the page has been open a while and you want the latest numbers. The page also updates itself automatically when the database changes (the `● live feed` badge tells you this is active).

You do not need to keep the page open for the robot to work. The schedule runs on the server. But **you do need the page open to press the Kill Switch** — so if you are worried, keep a tab handy.

---

## 10. The buttons, one by one

### 10.1 Admin secret field

- **What it does:** unlocks the three action buttons for this browser tab.
- **What it does not do:** it is not a login, it does not create an account, and it is not saved anywhere.
- **If you forget it:** the buttons stay greyed out and pressing them is impossible. Look it up in your private `.env.local` file.
- **If it is wrong:** the page shows `Invalid admin credentials.`

### 10.2 `refresh`

- Reloads the numbers from the database. Completely safe, unlimited use, no password needed.

### 10.3 `Run one cycle now`

- **What it does:** runs exactly one cycle immediately, using the same steps as the automatic schedule.
- **Requires:** the admin secret.
- **Result box shows:** the status, how long it took, the cycle id, the ticker and dollar amount, the stage where it stopped, and up to two reasons.
- **Use it when:** you are testing locally, or you do not want to wait for the 15-minute timer.
- **Note:** if the robot is halted, this returns `CANCELLED / HALTED` and does nothing. Resume first.

### 10.4 `Kill switch` (the big red button)

This is the emergency stop. It does **two** things: freezes the robot **and** closes everything it owns. Because it is powerful, it requires two clicks.

**First click** — a confirmation panel appears: `CONFIRM: HALT & LIQUIDATE`. It tells you exactly what will happen. You can press **Cancel** to back out.

**Second click (`Yes, halt & liquidate`)** — in this order:

1. The `halted` flag is saved to the database **first**. From this instant, every future cycle stops before it even asks the AI.
2. All open (unfilled) orders are cancelled.
3. All open positions are closed.
4. The app reads the account again to **verify** that nothing is left.
5. The outcome is written to the log and shown on screen.

**Reading the result message:**

| It says | Meaning |
| --- | --- |
| `COMPLETED` | Everything was cancelled and closed cleanly. |
| `NO_POSITIONS` | There was nothing to close. Still halted. |
| `PARTIAL` | Something is still open, or one step failed. **Check your Alpaca paper account manually.** |
| `FAILED` | Liquidation could not be verified. **The robot is still halted**, but positions may remain. |
| `DRY_RUN — nothing was actually sent` | Rehearsal: the robot was halted, but no orders/positions were touched because dry run is on. |

**Important:** a partial or failed liquidation **never** unfreezes the robot. You must fix any remaining positions by hand and then consciously press Resume.

### 10.5 `Resume agent`

- Appears **instead of** the red button while the robot is halted.
- Clears the halt and allows future cycles again.
- It is amber, not red, and placed away from the kill button so you cannot hit it by accident.
- It may show a warning: `Previous liquidation was PARTIAL/FAILED: verify open positions in Alpaca before resuming.` Take that warning seriously.
- It never deletes the log. All history stays.

### 10.6 `show` / `hide` next to the secret field

- Only reveals or hides the characters you typed. Purely cosmetic.

---

## 11. Understanding the log (rationale console)

### 11.1 Status words

| Status | Plain meaning |
| --- | --- |
| `STARTED` | A cycle began. Nothing decided yet. |
| `APPROVED` | The safety checker said yes. An order is about to be built. |
| `SUBMITTED` | The order was sent (or, in dry run, recorded as if sent). Check the `dry run` badge. |
| `NO_OP` | The AI said HOLD. Nothing was bought or sold. |
| `CANCELLED` | The cycle was stopped before any order. Look at the `stage` and the `!` reasons. |
| `FAILED` | Something unexpected broke. No order was placed by the failure itself. |
| `LIQUIDATED` | A Kill Switch event. |
| `REJECTED` | The safety checker said no. |

### 11.2 Stages (where a cancelled cycle stopped)

| Stage | Meaning |
| --- | --- |
| `HALTED` | The robot was frozen; the cycle stopped before even asking the AI. |
| `ACCOUNT_STATE` | The real balance could not be read, so the robot refused to guess. |
| `REASONING` | The AI call failed or timed out. |
| `VALIDATION` | The AI's answer did not fit the strict form. |
| `DRAWDOWN` | The account fell 10% or more below its high point, so the robot stopped buying and froze itself. |
| `RISK` | One or more hard safety rules were broken. |
| `PRE_EXECUTION_HALT` | Someone pressed the Kill Switch in the last fraction of a second before the order. |

### 11.3 Colours

| Colour | Meaning |
| --- | --- |
| Green | Good / completed / approved / filled |
| Red | Danger: refused, cancelled, failed, or the robot is halted |
| Amber | Warning, especially `dry run` |
| Blue | Information |

### 11.4 Typical `!` reasons, translated

| Log text | Translation |
| --- | --- |
| `R2 concentration: $3.00 exceeds 20% of $10.00 buying power (hard cap $2.00)` | The AI asked for too much. Refused. |
| `R1 whitelist: "GME" is not one of VOO, QQQ, SCHD, DIA, SPY` | The AI suggested something not allowed. Refused. |
| `R3 dust order: $0.50 is below the $1.00 minimum notional` | The order was too small. Refused. |
| `R4: no open position in VOO; uncovered sells / shorting are disabled` | It tried to sell something it does not own. Refused. |
| `R5: no trusted price for VOO; transaction cost cannot be estimated...` | The program could not get a live price from the broker — not from a position and not from its quote feed. It refused instead of inventing one. Check that Alpaca Paper keys are correct; an empty account is fine because the app now asks Alpaca for a quote. |
| `R5: round-trip cost is $0.0012 (0.060% of notional) but no measured expected edge was supplied...` | No backtest has proven the strategy makes money yet (`AGENT_EXPECTED_EDGE_PCT` is blank). Refused. This is the normal state at first. |
| `R5 edge: measured edge 0.050% does not clear the 0.120% required...` | You did fill in an expected gain, but it is smaller than twice the trading cost. The trade would lose money on average. Refused. |
| `R5 cost floor: $0.50 is below the $1.00 minimum...` | The order is too small for the costs to be meaningful. Refused. |
| `Zod validation failed; execution cycle cancelled` | The AI's answer was not in the required form. |
| `LLM output is not valid JSON (conversational text is not accepted)` | The AI replied with a sentence instead of the form. |
| `Kill switch is active; agent cron cycle aborted before reasoning` | The robot is frozen. |
| `Reasoning layer failed or timed out` | The AI did not answer in time. No guess was made. |

**Seeing refusals in the log is a good sign.** It means the safety layer is awake and doing its job.

---

## 12. Dry run vs live paper — which am I in?

Look at the badge in the top bar and the status banner. They always agree.

| | Dry run (`AGENT_DRY_RUN=true`) | Live paper (`AGENT_DRY_RUN=false`) |
| --- | --- | --- |
| Top badge | `dry run` (amber) | `live paper` (red) |
| Orders | Written to the log, **never sent** | Sent to your Alpaca **paper** account |
| Kill Switch liquidation | Halt is real; positions are **not** closed | Halt is real; orders cancelled and positions closed |
| Log rows | Marked `dry run` | Not marked |
| Risk rules | Identical | Identical |
| Real money | Never | Never |

### How to switch to live paper (only when you are ready)

1. Make sure you have completed Chapter 8 and understand the log.
2. Confirm the dashboard says `Agent ARMED` and the database tables exist.
3. In `.env.local` (and in the deployed server's settings), change `AGENT_DRY_RUN=true` to `AGENT_DRY_RUN=false`.
4. Restart the app.
5. Confirm the badge now says `live paper`.
6. Run **one** cycle, then check your Alpaca paper account directly to see the order.

To go back to safety, change it to `true` again and restart.

> Reminder: "live paper" still means pretend money. The program has no way to use real money — `paper: true` is written into the code.

---

## 13. What happens automatically

On the hosted version (Vercel) there is a timer defined in `vercel.json`:

```
*/15 14-20 * * 1-5
```

In plain words: **every 15 minutes, between 14:00 and 20:00 UTC, Monday to Friday**. Each timer tick calls `/api/cron` with a secret token. Without that token the request is refused.

- If `MARKET_HOURS_ONLY=false` (default), cycles run even outside US market hours; paper accounts simply queue orders.
- If `MARKET_HOURS_ONLY=true`, the robot first asks Alpaca whether the market is open. If the market is closed — or if the clock cannot be reached — the cycle is skipped. If in doubt, it does nothing.
- If the robot is halted, the timer still calls, but the answer is `CANCELLED / HALTED` and no order happens.
- On your own computer with `npm run dev`, there is **no** automatic timer. Use **Run one cycle now** instead.

---

## 14. Emergency: stop everything in 30 seconds

1. Open the dashboard.
2. Paste the admin secret into the Control plane field.
3. Click **Kill switch**, then **Yes, halt & liquidate**.
4. Read the result. You want `HALTED. Liquidation COMPLETED` (or `NO_POSITIONS`).
5. If it says `PARTIAL`, `FAILED`, or `DRY RUN — nothing was actually sent`, open your Alpaca paper dashboard and close any remaining positions **by hand**.
6. Optional extra safety: stop the server / pause the cron job, so no timer can call the app while you investigate.

The halt is saved **before** anything else, so even if step 4 fails completely, the robot is still frozen. Nothing will unfreeze it automatically — resuming always requires a deliberate click.

---

## 15. Problems and fixes

| What you see | Most likely cause | What to do |
| --- | --- | --- |
| `Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL...` | The settings file is missing or empty. | Copy `.env.example` to `.env.local`, fill in the URL and anon key, restart the app. This is the current state of the preview build. |
| `Supabase read failed: ...` | Wrong URL/key, or the tables do not exist. | Check the keys; run both SQL migration files. |
| `agent_control row not found...` | The first migration was not applied. | Run `001_schema.sql`. |
| `503 SECRET_NOT_CONFIGURED` | `CRON_SECRET` or `AGENT_ADMIN_SECRET` is empty on the server. | Add both to `.env.local` and restart. |
| `401 Unauthorized` / `Invalid admin credentials.` | The password pasted into the page does not match `AGENT_ADMIN_SECRET`. | Copy it again from your private settings file. |
| Buttons are greyed out | No admin secret pasted yet. | Paste it in the Control plane field. |
| `AGENT HALTED` | Someone pressed the Kill Switch (or the control row cannot be read, which is treated as halted on purpose). | Press **Resume agent** once you are satisfied. |
| `503 CONTROL_STATE_UNAVAILABLE` | The server cannot read the on/off switch row. | Check the Supabase URL and service-role key, confirm migrations ran. Treat the robot as halted until fixed. |
| Rationale console is empty | No cycle has run yet. | Press **Run one cycle now**, or wait for the timer. |
| `No portfolio snapshot yet` | No cycle has completed yet. | Run one cycle. |
| Every cycle says `CANCELLED / VALIDATION` with the local AI | Your Ollama model does not support tool/function calling. | Use a tool-capable model (e.g. `qwen2.5:7b`) or switch to `LLM_MODE=openai` / `mock`. |
| Every cycle says `CANCELLED / REASONING` | The AI timed out or the key/endpoint is wrong. | Check `OPENAI_API_KEY`, `OLLAMA_BASE_URL`, and that Ollama is running. |
| `CANCELLED / REASONING` and the top badge says `llm: tauric` | The Python research program is not running, the address is wrong, the shared token does not match, or the NVIDIA key is missing. | See the research-mode checklist in Chapter 19.6. **No order was placed** — this is the safe outcome. |
| A cycle takes many minutes and then says `CANCELLED / REASONING` | The research team needed more time than the deadline allows. | Ask a technical helper to raise `TAURIC_RUN_TIMEOUT_SECONDS` (the same number in both `.env` files — the main app now follows it automatically), or reduce `TAURIC_ANALYSTS`. |
| `503 NVIDIA_API_KEY is not configured` (in the Python terminal) | The NVIDIA key is missing from `services/tauric/.env`. | Add the `nvapi-...` key there and restart the Python program. It must **never** go into the Next.js settings file. |
| Python program refuses to start: `TAURIC_SERVICE_TOKEN is required` | The shared token was left blank in `services/tauric/.env`. | Copy `.env.example` to `.env` and set one long random value — the same one as in `.env.local`. |
| `401 Unauthorized` when testing the Python service directly | Wrong `X-Tauric-Token` header. | Use the exact same token as the Python `.env`. |
| `502 model not found` in the Python terminal | The NVIDIA model names in the settings are outdated or wrong. | Ask a technical helper to list the available models from NVIDIA and copy the exact ids. |
| Every cycle says `CANCELLED / ACCOUNT_STATE` | Alpaca keys are wrong, the account is blocked, or the API is unreachable. | Verify **paper** keys at `app.alpaca.markets/paper/dashboard/overview`. |
| Orders appear in the log but not in Alpaca | Dry run is on. | Expected. See Chapter 12 if you intend to change it. |
| `dry run` badge will not go away | The setting was changed in the wrong file, or the server was not restarted. | Change `AGENT_DRY_RUN=false` in `.env.local` (or the deployment settings) and restart. |
| `PARTIAL` after Kill Switch | Some position could not be closed or verified. | Log in to Alpaca paper and close it manually; then decide whether to Resume. |
| `Console unavailable` with a reference code | The page itself failed to render. | No order was placed by the error. Check Supabase connectivity and migrations, then press **retry**. The code is only a reference for server logs — it contains no secrets. |
| `○ polling` instead of `● live feed` | Realtime is not connected (usually because the public Supabase values are missing). | The **refresh** button still works. Add the public URL/anon key to enable live updates. |

---

## 16. Frequently asked questions

**Is my real money at risk?**
No. The app is wired only to Alpaca's paper (simulated) trading endpoint, and that is hardcoded. There is no setting — in the app, in the database, or in the AI's answer — that can switch it to a real-money account.

**Can the AI decide to buy a meme stock or put the whole $10 into one order?**
No. It can only suggest. The safety checker refuses anything outside the five ETFs, anything above 20% of buying power ($2.00 on a $10 account), anything below $1, and any sell of something it does not own. The refusal is written into the log.

**Can I change the 20% limit or add an ETF from the web page?**
No, deliberately. They live in a code file (`src/lib/config.ts`). Changing them requires editing code and reviewing it. This protects you from a misconfiguration or a manipulated AI answer.

**Why did nothing happen this cycle?**
Look at the log. Common, harmless answers: the AI said `HOLD` (`NO_OP`), the robot is halted, the market is closed (if that option is on), the AI's answer failed validation, or a risk rule refused it.

**Why has it never traded at all?**
Because no strategy has passed the quality gate yet, so `AGENT_EXPECTED_EDGE_PCT` is empty and the cost rule refuses every order. That is the correct state, not a fault. The most recent search tested **85 strategy variations across 5 ETFs**; 2 passed the gate, and both then lost to simply holding the ETF when finally shown the sealed-off holdout. Trading on them would have lost money. §5.8–§5.10 explain what the gate asks and how to read the result.

**If a strategy passes the gate, will it make money?**
No — passing means "not ruled out", not "proven". The two that passed in our own run both underperformed doing nothing afterwards. Passing earns a strategy a single look at the sealed-off history and, at most, a period of paper testing. It does not earn it capital.

**Does closing my browser stop the robot?**
No. The automatic schedule runs on the server. To stop it, use the Kill Switch. To stop it completely, also stop the server / pause the cron.

**Where is my admin password stored?**
Only in the memory of that browser tab. Not in a cookie, not in browser storage, not in the web address. It disappears when you close the tab. The server separately holds its own copy in a private settings file.

**Why do I have to paste the password every time?**
Because it is memory-only on purpose. Storing it would make it easier to steal.

**Can other people see my dashboard?**
Anyone who can open the page can read the log and balances. They **cannot** press the Kill Switch, resume, or run a cycle without the admin secret, and the database security rules block them from writing anything directly. For production use, add proper logins.

**Can I use it on my phone?**
The page works in a mobile browser, but it is designed as a desktop terminal. Pasting a long password is easier on a computer.

**How do I delete all history?**
A technical helper can clear the `trades` and `portfolio_snapshots` tables in Supabase. The `agent_control` row should stay (it is the on/off switch). This is not exposed in the UI on purpose.

**The AI's reason sounds confident. Should I trust it?**
No. Treat the rationale as a log of what the AI *said*, not as research or advice. The system deliberately does not let confidence influence order size — size comes only from the 20% risk budget.

**What is the difference between `HOLD` and `CANCELLED`?**
`HOLD` is a valid decision to do nothing (`NO_OP`). `CANCELLED` means the cycle was aborted by a gate (halt, validation, risk, timeout). Both result in no order.

**Why is the Kill Switch two clicks?**
Because it also closes every position. The extra click prevents an accidental tap from flattening the account.

**Do I need the research brain?**
No. It is an optional upgrade for people who want the AI team to read market news and reports before suggesting a decision. The default single-AI mode is simpler, faster and cheaper. Turning research mode off is one settings line (`LLM_MODE=openai`) and a restart.

**Will research mode use my graphics card or overheat my laptop?**
No. All the heavy AI work happens on NVIDIA's cloud computers (NIM). The second program on your machine only coordinates the conversation. A computer with 6 GB of graphics memory is fine.

**Does research mode change the safety rules?**
No. All ten rules in Chapter 5 are unchanged. The 20% cap, the five-ETF whitelist, the $1 minimum, the fresh-balance checks and the Kill Switch are enforced by the main program, not by the research program. The research team is only allowed to *suggest*. Even if that second program were completely taken over, the worst it could do is make a cycle get cancelled.

**Will research mode cost me money?**
NVIDIA NIM charges for AI usage. More analysts and more debate rounds mean more tokens and more cost. The default research settings are deliberately small (`market,news` analysts, one debate round). Your Alpaca account is still paper money either way.

**Why did the research team say "buy" but the app did nothing?**
Two common reasons: the rating is translated into a small fixed suggestion and then re-checked against a **fresh** balance, or the team returned `REVIEW` / an unexpected rating, which always becomes "do nothing". Also check `AGENT_DRY_RUN=true` — in rehearsal mode orders are only written to the log. See Chapter 19.4.

---

## 17. Printable quick-reference card

```
BEFORE YOU START
[ ] .env.local filled in      [ ] both SQL scripts applied
[ ] AGENT_DRY_RUN=true        [ ] admin secret pasted into the tab

TOP BAR BADGES
  dry run  = safe rehearsal     live paper = orders really sent (still pretend money)
  paper    = never real money   llm: ...   = which AI is answering
  llm: tauric = research brain ON (needs the second/Python program running)

EVERYDAY CHECK
  Status banner -> "Agent ARMED"
  Account       -> buying power, hard cap (20%), open positions
  Console       -> newest entries, any "!" reasons
  refresh       -> always safe

THE CHART
  bar        = one trading day     green = closed up      red = closed down
  thin line  = that day's high/low (the wick)
  blue line  = SMA 20 (fast)       orange line = SMA 60 (slow)
  blue crosses above orange = the system's buy signal
  green arrow = bought             red arrow = sold
  shaded strip = holdout (never used to decide)
  ticker buttons = VOO SPY QQQ DIA SCHD (the only 5 allowed)
  range buttons  = 3M 6M 1A 3A Todo (default 1A; a bar is always one day)
  redraw it -> run run_backtest.py, then press refresh

IS THE STRATEGY ANY GOOD? (five questions, all must be yes)
  1 made money on the part it was built on?
  2 made money on the part it had not seen?
  3 did not do much worse on the unseen part?
  4 fell less than HALF as much as just holding the ETF?
  5 traded at least twice?
  all yes -> still only "not ruled out". It has not been proven.

  tested 85 variations -> 2 passed -> both still lost to doing nothing.
  "passed" is the start of testing, not the end of it.

  rejected ideas are written to rejections.jsonl with the exact reason.
  every holdout reveal is written to holdout_audit.jsonl.

BUTTONS
  Run one cycle now   = one immediate decision
  Kill switch (2x)    = freeze + cancel orders + close positions
  Resume agent        = unfreeze (only when you are ready)
  show / hide         = reveal the typed password only

IF SOMETHING LOOKS WRONG
  1. Kill switch
  2. Read PARTIAL / FAILED warning; check Alpaca paper by hand
  3. Stop the server / cron if needed
  4. Fix, then Resume deliberately

GOLDEN RULES
  AI suggests. A separate safety checker acts.
  Max 20% ($2.00 on $10). Five ETFs only. Min $1. No shorting.
  If anything is uncertain, nothing happens.
  Research brain is optional and can NEVER change the rules above.
  Paper trading only. No real money. Not financial advice.
```

---

## 18. Final notes

- This is an **MVP / technology demonstration**, not a finished investment product.
- Keep `AGENT_DRY_RUN=true` until you have watched several cycles and understand the log.
- Keep your settings files and secrets private. Never paste them into a chat or commit them.
- If you are unsure about a message on screen, take a screenshot of the status banner and the newest log entries and ask a technical helper — do **not** disable safety settings to "make it work".
- Full technical detail: `docs/TECHNICAL_REFERENCE.md` (Chapter 17 is the research brain).
- Research-mode service runbook for a technical helper: `services/tauric/README.md`.

---

## 19. The optional research brain (advanced)

**You can skip this entire chapter.** The app is complete without it. Read it only if you (or a technical helper) want the AI to do real market research before suggesting a decision.

### 19.1 What it is, in one picture

Normally there is **one** program and **one** AI:

```
[ the app ] --- asks one AI ---> one suggestion ---> [ safety checker ] ---> maybe an order
```

With research mode on there are **two** programs, and the AI side becomes a **team**:

```
[ the app ] --- asks the team ---> [ Python "research office" ] ---> NVIDIA's cloud AI
      ^                                      |                        (all the heavy
      |                                      |                         thinking happens
      +-------- one suggestion --------------+                         THERE, not on
                                                                      your computer)
      |
      v
[ safety checker ] ---> maybe an order ---> [ Alpaca PAPER ] + [ log on screen ]
```

The important part: **the research office only ever sends back a suggestion.** The main app still does every safety check itself. Nothing about the buttons, the log, the Kill Switch or the 20% limit changes.

### 19.2 Why two programs, and why NVIDIA's cloud?

- The research framework (called **TradingAgents**) is written in **Python**. The app is written in **TypeScript**. Keeping them as two separate programs means we did not have to rewrite the app — the research office just becomes another way of answering the same question.
- That framework uses **several AI analysts at once**: one looks at prices, another at news, they debate, a manager makes the final call. Running even a small AI model locally would need far more memory than a 6 GB graphics card has. It would simply crash or freeze.
- So all the AI thinking is sent to **NVIDIA NIM**, an online service. Your computer only coordinates. **No large model is downloaded and your graphics card is not used.** You need an API key from `build.nvidia.com` (it starts with `nvapi-`).

### 19.3 What you need

| Item | Where it goes |
| --- | --- |
| Python 3.11 or newer | Installed on the same computer |
| An NVIDIA NIM API key | `services/tauric/.env` — **private to the Python program** |
| Two exact NVIDIA model names | `services/tauric/.env` (a technical helper can list the available ones) |
| One long random "shared token" | The **same value** in `services/tauric/.env` **and** `.env.local` |
| Two terminal windows | One for each program |

> **The NVIDIA key must never go into `.env` or `.env.local`.** Only the main app talks to Alpaca and Supabase, and only the research office talks to NVIDIA. Keeping the keys apart is deliberate.

### 19.4 What the research team actually decides

The team does **not** invent an order. It gives a **rating** (an opinion). A small fixed translation table turns that opinion into a suggested dollar amount. This table is written in code, not chosen by the AI:

| Team's rating | What the app is asked to do | On a $10 account |
| --- | --- | --- |
| `Buy` | Buy the full allowance | $2.00 |
| `Overweight` | Buy half the allowance | $1.00 |
| `Hold` | Do nothing | $0 |
| `Underweight` | Do nothing (this MVP cannot short) | $0 |
| `Sell` | Sell **only if the account already owns that ETF**, and never more than it owns | up to $2.00 |
| `REVIEW`, anything unexpected, or a suspicious answer | Do nothing | $0 |
| Anything that would be smaller than $1 | Do nothing | $0 |

The long written report the team produces is used **only** as the one-sentence "reason" you see in the log. No number, ticker or instruction is ever read from that text. **The dollar amount comes only from your real balance and the 20% rule.** Then the normal safety checker checks everything again against a fresh balance.

### 19.5 Turn it on: run BOTH programs

Ask a technical helper for the first-time setup; after that it is two commands.

**Once, in Terminal A (Python setup)**

```
python -m venv services/tauric/.venv
services/tauric/.venv/Scripts/python.exe -m pip install -r services/tauric/requirements.txt
cp services/tauric/.env.example services/tauric/.env
```

Then open `services/tauric/.env` and fill in:

- `TAURIC_SERVICE_TOKEN` — one long random password (generate it with `python -c "import secrets; print(secrets.token_urlsafe(32))"`).
- `NVIDIA_API_KEY` — your `nvapi-...` key.
- `NVIDIA_NIM_QUICK_MODEL` and `NVIDIA_NIM_DEEP_MODEL` — the exact model names your key can access (ask a helper to check NVIDIA's model list; both must support "tool calling").

**Every time — Terminal A, start the research office FIRST**

```
services/tauric/.venv/Scripts/python.exe -m uvicorn services.tauric.main:app --host 127.0.0.1 --port 8000
```

Success: open `http://127.0.0.1:8000/health` in a browser and you should see a short block of text with `"provider": "nvidia"` and `"ok": true`. It shows **no passwords and no account data**.

**Every time — Terminal B, start the main app**

Put these lines in `.env.local` (replacing the `LLM_MODE=...` line you had):

```
LLM_MODE=tauric
TAURIC_BASE_URL=http://127.0.0.1:8000
TAURIC_SERVICE_TOKEN=the-exact-same-long-password
TAURIC_RUN_TIMEOUT_SECONDS=900
```

Then:

```
npm run dev
```

Open `http://localhost:3000`. The top badge should say `llm: tauric`. Paste your admin secret and press **Run one cycle now**. Expect to wait **a few minutes** the first time. Keep `AGENT_DRY_RUN=true` — no order will be sent.

**Order matters:** Python first, then the app. If the research office is not running, cycles are simply cancelled and **no order is placed**. That is the safe, intended behaviour.

### 19.6 If something goes wrong

Work down this list:

1. **Is Terminal A still running?** If it closed, restart it.
2. **Does `http://127.0.0.1:8000/health` open?** If not, the Python program is not listening — check the terminal for a red error message.
3. **Does health say `"nvidiaKeyConfigured": false`?** The NVIDIA key is missing or blank in `services/tauric/.env`. Add it and restart Terminal A.
4. **Is the shared token identical in both files?** Copy and paste it — one extra space breaks it.
5. **Did you restart the app after editing `.env.local`?** Settings are read when the program starts.
6. **Did the cycle take longer than the deadline?** Ask a helper to raise `TAURIC_RUN_TIMEOUT_SECONDS` (use the same number in the Python `.env` and `.env.local`; the main app derives its own wait from it), or reduce `TAURIC_ANALYSTS` to `market`.
7. **Does the Python terminal say `model not found`?** The NVIDIA model names need updating to ids your key can actually see.
8. **Seeing `CANCELLED / REASONING` in the log?** That means the safety system worked: no guess was made, no order was sent. Fix the item above, then run one cycle again.
9. **In a hurry?** Press the Kill Switch if you are worried, or just switch back to the simple mode (19.7).

A technical helper will find the full troubleshooting table in `services/tauric/README.md` §7 and `docs/TECHNICAL_REFERENCE.md` §17.11.

### 19.7 Turn it off

1. In `.env.local`, change `LLM_MODE=tauric` back to `LLM_MODE=openai` (or `ollama` / `mock`).
2. Restart the app.
3. Close Terminal A (stop the Python program).

No code changes, no database changes, no lost history. The research-mode lines can stay in `.env.local` — they are simply ignored.

### 19.8 What does NOT change (read this twice)

- The **20% cap** ($2.00 on a $10 account), the **five ETFs**, the **$1 minimum**, and the **no short selling** rule.
- The **three checks** of the on/off switch in every cycle, and the **fresh balance** checks.
- The **Zod strict form** — if the research office sends anything extra or unusual, the cycle is thrown away.
- The **Kill Switch**. It does not need the Python program at all. It works even if research mode is broken.
- **Dry run** still means no orders are sent. **Paper** still means no real money, ever.
- Every decision and refusal is still written to the same log on the screen.

> The research office has no Alpaca keys, no database access and no way to place an order. Even if it were completely taken over, the worst outcome is a cancelled cycle.

### 19.9 Time, cost and privacy

- **Time:** seconds in normal mode; typically **minutes** in research mode. One analysis at a time — a second request while one is running is politely refused.
- **Cost:** NVIDIA NIM usage is billed. More analysts and more debate rounds cost more. The defaults are deliberately small.
- **Privacy:** the research office receives only the same sanitised account snapshot the single AI already receives (balance, positions, the five allowed tickers and the two policy numbers). It receives **no** broker password, **no** database key and **no** admin password. The NVIDIA key never leaves the Python process.
- **Not advice:** the research team's confident-sounding report is still just a log of what an AI said. The rules, not its confidence, decide the order size.
