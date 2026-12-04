# Autonomous Trading Agent

> **The LLM suggests. Code decides. If the evidence is missing, the agent does not trade.**

A paper-trading agent with a deterministic risk kernel, a strict trust boundary, a full audit trail, and a backtest harness honest enough to say **no**.

**Status:** research / demo · **Paper trading only** · **No validated edge** · **Not investment advice**

![The demo console: account, risk policy, measured prices and the decision log](docs/dashboard.png)

*The console in zero-credential demo mode. Every decision on screen is a dry run; the chart shows one of five independently measured backtests.*

---

## Why this exists

Most "AI trading bot" projects optimize the wrong thing: they make the model sound convincing. This one optimizes the thing that actually protects an account:

- the model **cannot** place, size, or enlarge an order;
- every decision passes a **pure, deterministic risk kernel**;
- every rejection is **logged with its reason**;
- the strategy is measured against **buy & hold**, on a **locked holdout**, with **real transaction costs**.

The result is a system that currently **refuses to trade** — because no strategy has been proven to beat its costs. That is not a bug. It is the product.

---

## The evidence

Same strategy, one locked holdout per ETF, six years of daily data, shared
transaction-cost model. Net returns:

| ETF | Holdout | Buy & hold | Difference | Quality gate |
| --- | --- | --- | --- | --- |
| VOO | +3.11% | +11.57% | −8.46 pp | FAILED |
| SPY | +3.07% | +11.62% | −8.55 pp | FAILED |
| QQQ | −0.95% | +10.45% | −11.40 pp | FAILED |
| DIA | −1.85% | +11.38% | −13.23 pp | FAILED |
| SCHD | +17.19% | +35.51% | −18.32 pp | FAILED |

**Five out of five underperform simply holding the ETF.** The quality gate fails
on every one, `declared_edge_per_trade` stays `null`, and R5 keeps rejecting every
order. The dashboard charts all five series from their own backtest run — not
from relabelled prices.

If you are looking for an AI trading bot that makes money, this is not one. If
you are looking for the control system that prevents an AI trading bot from
pretending it has an edge, keep reading.

---

## What it does

- ✅ Runs an autonomous decision cycle every 15 minutes (or on demand).
- ✅ Reads a **trusted** account snapshot from Alpaca Paper — never from the model.
- ✅ Asks an LLM (OpenAI, Ollama, mock, or a multi-agent Python service) for one decision.
- ✅ Validates the answer through a strict Zod contract — extra keys, chatty text, `NaN`, and string numbers are rejected.
- ✅ Applies hard risk rules R0–R5 on a **fresh** snapshot (TOCTOU-safe).
- ✅ Submits a fractional `notional` order to Alpaca **Paper** only when every gate passes.
- ✅ Logs every cycle, including HOLD, rejections, and cancellations, with the rationale.
- ✅ Provides a dashboard, a two-step kill switch with liquidation, and a candlestick chart of the backtest.
- ✅ Ships an honest backtest harness with a one-shot holdout and shared cost model.

## What it does **not** do

| It does not… | Why |
| --- | --- |
| ❌ Trade real money | `paper: true` is hardcoded; the adapter refuses a non-paper host |
| ❌ Guarantee returns | No edge has been measured; the backtest loses to buy & hold |
| ❌ Serve multiple users | One shared paper account, one control row (MVP scope) |
| ❌ Provide live intraday data in the core | Decisions are daily; the chart is daily candles from the backtest |
| ❌ Give financial advice | It is a software engineering artifact, not a recommendation |

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│ [1] REASONING — no broker, no credentials, no order type         │
│     OpenAI / Ollama / Mock / Tauric → raw JSON string (UNTRUSTED)│
└───────────────────────────────┬──────────────────────────────────┘
                                │ untrusted string
┌───────────────────────────────▼──────────────────────────────────┐
│ [2] TRUST BOUNDARY + RISK — pure, deterministic, no I/O          │
│     JSON.parse → Zod .strict() → R0..R5 → BrokerOrder            │
└───────────────────────────────┬──────────────────────────────────┘
                                │ BrokerOrder (typed ticker)
┌───────────────────────────────▼──────────────────────────────────┐
│ [3] EXECUTION — Alpaca PAPER, dry-run by default, idempotent     │
└───────────────────────────────┬──────────────────────────────────┘
                                │ receipt + audit
┌───────────────────────────────▼──────────────────────────────────┐
│ [4] CONTROL PLANE — Supabase, dashboard, kill switch             │
└──────────────────────────────────────────────────────────────────┘
```

**The only object that can cross from reasoning to execution is a `BrokerOrder` minted by `evaluateRisk()` after a successful `TradeDecisionSchema.safeParse`.** There is no second path.

### Ports and adapters

| Port | Offline adapter | Production adapter |
| --- | --- | --- |
| `ReasoningClient` | `MockReasoningClient` | `OpenAiReasoningClient`, `TauricReasoningClient` |
| `AccountStateProvider` | `StaticAccountState` | `AlpacaPaperAdapter` |
| `ControlPlane` | `EnvControlPlane` | `SupabaseControlPlane` |
| `AuditSink` | `ConsoleAuditSink` | `SupabaseAuditSink` |
| `BrokerGateway` | `SimulatedAlpacaPaperBroker` | `AlpacaPaperAdapter` |
| `LiquidationGateway` | — | `AlpacaPaperAdapter.liquidateAll()` |
| `MarketClock` | — | `AlpacaPaperAdapter.isMarketOpen()` |

---

## The six gates

| Gate | Check | Failure |
| --- | --- | --- |
| 0 | Kill switch | `CANCELLED / HALTED` |
| 1 | Trusted account snapshot | `CANCELLED / ACCOUNT_STATE` |
| 2 | Reasoning with timeout | `CANCELLED / REASONING` |
| 3 | `JSON.parse` + Zod `.strict()` | `CANCELLED / VALIDATION` |
| 4 | Risk on a **fresh** snapshot | `CANCELLED / RISK` |
| 5 | Kill switch immediately before the order | `CANCELLED / PRE_EXECUTION_HALT` |
| 6 | Execution | `EXECUTED` or `FAILED` |

No gate has an "approve on uncertainty" branch.

---

## Risk policy (compiled into code, not env or DB)

| Rule | Condition | Action |
| --- | --- | --- |
| **R0** | Buying power/equity missing, negative or non-finite; non-USD; halted | Reject |
| **R1** | Ticker outside `VOO, QQQ, SCHD, DIA, SPY` | Reject |
| **R2** | Notional > 20 % of buying power | Reject |
| **R3** | Notional < $1.00 | Reject |
| **R4** | Uncovered SELL, or SELL above held value | Reject |
| **R5** | Trade cannot pay for its own round-trip costs | Reject |

R5 uses a shared cost model: $0 commission, half-spread, slippage, SEC Section 31, FINRA TAF, CAT, and tick rounding. **`AGENT_EXPECTED_EDGE_PCT` must come from a measured source, never from the LLM.** Unset means every order is rejected — the correct state before a strategy is validated.

---

## Quick start

### Zero-credential demo (recommended first look)

You do **not** need Supabase, Alpaca or an LLM key to see the console:

```bash
npm install
npm run demo
```

`npm run demo` sets `DEMO_MODE=true` through Node instead of the shell, so the
same command works in PowerShell, cmd.exe, Git Bash, macOS and Linux. The first
start can take up to a minute while Next.js compiles.

Open <http://localhost:3000>. The dashboard renders eight sample decision cycles
(BUY, HOLD, whitelist rejection, cost-gate rejection, kill-switch cancellation,
invalid LLM output) from static, dry-run-only rows. The control plane is
disabled, because there is no account to control.

The **Demo sandbox** field at the top lets a visitor type a different fictional
equity (or click `$100`, `$1,000`, `$10,000`). Buying power, the 20% hard cap,
positions, all eight decisions and even the rejection text rescale to that
amount. It is presentation only: the same URL with `?capital=1000` renders the
same fixture, and no broker, database, LLM or risk rule is touched. Valid
values are `$10.12`–`$1,000,000`; invalid input falls back to the default.

### Full paper-trading setup

### Prerequisites

- Node.js **>= 20.9.0**
- A Supabase project (free tier is fine)
- An Alpaca **Paper** account
- Optional: Python **3.11+** for the multi-agent brain and the backtest

### 1. Install

```bash
npm install
```

### 2. Configure

```bash
cp .env.example .env.local
```

Fill in at minimum:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ALPACA_API_KEY_ID`
- `ALPACA_SECRET_KEY`
- `AGENT_ADMIN_SECRET` (a long random string)
- `CRON_SECRET` (for the scheduled route)

Keep `AGENT_DRY_RUN=true` until you have read the manual.

### 3. Create the database

Run the migrations in order in the Supabase SQL editor:

```
supabase/migrations/001_schema.sql
supabase/migrations/002_rls_realtime.sql
supabase/migrations/003_r5_cost_evidence.sql
```

Optional demo history:

```
supabase/seed.sql
```

### 4. Run

```bash
npm run dev
```

Open <http://localhost:3000>, paste the admin secret, and press **Run one cycle now**.

### 5. Verify

```bash
npm test                 # 106 TypeScript tests
npx tsc --noEmit         # 0 errors
npm run build            # production build
```

---

## Backtest

The harness answers one question: **does the strategy have an edge?** It can say no — and it does.

```bash
# one-time setup
python -m venv services/backtest/.venv
services/backtest/.venv/Scripts/python.exe -m pip install -r services/backtest/requirements.txt

# run
services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py --ticker VOO --years 6
```

Current result (VOO, 2020-12 → 2026-11):

| Slice | Strategy | Buy & hold | Excess |
| --- | ---: | ---: | ---: |
| Train | +18.85 % | +60.35 % | **−41.50 pp** |
| Validation | +11.40 % | +20.73 % | **−9.33 pp** |
| Holdout | +3.11 % | +11.57 % | **−8.46 pp** |

**Verdict: UNPROVEN.** The gate fails on the train–validation gap and the validation drawdown. `AGENT_EXPECTED_EDGE_PCT` stays unset. See [`services/backtest/RESULTS.md`](services/backtest/RESULTS.md).

What makes it honest:

- ✅ contiguous chronological split (60/20/20);
- ✅ one-shot holdout enforced in code (`HoldoutAlreadyUsedError`);
- ✅ next-bar execution (never the close that generated the signal);
- ✅ the **same** cost model as production, with a TS↔Python parity test;
- ✅ anti-look-ahead tests that attack the implementation.

---

## Optional: multi-agent research brain

`services/tauric/` is a separate FastAPI service that wraps [TradingAgents](https://github.com/TauricResearch/TradingAgents) and sends all inference to **NVIDIA NIM** (no local GPU). It returns a suggestion; the TypeScript gates remain the only authority.

```bash
python -m venv services/tauric/.venv
services/tauric/.venv/Scripts/python.exe -m pip install -r services/tauric/requirements.txt
python -m uvicorn services.tauric.main:app --host 127.0.0.1 --port 8000
```

Set `LLM_MODE=tauric` in `.env.local` and keep `TAURIC_SERVICE_TOKEN` identical in both `.env` files. See [`services/tauric/README.md`](services/tauric/README.md).

---

## Repository map

| Path | Purpose |
| --- | --- |
| `src/lib/` | Pure domain: config, money, Zod schema, risk middleware, cost model, ports |
| `src/adapters/` | Replaceable technology: OpenAI, Tauric, Alpaca, Supabase |
| `src/worker/` | The orchestrator (`runTradingCycle.ts`) |
| `src/server/` | Composition root |
| `src/app/` | Next.js routes and dashboard |
| `src/components/` | UI: dashboard, chart, primitives |
| `supabase/migrations/` | Schema, RLS, realtime, R5 evidence |
| `services/tauric/` | Python reasoning bridge (optional) |
| `services/backtest/` | Honest backtest harness |
| `docs/` | Technical reference, user manual, and the Spanish getting-started guide |

---

## Documentation

- [`docs/EMPIEZA_AQUI.md`](docs/EMPIEZA_AQUI.md) — guía en español para quien no programa ni opera en bolsa.
- [`docs/USER_MANUAL.md`](docs/USER_MANUAL.md) — plain-language operator guide.
- [`docs/TECHNICAL_REFERENCE.md`](docs/TECHNICAL_REFERENCE.md) — every function, endpoint, table, and env var.
- [`services/backtest/RESULTS.md`](services/backtest/RESULTS.md) — the honest backtest findings.

---

## License

Apache-2.0. See [`LICENSE`](LICENSE).

Third-party notes:

- **TradingAgents** is Apache-2.0.
- **yfinance** data is for research. It is **not** licensed for commercial redistribution; a commercial product needs a licensed market-data provider.
- `vectorbt` was evaluated and **not adopted** because of its Commons Clause restriction.

---

## Resumen en español

- ✅ Es un agente de **paper trading** con un kernel de riesgo determinista: el LLM propone, el código decide.
- ✅ Todas las decisiones se auditan; el kill switch detiene y liquida; el modo por defecto es *dry run*.
- ❌ **No genera ingresos ni promete rentabilidad.** El backtest honesto pierde contra comprar y mantener, y R5 rechaza toda orden sin un edge medido.
- ✅ Su valor real es la **infraestructura de seguridad, auditoría y medición**, no el retorno.
- 🔶 Para usarlo: `npm install`, llenar `.env.local`, aplicar las migraciones y `npm run dev`. Sin credenciales, el dashboard muestra el estado de configuración.

---

**Paper trading only. No real money. Not financial advice. Past performance does not guarantee future results.**
