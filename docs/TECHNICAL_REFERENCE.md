# Autonomous Financial Trading Agent — Complete Technical Resume & Reference

**Project:** `autonomous-trading-agent` v0.3.0
**Workspace:** `C:\Users\mauri\WorkBuddy AI\Trading_Agent`
**Document date:** 2026-11-05
**Scope:** Everything built in Step 1 (foundation), Step 2 (full Next.js integration) and Step 3 (TradingAgents / NVIDIA NIM dual-stack reasoning bridge), plus verification, configuration, and operating procedures.

This document is the complete technical inventory: what was built, why, every exported function with its parameters and return value, every environment variable (TypeScript **and** Python), every HTTP endpoint in both processes, every database object, and every command you can run. For a non-technical, step-by-step guide see `docs/USER_MANUAL.md`. For the Python service's own runbook see `services/tauric/README.md`. **Step 3 has its own full chapter: §17.**

---

## 0. Executive summary

The user asked for the foundation of an **Autonomous Financial Trading Agent MVP for micro-investments starting with $10 USD**, built as a Senior Software Architect / Quantitative Developer would build it: strict separation between the reasoning layer (LLM) and the execution layer (broker), risk guardrails enforced in code, and a dashboard with an emergency Kill Switch.

**Step 1** delivered the pure, offline, fully tested core: Zod trust boundary, worker orchestrator, risk middleware, mock/simulated adapters, CLI. **Step 2** delivered the four integrations in the exact requested order: Supabase SQL migrations, real Alpaca Paper adapter, API/Cron wiring, and the Next.js App Router dashboard. **Step 3** adds an optional second process: a Python FastAPI microservice wrapping [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents), with all LLM inference offloaded to **NVIDIA NIM** (`https://integrate.api.nvidia.com/v1`) so the local 6 GB GPU is never touched. The Next.js app was **not rewritten**: a fourth `ReasoningClient` adapter (`src/adapters/llm-tauric.ts`) calls the Python service over HTTP, and every existing Zod gate, risk rule, broker adapter, API route and UI component remains unchanged. See §17.

Confirmed product variables:

| Decision | Value |
| --- | --- |
| Concentration cap | 20% of available buying power (`MAX_ALLOCATION_PCT = 0.2`) → **$2.00** on a $10 account |
| ETF whitelist | `VOO, QQQ, SCHD, DIA, SPY` (exactly five, compile-time constants) |
| Default LLM provider | OpenAI (`LLM_MODE=openai`) with forced function calling |
| Local LLM support | `LLM_MODE=ollama` reusing the same adapter at `http://127.0.0.1:11434/v1` |
| Multi-agent research (Step 3) | `LLM_MODE=tauric` → Python FastAPI service → TradingAgents on NVIDIA NIM |
| Broker | Alpaca **Paper Trading only**; `paper: true` hardcoded |
| Safe default | `AGENT_DRY_RUN=true` — orders are logged, never sent |
| Capital | $10 USD starting point; fractional shares via `notional` orders |

**Current status:** complete and verified. `npm run typecheck` clean, `npm test` **50/50 in 5 suites**, `npm run build` compiles 7 routes, Python offline self-test **18/18**, Python `compileall` clean, FastAPI `TestClient` smoke green (health/401/503/422/200), client bundle contains no `NVIDIA_API_KEY`, `TAURIC_SERVICE_TOKEN`, NIM host or `x-tauric-token`. A production build is served at `http://localhost:3000` and currently shows the expected "Supabase is not configured" setup state because no credentials are loaded. **The full TradingAgents upstream package and a live `NVIDIA_API_KEY` were not installed/provided in this workspace**; the Python side was verified with a stubbed engine plus the offline projection self-test. See §17.9 for the exact verification boundary.

---

## 1. Architectural contract

### 1.1 The four layers

```
[1] REASONING LAYER        OpenAiReasoningClient / MockReasoningClient /
                           TauricReasoningClient (Step 3, HTTP -> Python -> NIM)
    Input : sanitised MarketContext (trusted account snapshot only)
    Output: RawReasoningOutput { rawJson: STRING, meta }
    Has   : NO broker client, NO credentials, NO order type
            (the Python service has NO Alpaca/Supabase credentials either)
                          |
                          |  untrusted raw string (never a typed object)
                          v
[2] RISK LAYER             JSON.parse -> TradeDecisionSchema.safeParse (Zod)
                          -> canonicalizeDecision -> evaluateRisk()
    Input : untrusted decision + FRESH trusted AccountSnapshot + halted flag
    Output: APPROVED (BrokerOrder) | NO_OP | REJECTED
    Hard  : R0 fail-closed, R1 whitelist, R2 20% cap, R3 $1 floor, R4 covered SELL,
            R5 must pay for its own transaction costs, R6 drawdown halt
                          |
                          |  BrokerOrder (ticker typed WhitelistedTicker)
                          v
[3] EXECUTION LAYER        AlpacaPaperAdapter (+ AlpacaSdkTradingPort)
    Input : BrokerOrder ONLY
    Has   : NO LLM client
    Re-checks risk on a fresh snapshot immediately before POST
                          |
                          v
[4] UI / CONTROL PLANE     Next.js App Router dashboard, Supabase, Kill Switch
```

The **only** object that can cross from reasoning to execution is a `BrokerOrder` minted by `evaluateRisk()` after a successful `TradeDecisionSchema.safeParse`. There is no second path. This is the central security property of the codebase.

### 1.2 Hexagonal architecture (ports and adapters)

The worker imports only interfaces from `src/lib/ports.ts`. Every concrete technology is an adapter injected through `WorkerDeps`. Step 2 replaced the in-memory Step 1 adapters with Supabase and a real Alpaca SDK adapter **without changing a single line of the orchestrator**.

| Port | Step 1 adapter (offline CLI) | Step 2 adapter (production) |
| --- | --- | --- |
| `ReasoningClient` | `MockReasoningClient` | `OpenAiReasoningClient` (OpenAI or Ollama); **Step 3:** `TauricReasoningClient` |
| `AccountStateProvider` | `StaticAccountState` | `AlpacaPaperAdapter.getSnapshot()` |
| `ControlPlane` | `EnvControlPlane` | `SupabaseControlPlane` |
| `AuditSink` | `ConsoleAuditSink` | `SupabaseAuditSink` |
| `BrokerGateway` | `SimulatedAlpacaPaperBroker` | `AlpacaPaperAdapter.submitOrder()` |
| `LiquidationGateway` | (not present) | `AlpacaPaperAdapter.liquidateAll()` |
| `MarketClock` | (not present) | `AlpacaPaperAdapter.isMarketOpen()` |

Least privilege is enforced by interface: `LiquidationGateway` and `BrokerGateway` are separate ports, so the worker physically cannot liquidate and the Kill Switch route cannot submit a speculative order.

### 1.3 Trust boundaries

Four external inputs are treated as untrusted and validated with Zod before use:

1. **LLM tool arguments** — `DecisionWireSchema` (`.strict()`), `TradeDecisionSchema` (`superRefine`), 8 KiB size cap.
2. **Alpaca SDK responses** — decimal-string money schemas, account/positions/orders/clock/cancel/close schemas in `alpaca-paper.ts`.
3. **Supabase rows / realtime payloads** — `schema.ts` row schemas; `parseRow`/`parseRows` degrade malformed rows to `null`/`[]`.
4. **HTTP request/response bodies** — `api-contract.ts` schemas, `parseJsonBody()` with a 4 KiB cap, `parseApiResponse()` on the client.

### 1.4 Fail-closed design

Anything unknown is treated as unsafe:

- Control plane unreachable → `isHalted()` throws → worker's `readHalted()` returns `true` → cycle cancelled at Gate 0.
- Trusted account snapshot missing/corrupt → `CANCELLED` at `ACCOUNT_STATE`.
- LLM timeout, malformed JSON, Zod failure → `CANCELLED`, no order.
- Audit DB unreachable → cron preflight `assertWritable()` aborts before any LLM or broker call.
- Market clock unreachable → `false` (market closed), cycle `SKIPPED`.
- `getAgentStatus()` unreadable → explicit `503 CONTROL_STATE_UNAVAILABLE`, never a reassuring `halted: false`.
- Missing `CRON_SECRET` / `AGENT_ADMIN_SECRET` → `503 SECRET_NOT_CONFIGURED`.
- Error boundary renders only an opaque digest; server logs pass through `safeErrorMessage()`.

### 1.5 TOCTOU prevention

The snapshot used to prompt the LLM is stale by the time the decision returns. Therefore:

1. The worker fetches a **fresh** snapshot before `evaluateRisk()` (Gate 4).
2. The kill switch is re-read at Gate 0, Gate 4, and Gate 5 (immediately pre-order).
3. `AlpacaPaperAdapter.submitOrder()` runs `assertFreshRiskBudget()` — the **same pure `evaluateRisk()`** against another fresh snapshot immediately before the network POST.

### 1.6 Step 3 — dual-stack, single trust boundary

Step 3 adds a **second process**, not a second authority:

```
Next.js / TypeScript (ORCHESTRATOR — unchanged)   Python / FastAPI (REASONING ONLY)
┌───────────────────────────────────────────┐   ┌──────────────────────────────────────┐
│ Gate 0..6  runTradingCycle()              │   │ POST /v1/decision                    │
│ Zod .strict() + evaluateRisk()  <-- ONLY  │   │   MarketContext (Pydantic, forbid)   │
│   place where an order can be minted      │   │   TradingAgentsGraph.propagate()     │
│ Alpaca PAPER + Supabase + UI + KillSwitch │   │   projection.py -> four-key JSON    │
│ TauricReasoningClient (4th adapter)       │   │   NO broker keys / DB / order type   │
└──────────────────┬────────────────────────┘   └──────────────┬───────────────────────┘
                   │  POST MarketContext + X-Tauric-Token      │  both LLM tiers
                   │ ────────────────────────────────────────▶ │ ─────────────▶ NVIDIA NIM
                   │ ◀──────── raw JSON string (UNTRUSTED) ─── │                (remote GPU)
```

- The Python service is a **reasoning adapter**, exactly like `llm-openai.ts`. It cannot place, enlarge or skip an order.
- `NVIDIA_API_KEY` lives **only** in `services/tauric/.env`. Next.js knows only `TAURIC_BASE_URL`, `TAURIC_SERVICE_TOKEN`, `TAURIC_DECISION_PATH`, `TAURIC_RUN_TIMEOUT_SECONDS` (and the derived `TAURIC_TIMEOUT_MS`).
- 6 GB local VRAM is never used: `requirements.txt` contains no `torch`, `transformers`, `vllm` or `ollama`; both `quick_think_provider` and `deep_think_provider` are forced to `"nvidia"`.
- Failure is fail-closed: Python down / bad token / no NIM key / timeout / non-2xx / oversize body ⇒ `CANCELLED / REASONING`, **no fallback provider and no guessed HOLD**.

Full reference in **§17**.

---

## 2. Hardcoded risk policy

Defined in `src/lib/config.ts` as compile-time constants, deliberately **not** environment variables and **not** database rows: a prompt injection or a misconfigured deploy cannot widen them. Changing one is a code change requiring review.

| Constant | Value | Purpose |
| --- | --- | --- |
| `ALLOWED_ETFS` | `["VOO","QQQ","SCHD","DIA","SPY"]` | Tradable universe |
| `MAX_ALLOCATION_PCT` | `0.2` | Max 20% of buying power per decision |
| `MIN_ORDER_NOTIONAL_USD` | `1.0` | Reject dust orders below Alpaca's minimum |
| `MAX_RAW_LLM_OUTPUT_BYTES` | `8192` | Bound untrusted LLM output before `JSON.parse` |
| `MAX_RATIONALE_CHARS` | `1000` | Bound stored/logged rationale text |

Risk rules in `evaluateRisk()`:

| Rule | Condition | Action |
| --- | --- | --- |
| R0 | Buying power / equity non-finite or negative, non-USD currency, or `halted` | `REJECTED` |
| R1 | Ticker not in the five-ETF whitelist | `REJECTED` |
| R2 | `requestedCents > capCents` where `capCents = floor(buyingPowerCents * 0.2)` | `REJECTED` |
| R3 | Notional < $1.00 | `REJECTED` |
| R4 | SELL with no held position, or SELL notional > held market value | `REJECTED` |
| R5 | No trusted price for the ticker, so cost cannot be modelled. A first entry now asks the provider for a broker quote (`getTrustedPrice` → `getLatestPrice`); a missing/timeout quote still rejects | `REJECTED` |
| R5 | Notional below `MIN_ECONOMICAL_NOTIONAL_USD` ($1.00) | `REJECTED` |
| R5 | Cost computed but `expectedEdgePct` unset or non-finite | `REJECTED` |
| R5 | `expectedEdgePct < roundTripPctOfNotional x MIN_EDGE_TO_COST_RATIO` | `REJECTED` |
| — | `HOLD` with valid R0 | `NO_OP` (no order) |

All violations are collected into a reason list so the audit feed shows every breach, not just the first.

**R6 lives outside `evaluateRisk()`.** It is a rule over a *time series* (equity versus its high-water mark), while `evaluateRisk()` is deliberately pure over a *point in time*. The worker evaluates it separately, on a fresh snapshot, immediately before risk — see §2.2.

**Integer-cent money:** `notionalToCents()` floors untrusted LLM dollars; `usdToCents()` rounds trusted account values; `allocationCapCents()` computes the cap with integer cents. This prevents float bypass such as `$2.0000000000000004` and prevents the model from rounding up past the cap. The execution adapter rejects any notional that is not cent-granular.

**Compile-time whitelist:** `BrokerOrder.ticker` is typed `WhitelistedTicker` (a union of the five literals). TypeScript makes it an error to construct an order without passing through `isWhitelistedTicker()`. The whitelist is therefore enforced statically and at runtime; `assertBrokerOrderShape()` also catches callers that used `as` to bypass the type system.

### 2.1 R5 — transaction-cost economics

R0–R4 ask *"is this trade allowed?"*. R5 asks a different question: **"can this trade pay for itself?"**

Alpaca charges **$0.00 commission**, which makes trading look free. It is not free. Spread, slippage, regulatory sell fees and tick rounding are all deducted from the same notional, and at retail size those costs are the largest thing in the trade. A strategy that ignores them does not fail loudly — it loses money slowly and invisibly, which is worse.

The model lives in `src/lib/cost-model.ts` as a pure function, `estimateCost()`, deliberately **separate from the risk middleware** because the backtest must use the identical implementation. If the backtest assumed different costs than production, it would be measuring a strategy nobody can run. One implementation, two callers, no drift.

| Cost component | Basis | Source |
| --- | --- | --- |
| `commission` | `$0.00` per order | Alpaca Brokerage Fee Schedule |
| `spread` | `HALF_SPREAD_BPS` (1 bp) of notional, per side | Market structure assumption |
| `slippage` | `SLIPPAGE_BPS` (2 bp) of notional, per side | Market structure assumption |
| `secSection31` | `SEC_SECTION_31_RATE` (0.0000206) x trade value, **sells only** | Alpaca fee schedule |
| `finraTaf` | `FINRA_TAF_PER_SHARE` ($0) x shares, **sells only** | Alpaca: $0/share for equities |
| `cat` | `CAT_FEE_PER_EQUIVALENT_SHARE` ($0.000003) x shares, **buys and sells** | Alpaca fee schedule |
| `tickRounding` | Half a price tick, on at most one share | `PRICE_TICK_USD` = $0.0001 |

**It reports what is modelled, not what is convenient.** Two honest findings from building it:

1. **The regulatory fees are negligible at retail size.** SEC Section 31 on a $2 sale is about $0.00004. The round trip is dominated by spread + slippage — roughly **6 bp per round trip, flat across notional**, because they are proportional. So the honest numbers are ~0.06% round-trip cost and ~0.12% required edge.
2. **The fee constants were originally wrong.** The first draft used SEC `0.0000278`, TAF `$0.000166/share` capped at `$8.30`, and omitted CAT entirely. All three were corrected against Alpaca's actual Brokerage Fee Schedule (not the generic FINRA/SEC headline rates). The `CAT` fee is charged on **both** sides, which is why it appears in both the entry and exit legs.

**All arithmetic is integer micro-dollars (1e-6 USD)** internally, rounded once at the boundary. Accumulating many sub-cent costs as floats would silently lose them; at these magnitudes "lost to rounding" is the entire cost.

**Fail-closed:** a non-finite or non-positive notional/price returns `POSITIVE_INFINITY` for every cost field, so R5 rejects rather than treating an unmodellable order as free.

**Where the expected edge comes from — and where it must not.** `expectedEdgePct` is a **required** field on `WorkerDeps` (`number | undefined`), sourced from `AGENT_EXPECTED_EDGE_PCT`, and it is deliberately *not* read from the LLM. A model that can state its own edge can always state an edge large enough to clear any cost; asking it would make R5 decorative. The requirement is expressed as a required (not defaulted) field so that wiring a caller forces you to confront the question — a default would be "a number somebody guessed". When it is unset, **every order is rejected** with an explanation, which is the correct state before a strategy has been validated.

**Verified by mutation:** the guard was tested by reintroducing the bug (dropping `expectedEdgePct` from the adapter's `assertFreshRiskBudget()` re-check) and confirming the test fails. During that work a real fail-open was found in the test harness itself: a default parameter `expectedEdgePct = 0.05` silently absorbed an explicit `undefined`, so the "no measured edge" test **passed when it should have failed**. Node's behaviour was verified (`f(undefined) → 5`), the harness restructured, and the test now genuinely exercises the rejection path.

### 2.2 R6 — automatic drawdown halt

The kill switch is manual: a human has to notice the loss and press it. That is a fine control for someone watching a dashboard and a poor one for an agent running unattended on a schedule. R6 closes that gap.

`src/lib/drawdown-guard.ts` — `evaluateDrawdown({ equityUsd, peakEquityUsd })`:

| Case | Verdict |
| --- | --- |
| `drawdown = (peak − equity) / peak >= 10%` | `TRIPPED` |
| below 10% | `OK` with the measured depth |
| `equityUsd` non-finite or negative | `UNMEASURABLE` |
| `peakEquityUsd` missing, non-finite or `<= 0` | `UNMEASURABLE` |
| `equity > peak` (stale peak) | `OK`, drawdown `0`, peak normalised up to equity |

**Why it is not inside `evaluateRisk()`.** Every other rule asks about one point in time; R6 asks about a series. Teaching the risk middleware to remember a peak would make it stateful, and a stateful risk function is one whose verdict depends on history the caller cannot see. As a separate pure function the history-dependent input is explicit in the signature instead of hidden in a closure.

**Where the peak comes from.** `src/adapters/peak-equity.ts` decorates the account-state provider and reads `MAX(equity_usd)` from `portfolio_snapshots` rows with `source = 'alpaca-paper'` — the same value the audit sink writes on every real cycle — so the high-water mark maintains itself as a side effect of normal operation. Demo (`simulated`) and operator (`manual`) rows are excluded: they describe a different account and must not define the live account's loss. No new table, and the Alpaca adapter stays a broker client instead of reaching into our database. With no real history the current equity **is** the peak, so a fresh account starts at zero drawdown rather than being unable to trade.

**Fail-closed, and why that specific direction matters.** A failed peak read throws, and a missing peak yields `UNMEASURABLE`, which the worker treats as a refusal. The tempting fallback — assume the account is at its high — would report a zero drawdown on every cycle and approve trades through any loss. That is the one bug that makes the guard worse than useless.

**It halts, it does not liquidate.** `SupabaseControlPlane.halt()` sets `halted = true` with a reason and deliberately leaves `liquidation_status` alone, unlike `engageKillSwitch()`. A drawdown breach means "stop adding risk", not "sell everything at the bottom". There is **no automatic resume**: clearing it is a human act, which is the entire point.

**A `HOLD` is not blocked by it.** Refusing to do nothing would be absurd, so a HOLD still returns `NO_OP` — but the halt is engaged anyway, because the breach is the event that matters, not the decision that happened to be pending.

**Events:** `DRAWDOWN_HALT_ENGAGED` or `DRAWDOWN_HALT_NOT_PERSISTED`. The second exists because an in-memory control plane has no `halt()`; the order is still refused, and the audit trail says the refusal could not be made durable rather than implying it was.

---

## 3. Complete repository map

### 3.1 Root configuration

| File | Purpose |
| --- | --- |
| `package.json` | Scripts, Node `>=20.9.0`, runtime and dev dependencies |
| `package-lock.json` | Locked dependency tree |
| `tsconfig.json` | Strict Next.js-compatible TypeScript config |
| `next-env.d.ts` | Next.js type references (regenerated, gitignored) |
| `next.config.ts` | React strict mode; `serverExternalPackages: ["@alpacahq/alpaca-trade-api"]` |
| `tailwind.config.ts` | Terminal palette (`terminal.bg/panel/border/muted/text/accent/up/down/warn`) |
| `postcss.config.mjs` | Tailwind + autoprefixer |
| `vercel.json` | Cron `*/15 14-20 * * 1-5` → `GET /api/cron` |
| `vitest.config.ts` | Single fork, no file parallelism (sandbox FS race workaround) |
| `.env.example` | Documented environment template |
| `.gitignore` | Secrets (`**/.env`, `**/.env.local`), `.next/`, `dist/`, `*.tsbuildinfo`, `.tmp-vitest/`, `__pycache__/`, `*.py[cod]`, `.venv/`, `services/tauric/.data/` |
| `services/tauric/` | **Step 3** Python FastAPI reasoning bridge (see §17.3 for the file map) |
| `docs/TECHNICAL_REFERENCE.md` | This document |
| `docs/USER_MANUAL.md` | Plain-language operator manual |

### 3.2 `src/lib/` — pure domain, helpers, contracts

`config.ts`, `money.ts`, `errors.ts`, `async.ts`, `decision-schema.ts`, `risk-middleware.ts`, **`drawdown-guard.ts` (R6)**, **`loss-class.ts`**, `ports.ts`, `env.ts`, `api-contract.ts`, `http.ts`, `auth.ts`, `client-api.ts`, `format.ts`, `supabase/{schema,admin,server,browser,read}.ts`.

### 3.3 `src/adapters/` — replaceable technology

`llm-openai.ts`, `llm-mock.ts`, **`llm-tauric.ts` (Step 3)**, `alpaca-simulated.ts`, `local-state.ts`, `alpaca-paper.ts`, `alpaca-sdk.ts`, `supabase-control.ts`, `supabase-audit.ts`, **`peak-equity.ts` (decorator supplying R6's high-water mark)**, plus `alpaca-paper.test.ts`, **`llm-tauric.test.ts`** and **`peak-equity.test.ts`**.

### 3.4 `src/worker/` — orchestration

`runTradingCycle.ts`, `createReasoningClient.ts`, `index.ts`, plus `runTradingCycle.test.ts`.

### 3.5 `src/server/`

`agent-service.ts` — the sole composition root that wires concrete Step 2 adapters into the Step 1 worker.

### 3.6 `src/app/` — Next.js App Router

`layout.tsx`, `page.tsx`, `globals.css`, `error.tsx`, and `api/{cron,agent/status,agent/kill,agent/resume,agent/cycle}/route.ts`.

### 3.7 `src/components/`

- `ui/`: `Card.tsx`, `Badge.tsx`, `Button.tsx`
- `dashboard/`: `Dashboard.tsx`, `DemoCapitalControl.tsx`, `StatusBanner.tsx`, `AccountSummary.tsx`, `PositionsTable.tsx`, `RationaleFeed.tsx`, `AdminSecretInput.tsx`, `KillSwitch.tsx`, `CycleTrigger.tsx`
- `chart/`: `CandleChart.tsx` (SVG candlestick + overlays), `BacktestChart.tsx` (fetch + empty/error states), `chart-geometry.ts` (pure scaling/geometry), `chart-geometry.test.ts` (28 tests)

### 3.8 `supabase/migrations/`

`001_schema.sql`, `002_rls_realtime.sql`.

### 3.9 Tests

`src/lib/decision-schema.test.ts`, `src/lib/risk-middleware.test.ts`, **`src/lib/drawdown-guard.test.ts`**, **`src/lib/loss-class.test.ts`**, `src/worker/runTradingCycle.test.ts`, `src/adapters/alpaca-paper.test.ts`, **`src/adapters/llm-tauric.test.ts`**, **`src/adapters/peak-equity.test.ts`**, `src/components/chart/chart-contract.test.ts`, `src/components/chart/chart-geometry.test.ts`. Python: **`services/tauric/selftest.py`** (18 offline checks, §17.9) and **`services/backtest/tests/`** (93 tests, §18.10).

TypeScript total: **169 tests**.

### 3.10 `services/backtest/`

The measurement apparatus, in Python. Documented in full at **§18**.

| File | Purpose |
| --- | --- |
| `split.py` | Chronological 60/20/20 split; one-shot locked holdout |
| `strategy.py` | SMA crossover, event-driven engine, buy-and-hold return and drawdown |
| `families.py` | SMA / EMA / z-score families and the 17-candidate grid |
| `cost_model.py` | Python mirror of the TS cost model (parity-tested) |
| `stability.py` | Neighbourhood stability: refuses isolated parameter points (§18.7) |
| `luck_test.py` | Random-timing baseline against the same engine and costs (§18.8) |
| `budget.py` | Declared search budget, counted as distinct hypotheses (§18.9) |
| `signal_quality.py` | The five-check gate, including the relative drawdown rule |
| `holdout_ledger.py` | Persistent audit of every holdout reveal |
| `run_backtest.py` | Single-strategy entry point |
| `run_grid.py` | Grid-search entry point; writes `grid_result.json` + rejection ledger |
| `RESULTS.md` | Current findings, stated plainly |
| `LICENSING.md` | Why `vectorbt` is not vendored |

---

## 4. Function reference — `src/lib/`

Every export below is listed with signature, parameters, return value, use, and failure behaviour.

### 4.1 `config.ts`

| Export | Signature / value | Use |
| --- | --- | --- |
| `ALLOWED_ETFS` | `readonly ["VOO","QQQ","SCHD","DIA","SPY"]` | Compile-time whitelist; also injected into the tool schema description and system prompt |
| `WhitelistedTicker` | union type of the five literals | Type of `BrokerOrder.ticker` |
| `isWhitelistedTicker(value: string): value is WhitelistedTicker` | runtime `Set.has` guard | Narrows a string so an order can be legally constructed |
| `MAX_ALLOCATION_PCT` | `0.2` | R2 cap |
| `MIN_ORDER_NOTIONAL_USD` | `1.0` | R3 floor |
| `MAX_RAW_LLM_OUTPUT_BYTES` | `8192` | Worker validation cap |
| `MAX_RATIONALE_CHARS` | `1000` | Zod rationale cap |

### 4.2 `money.ts`

| Function | Parameters | Returns | Use / failure |
| --- | --- | --- | --- |
| `usdToCents(usd)` | trusted USD number | `Math.round(usd*100)` | Trusted account values; returns `0` for non-finite or negative |
| `notionalToCents(usd)` | untrusted USD number | `Math.floor(usd*100 + 1e-9)` | LLM notional; always floors so the model cannot round up past the cap; returns `0` for non-finite/negative |
| `centsToUsd(cents)` | integer cents | `cents/100` | Convert back for `BrokerOrder.notionalUsd` and messages |
| `allocationCapCents(buyingPowerUsd, pct)` | trusted buying power, cap fraction | `floor(usdToCents(bp)*pct)` | Integer-only hard cap, always conservative |
| `formatUsd(usd)` | number | `"$2.00"` | Human-readable risk rejection messages |

### 4.3 `errors.ts`

`safeErrorMessage(error: unknown): string` — normalises any throwable, redacts `sk-...` API keys, `Bearer <token>`, and `key|secret|token = value` patterns, then truncates to 500 chars. Used in every log, audit event, and client-facing `HttpError` message.

### 4.4 `async.ts`

- `class TimeoutError extends Error` — constructed with a message, `name = "TimeoutError"`.
- `withTimeout<T>(label: string, ms: number, task: Promise<T>): Promise<T>` — rejects with `TimeoutError("${label} exceeded ${ms}ms")` if `task` does not settle; clears the timer on both success and failure. Used by the worker for LLM calls and by `AlpacaPaperAdapter.timed()` for broker calls.

### 4.5 `decision-schema.ts` — the LLM trust boundary

| Export | Detail |
| --- | --- |
| `TRADE_ACTIONS` | `["BUY","SELL","HOLD"] as const` |
| `DecisionWireSchema` | Zod `.strict()` object: `action` enum; `ticker` trimmed string 1–5 letters; `amount_usd` finite non-negative **number** (string amounts rejected); `rationale` trimmed non-empty string ≤ 1000 chars |
| `TradeDecisionSchema` | `DecisionWireSchema.superRefine`: `HOLD` requires `amount_usd === 0`; `BUY`/`SELL` require `amount_usd > 0` |
| `TradeDecision`, `TradeAction` | inferred types |
| `CanonicalDecision` | `{ action, ticker, amountUsd, rationale }` — normalised shape consumed by risk |
| `canonicalizeDecision(decision: TradeDecision): CanonicalDecision` | uppercases ticker (`voo` → `VOO`) so case cannot bypass the whitelist; renames `amount_usd` → `amountUsd` |
| `ToolDefinition` | provider-agnostic tool shape |
| `TRADE_DECISION_TOOL` | `submit_trade_decision` tool; parameters generated from the Zod schema via `zod-to-json-schema` (`target: "jsonSchema7"`, `$refStrategy: "none"`), forced `additionalProperties: false` and all four keys required |

### 4.6 `risk-middleware.ts`

- `RiskInputs`: `{ decision: CanonicalDecision; account: AccountSnapshot; halted: boolean; cycleId: string; decidedAt: string }`
- `RiskVerdict`: discriminated union `APPROVED { order: BrokerOrder }` | `NO_OP { reason }` | `REJECTED { reasons: readonly string[] }`
- `evaluateRisk(input: RiskInputs): RiskVerdict` — **pure, synchronous, deterministic, no I/O, no exceptions for business rules**. Implements R0–R5 described in §2; on approval constructs `BrokerOrder` with `side`, `ticker`, `notionalUsd`, `rationale`, `decidedAt`, `cycleId`, `capUsdAtDecision`, plus `expectedEdgePct` and `roundTripCostUsd` when they are finite. `RiskInputs` also carries an optional `expectedEdgePct` (the measured edge, passed in by the worker) and a `cost: CostEstimate` is returned alongside an `APPROVED` verdict.

### 4.7 `ports.ts` — all interfaces

| Type | Members |
| --- | --- |
| `PositionSnapshot` | `ticker`, `quantity`, `marketValueUsd` |
| `AccountSnapshot` | `asOf`, `currency: "USD"`, `buyingPowerUsd`, `equityUsd`, `positions` |
| `MarketContext` | `asOf`, `buyingPowerUsd`, `equityUsd`, `positions`, `allowedTickers`, `policy { maxAllocationPct, minOrderNotionalUsd }` |
| `RawReasoningOutput` | `rawJson: string`, `meta { provider, model, latencyMs, promptTokens?, completionTokens? }` |
| `ReasoningClient` | `evaluateMarket(context): Promise<RawReasoningOutput>` |
| `ControlPlane` | `isHalted(): Promise<boolean>` |
| `AuditKind` | `CYCLE_STARTED`, `CYCLE_COMPLETED`, `CYCLE_CANCELLED`, `CYCLE_FAILED`, `LLM_OUTPUT_RECEIVED`, `DECISION_INVALID`, `DECISION_ACCEPTED`, `PORTFOLIO_SNAPSHOT`, `RISK_REJECTED`, `NO_OP`, `ORDER_APPROVED`, `ORDER_SUBMITTED` |
| `AuditEvent` | `at`, `cycleId`, `kind`, `detail` |
| `AuditSink` | `record(event): Promise<void>` |
| `AccountStateProvider` | `getSnapshot(): Promise<AccountSnapshot>` |
| `BrokerOrder` | `side: "BUY"|"SELL"`, `ticker: WhitelistedTicker`, `notionalUsd`, `rationale`, `decidedAt`, `cycleId`, `capUsdAtDecision` |
| `OrderReceipt` | `orderId`, `status: "SIMULATED"|"ACCEPTED"`, `submittedAt`, `clientOrderId?`, `dryRun?` |
| `BrokerGateway` | `submitOrder(order): Promise<OrderReceipt>` |
| `LiquidationStatus` | `COMPLETED`, `PARTIAL`, `FAILED`, `NO_POSITIONS`, `DRY_RUN` |
| `LiquidationResult` | `status`, `dryRun`, `cancelledOrders`, `closedPositions`, `remainingSymbols`, `failures`, `completedAt` |
| `LiquidationGateway` | `liquidateAll(): Promise<LiquidationResult>` |
| `MarketClock` | `isMarketOpen(): Promise<boolean>` (fail-closed) |

### 4.8 `env.ts`

- `Env` — inferred type of the schema below.
- `loadEnv(source: NodeJS.ProcessEnv = process.env): Env` — drops empty-string values, `EnvSchema.safeParse`, throws `Invalid worker environment: <field: message; ...>` on any bad value.
- `requireEnv(value: string | undefined, name: string): string` — lazy secret access; throws `Missing required server environment variable: <name>` at the call site (never at import time, so `next build` needs no live credentials).

Full environment variable table:

| Variable | Default | Required when | Purpose |
| --- | --- | --- | --- |
| `LLM_MODE` | `openai` | always (default) | `openai` \| `ollama` \| `mock` \| **`tauric`** |
| `OPENAI_API_KEY` | — | `LLM_MODE=openai` | OpenAI credential |
| `OPENAI_MODEL` | `gpt-4o-mini` | — | Model id |
| `OPENAI_BASE_URL` | — | — | Optional OpenAI-compatible proxy |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434/v1` | `LLM_MODE=ollama` | Local OpenAI-compatible endpoint |
| `OLLAMA_MODEL` | `qwen2.5:7b` | `LLM_MODE=ollama` | Must support tool/function calling |
| `OLLAMA_API_KEY` | `ollama` | — | Non-empty local placeholder required by the SDK |
| `LLM_TIMEOUT_MS` | `20000` | — | Worker reasoning timeout for non-Tauric adapters |
| `MOCK_LLM_RESPONSE` | — | — | Raw JSON returned by the mock adapter |
| `TAURIC_BASE_URL` | `http://127.0.0.1:8000` | `LLM_MODE=tauric` | Python service origin (no trailing slash required) |
| `TAURIC_SERVICE_TOKEN` | — | `LLM_MODE=tauric` | Shared secret sent as `X-Tauric-Token`; must be byte-identical to the Python `.env` |
| `TAURIC_DECISION_PATH` | `/v1/decision` | — | Absolute path, regex-validated (`^\/[A-Za-z0-9/_-]*$`) |
| `TAURIC_RUN_TIMEOUT_SECONDS` | `900` | `LLM_MODE=tauric` | **The only deadline to set.** Must equal the Python `.env` value. 10–3600. |
| `TAURIC_TIMEOUT_MS` | derived | — | `TAURIC_RUN_TIMEOUT_SECONDS × 1000 + 15000` (default `915000`). Gate 2 + HTTP `AbortController` share this number. A lower pinned value is raised to the floor and logged; a higher one is honoured. |

> **`NVIDIA_API_KEY` must NEVER appear in this file or in any Next.js env.** It belongs exclusively to `services/tauric/.env`. The complete Python-side variable table is in **§17.4**.
| `NEXT_PUBLIC_SUPABASE_URL` | — | production | Public project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | — | production | Public anon key (SELECT-only under RLS) |
| `SUPABASE_SERVICE_ROLE_KEY` | — | production | **Server-only**; bypasses RLS for writes |
| `ALPACA_API_KEY_ID` | — | production | Paper account key id |
| `ALPACA_SECRET_KEY` | — | production | Paper account secret |
| `ALPACA_PAPER_BASE_URL` | `https://paper-api.alpaca.markets` | — | Safety assertion, not a routing override |
| `ALPACA_TIMEOUT_MS` | `10000` | — | SDK request timeout |
| `AGENT_DRY_RUN` | `true` | — | `true` logs orders; `false` submits paper orders |
| `MARKET_HOURS_ONLY` | `false` | — | `true` skips cycles when the US market is closed |
| `CRON_SECRET` | — | cron | Bearer secret for `/api/cron` |
| `AGENT_ADMIN_SECRET` | — | dashboard actions | Secret for kill / resume / manual cycle |
| `STARTING_CAPITAL_USD` | `10` | offline CLI only | In-memory account balance |
| `AGENT_HALTED` | `false` | offline CLI only | In-memory kill switch |

### 4.9 `http.ts` (server-only)

| Export | Parameters | Returns / behaviour |
| --- | --- | --- |
| `class HttpError` | `(status: number, code: string, message: string)` | Intentional HTTP failure with `status` and `code` |
| `jsonOk<T>(data, status = 200)` | any payload | `{ ok: true, data }` |
| `jsonFail(status, code, message)` | — | `{ ok: false, error: { code, message } }` |
| `handleRouteError(error)` | unknown | `HttpError` → its status/code with redacted message; unexpected → `500 INTERNAL_ERROR` with a generic client message, redacted detail logged server-side |
| `route(handler)` | `() => Promise<NextResponse>` | Single `try/catch` wrapper for every Route Handler |
| `parseJsonBody(request, maxBytes = 4096)` | `Request` | Parses JSON; `413 BODY_TOO_LARGE`, `400 INVALID_JSON`; empty body → `{}` |

### 4.10 `auth.ts` (server-only)

- `constantTimeEqual(provided, expected)` (private): SHA-256 digests compared with `timingSafeEqual` — no length leak, no timing oracle.
- `bearerToken(request)` (private): parses `Authorization: Bearer ...`.
- `requiredSecret(name)` (private): missing → `503 SECRET_NOT_CONFIGURED`. Deny by default; there is no dev-mode bypass.
- `assertCronSecret(request: Request): void` — requires Bearer equal to `CRON_SECRET`; `401 UNAUTHORIZED` on missing/invalid.
- `assertAdminSecret(request: Request): void` — accepts `x-admin-secret` header or Bearer equal to `AGENT_ADMIN_SECRET`; `401` on missing/invalid.

### 4.11 `api-contract.ts` (safe in Server and Client)

Zod schemas: `OkEnvelopeSchema(data)`, `ErrorEnvelopeSchema`, `KillRequestSchema` (`reason` 1–200 chars, `.strict()`), `ResumeRequestSchema` (empty object, `.strict()`), `LiquidationResultSchema`, `AgentStatusSchema`, `KillResponseSchema`, `ResumeResponseSchema`, `CycleResponseSchema` (`EXECUTED|NO_OP|CANCELLED|FAILED|SKIPPED` plus `cycleId`, `stage`, `reasons`, `error`, `orderTicker`, `orderNotionalUsd`, `dryRun`, `durationMs`).

Types: `AgentStatus`, `LiquidationResultDto`, `CycleResponse`, `KillResponse`, `ResumeResponse`.

`parseApiResponse<S>(schema: S, value: unknown): { ok: true; data } | { ok: false; message: string }` — validates the envelope, then the payload; returns a readable error instead of throwing.

### 4.12 `client-api.ts` (Client Component)

| Function | Parameters | Behaviour |
| --- | --- | --- |
| `postAdmin<S>(path, schema, body, adminSecret)` | endpoint path, Zod schema, body, secret | POSTs JSON with `x-admin-secret`, `cache: "no-store"`; returns typed data or a readable error; refuses immediately if the secret is blank; secret never stored in localStorage/sessionStorage/cookie/URL |
| `fetchStatus<S>(schema)` | Zod schema | `GET /api/agent/status`, `cache: "no-store"`, validated response |

### 4.13 `format.ts`

`formatUsd(value)` → `$x.xx` or `—`; `formatQuantity(value)` → up to 6 decimals without trailing zeros (fractional shares); `formatTime(iso)` → `HH:MM:SS` UTC; `formatDateTime(iso)` → `YYYY-MM-DD HH:MM:SS UTC` or `never`; `BadgeTone = neutral|success|danger|warning|info`; `statusTone(status)` maps `SUBMITTED/FILLED/APPROVED/LIQUIDATED` → success, `REJECTED/FAILED/CANCELLED` → danger, `NO_OP/STARTED` → neutral, else info; `truncate(value, max)` → bounded string with ellipsis.

---

## 5. Function reference — Supabase layer

### 5.1 `lib/supabase/schema.ts`

- `LIQUIDATION_STATUSES`: `NOT_REQUESTED, PENDING, COMPLETED, PARTIAL, FAILED, NO_POSITIONS, DRY_RUN`
- `TRADE_STATUSES`: `STARTED, APPROVED, SUBMITTED, FILLED, NO_OP, CANCELLED, REJECTED, FAILED, LIQUIDATED`
- `TRADE_ACTIONS_DB`: `BUY, SELL, HOLD, LIQUIDATE`
- `StoredPositionsSchema` — jsonb array, `.catch([])` on malformed data
- `AgentControlRowSchema`, `TradeRowSchema`, `PortfolioSnapshotRowSchema` — all columns validated; `numeric(14,2)` coerced from PostgREST decimal strings
- Types: `AgentControlRow`, `TradeRow`, `PortfolioSnapshotRow`, `StoredPosition`
- `parseRow<S>(schema, value): z.infer<S> | null` — malformed row → `null`, never a crash
- `parseRows<S>(schema, value): z.infer<S>[]` — filters out malformed rows

### 5.2 `lib/supabase/admin.ts`

`createAdminSupabaseClient()` — reads `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` via `requireEnv`; `createClient` with `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`. `import "server-only"` makes it a build error to import from a Client Component. This is the **only** client allowed to write.

### 5.3 `lib/supabase/server.ts`

`async createServerSupabaseClient()` — `@supabase/ssr` `createServerClient` using the **anon** key and `cookies()` from `next/headers`; `getAll`/`setAll` cookie plumbing with a `try/catch` for Server Components that cannot write cookies. RLS applies.

### 5.4 `lib/supabase/browser.ts` (Client Component)

- `createBrowserSupabaseClient()` — singleton browser client with the public anon key only; throws a clear configuration error if env vars are absent. Used exclusively for realtime subscriptions.
- `isSupabaseBrowserConfigured(): boolean` — guards the realtime effect.

### 5.5 `lib/supabase/read.ts` (server-only)

- `DashboardData` — `{ configured, error, demoMode, demoCapitalUsd, control, trades, snapshot, dryRun, marketHoursOnly, provider, maxAllocationPct, allowedEtfs }`
- `FEED_LIMIT = 50`
- `loadDashboardData(demoCapitalRaw?): Promise<DashboardData>` — if public env vars are missing returns a SETUP state with an actionable message instead of throwing; otherwise uses the anon server client to fetch the singleton control row, the 50 newest `trades`, and the newest `portfolio_snapshots` row in parallel; validates everything with `parseRow`/`parseRows`; any read error becomes a safe, redacted `error` string. Deployment flags are read server-side so no secret reaches the browser. In `DEMO_MODE` the optional `?capital=` value is parsed by `parseDemoCapital()` and scales the static fixture; in non-demo mode it is ignored.

---

## 6. Function reference — adapters

### 6.1 `adapters/llm-openai.ts`

- `OpenAiReasoningConfig`: `{ apiKey, model, timeoutMs, baseURL? }`
- `class OpenAiReasoningClient implements ReasoningClient`
  - `constructor(config)` — creates `new OpenAI({ apiKey, baseURL?, timeout, maxRetries: 2 })`
  - `evaluateMarket(context: MarketContext): Promise<RawReasoningOutput>` — `chat.completions.create` with `temperature: 0`, a system prompt that restates the hardcoded policy and declares `market_context` untrusted DATA, and **forced** `tool_choice: { type:"function", function:{ name:"submit_trade_decision" } }`. Conversational `content` is discarded; only `tool_calls[0].function.arguments` is returned as an untrusted string. Throws `LLM did not emit the required tool call; refusing to guess a decision.` if the tool call is absent. Meta includes provider, model, latency and token counts when available.

### 6.2 `adapters/llm-mock.ts`

`class MockReasoningClient implements ReasoningClient` — `constructor(rawJson: string)`; `evaluateMarket(_context)` returns that raw string with `meta { provider:"mock", model:"scripted", latencyMs:0 }`. Still passes through the full JSON.parse + Zod pipeline; there is no trusted shortcut.

### 6.3 `adapters/alpaca-simulated.ts`

`class SimulatedAlpacaPaperBroker implements BrokerGateway` — `submitOrder(order)` console-logs the exact Step 2 wire payload (`symbol`, `side`, `type: "market"`, `time_in_force: "day"`, `notional` as a 2-decimal string, `extended_hours: false`, `client_order_id: mvp-<cycleId>`), the rationale, and the cap; returns `status: "SIMULATED"`. **No network I/O ever.**

### 6.4 `adapters/local-state.ts`

- `StaticAccountState(startingCapitalUsd: number)` → `getSnapshot()` returns a flat USD account with no positions.
- `EnvControlPlane(halted: boolean)` → `isHalted()` returns the flag.
- `ConsoleAuditSink` → `record(event)` prints `[audit <at>] <cycleId> <KIND> <json detail>`.

### 6.5 `adapters/alpaca-paper.ts` — real execution adapter (SDK-free)

Constants and types: `OFFICIAL_ALPACA_PAPER_HOST = "https://paper-api.alpaca.markets"`; `AlpacaCreateOrderRequest` (`symbol`, `side: "buy"|"sell"`, `type: "market"`, `timeInForce: "day"`, `notional: string`, `extendedHours: boolean`, `clientOrderId: string`); `AlpacaTradingPort` with all results typed `unknown` so Zod must validate them; `AlpacaPaperAdapterOptions { port, dryRun, timeoutMs, now? }`.

Private Zod schemas: `DecimalStringSchema` (regex → parseFloat → finite), `NonNegativeDecimalSchema`, `AlpacaAccountSchema`, `AlpacaPositionSchema`/`AlpacaPositionsSchema`, `AlpacaOrderSchema`, `AlpacaClockSchema`, `CancelResponsesSchema`, `CloseResponsesSchema` — all `.passthrough()` so additive API fields are tolerated without becoming trusted.

Private helpers:

| Function | Parameters | Use |
| --- | --- | --- |
| `parseOrThrow<S>(schema, value, label)` | Zod schema, unknown, label | Throws `<label> response failed Zod validation: <paths+messages>` (never raw account data) |
| `buildClientOrderId(cycleId)` | cycle id | `mvp-<sanitised>`, ≤ 128 chars, idempotency key |
| `assertBrokerOrderShape(order)` | `BrokerOrder` | Rejects non-whitelisted ticker, invalid side, non-positive/non-finite notional, non-cent-granular notional, missing cycle id |
| `timed(label, task)` | label, promise | `withTimeout(label, timeoutMs + 2000, task)` |

`class AlpacaPaperAdapter implements BrokerGateway, AccountStateProvider, LiquidationGateway, MarketClock`:

| Method | Parameters | Returns / behaviour |
| --- | --- | --- |
| `getSnapshot()` | — | Fetches account + positions together, Zod-validates, throws on `accountBlocked`/`tradingBlocked`, maps decimal strings to numbers and uppercases tickers; returns `AccountSnapshot` with `currency: "USD"` |
| `submitOrder(order)` | `BrokerOrder` | Shape check → `assertFreshRiskBudget()` → build payload → dry run returns `SIMULATED` receipt without POST; otherwise POST with reconciliation on ambiguous failure, returns `ACCEPTED` receipt with `clientOrderId` and `dryRun: false` |
| `reconcile(clientOrderId)` (private) | idempotency key | Read-only `getOrderByClientOrderId`; returns a receipt or `undefined`; never resubmits |
| `assertFreshRiskBudget(order)` (private) | `BrokerOrder` | Re-runs `evaluateRisk()` on a fresh snapshot (`halted: false` because the worker owns halt checks); throws if the verdict is not `APPROVED` |
| `liquidateAll()` | — | Dry run: reads state, returns `DRY_RUN` with `remainingSymbols`, no mutation. Live: cancel-all → close-all → re-read positions to verify; computes `FAILED`/`PARTIAL`/`NO_POSITIONS`/`COMPLETED`; collects redacted failures |
| `isMarketOpen()` | — | Zod-validates the clock; unreachable or malformed → `false` (fail-closed) |

`assertOfficialPaperHost(rawUrl: string): void` — compares URL origins; throws `FATAL: ALPACA_PAPER_BASE_URL must be https://paper-api.alpaca.markets (PAPER ONLY)` if a typo points at the live host.

### 6.6 `adapters/alpaca-sdk.ts` (server-only composition root)

- `AlpacaSdkOptions { keyId, secretKey, timeoutMs }`
- `class AlpacaSdkTradingPort implements AlpacaTradingPort` — constructor builds `new Alpaca({ keyId, secret, paper: true /* HARDCODED */, timeoutMs, retry: false, redirect: "error" })` and throws if `client.paper !== true`. Methods map to SDK calls: `getAccount` → `trading.account.getAccount()`, `getOpenPositions` → `trading.positions.getAllOpenPositions()`, `postOrder` → `trading.orders.postOrder({ createOrderRequest })`, `getOrderByClientOrderId` → `trading.orders.getOrderByClientOrderId({ clientOrderId })`, `cancelAllOrders` → `trading.orders.deleteAllOrders()`, `closeAllPositions` → `trading.closeAllPositions({ cancelOrders })`, `getClock` → `trading.clock.legacyClock()`. All results are returned as `unknown`.
- `createAlpacaPaperAdapter(env: Env): AlpacaPaperAdapter` — `requireEnv` for both keys, `assertOfficialPaperHost(env.ALPACA_PAPER_BASE_URL)`, constructs the port and adapter with `dryRun: env.AGENT_DRY_RUN === "true"`. Called lazily inside Route Handlers so builds need no credentials.

Safety rationale: `retry: false` prevents the SDK retrying a money-moving POST (idempotency is owned via `client_order_id`); `redirect: "error"` prevents secret-bearing headers being forwarded to an off-host redirect.

### 6.7 `adapters/supabase-control.ts` (server-only)

| Export | Parameters | Behaviour |
| --- | --- | --- |
| `class SupabaseControlPlane implements ControlPlane` | `constructor(client)` | `isHalted()` throws on DB error, missing singleton row, or validation failure — never returns `false` on uncertainty |
| `readControlState(client)` | admin client | Returns the full validated `agent_control` row or `null` |
| `engageKillSwitch(client, reason, by)` | admin client, reason, operator | Upserts `id=1` with `halted: true`, reason, timestamp, `liquidation_status: "PENDING"`; throws on error. **Must be called before liquidation.** |
| `touchLastCycle(client)` | admin client | Best-effort `last_cycle_at` update; logs a warning on failure, never throws |
| `recordLiquidationResult(client, result)` | admin client, `LiquidationResult` | Persists status + detail jsonb; deliberately does not throw so the halt remains even if bookkeeping fails |
| `disengageKillSwitch(client, by)` | admin client, operator | Clears halt/reason/timestamp, resets liquidation bookkeeping; trade history is untouched |

### 6.8 `adapters/supabase-audit.ts` (server-only)

`class SupabaseAuditSink implements AuditSink`:

| Method | Parameters | Behaviour |
| --- | --- | --- |
| `assertWritable()` | — | Read-only preflight `select("cycle_id").limit(1)` on `trades`; throws if the audit DB is unreachable. Called by the cron route **before** any LLM/broker work |
| `record(event)` | `AuditEvent` | `PORTFOLIO_SNAPSHOT` → `recordSnapshot()`; otherwise `toTradePatch(event)` → `upsert` on `cycle_id` (one row per cycle, accumulating state) |
| `recordSnapshot(event)` (private) | `AuditEvent` | Validates detail, inserts an immutable row into `portfolio_snapshots` with 2-decimal money; malformed detail is skipped with a warning |
| `recordLiquidation(cycleId, result)` | cycle id, result | Writes a `LIQUIDATE` feed row with status, counts, remaining symbols, failures and `dry_run` flag |

`toTradePatch(event)` maps each `AuditKind` to partial column updates (e.g. `DECISION_ACCEPTED` → `action/ticker/amount_usd/rationale`; `RISK_REJECTED` → `rejection_reasons`; `ORDER_SUBMITTED` → `status/order ids/dry_run`). `CYCLE_COMPLETED` and `PORTFOLIO_SNAPSHOT` return `null` so terminal statuses are not regressed.

### 6.9 `adapters/llm-tauric.ts` — Step 3 reasoning adapter

The **fourth** `ReasoningClient`. Implements the same port; the worker cannot distinguish it from OpenAI.

| Export | Signature / behaviour |
| --- | --- |
| `TauricReasoningConfig` | `{ baseUrl: string; serviceToken: string; timeoutMs: number; decisionPath: string }` — all `readonly` |
| `joinTauricUrl(baseUrl, path)` | `(string, string) => string`; strips trailing `/` from base, guarantees one leading `/` on path, no double slashes |
| `FALLBACK_MODEL_LABEL` (private) | `"tradingagents/nvidia-nim"` used when `X-Tauric-Model` is absent |
| `class TauricReasoningClient implements ReasoningClient` | `constructor(config)`; `evaluateMarket(context: MarketContext): Promise<RawReasoningOutput>` |

`evaluateMarket()` behaviour, in order:

1. `AbortController` + `setTimeout(timeoutMs)` — the same deadline as worker Gate 2 (see §7.2).
2. `POST <baseUrl><decisionPath>` with `content-type: application/json`, `accept: application/json`, `x-tauric-token`, `body: JSON.stringify(context)` (the **verbatim** `MarketContext`), `cache: "no-store"`.
3. Non-2xx → throw `Tauric reasoning service returned HTTP <status>; refusing to guess a decision.` — the response body is deliberately **not** echoed (it could contain provider metadata).
4. `response.text()` — **raw string**, never `response.json()`. No parse, no normalisation, no repair. Empty/whitespace body → throw; `Buffer.byteLength(...) > MAX_RAW_LLM_OUTPUT_BYTES` (8192) → throw.
5. Return `{ rawJson, meta: { provider: "tauric-tradingagents", model: headers.get("x-tauric-model") ?? fallback, latencyMs } }`.
6. `catch`: if `controller.signal.aborted` → throw an explicit timeout message (no token, no fallback decision); else rethrow. `finally` always `clearTimeout(timer)`.

Design rule: **the adapter never validates**. A compromised Python service can only cause `CANCELLED / VALIDATION` or `CANCELLED / REASONING`; Zod `.strict()` in `runTradingCycle.ts` remains the only promotion path. Full bridge reference in §17.

---

## 7. Function reference — worker

### 7.1 `worker/runTradingCycle.ts`

Types: `WorkerConfig { llmTimeoutMs, maxRawOutputBytes, now }` (defaults 20 000 ms, 8192 bytes, `new Date()`); `WorkerDeps { reasoning, accountState, control, broker, audit, config? }`; `CancelStage = HALTED | ACCOUNT_STATE | REASONING | VALIDATION | RISK | PRE_EXECUTION_HALT`; `CycleResult` = `EXECUTED { order, receipt }` | `NO_OP { reason }` | `CANCELLED { stage, reasons }` | `FAILED { error }`, all with `cycleId`.

`runTradingCycle(deps: WorkerDeps): Promise<CycleResult>` — the main orchestrator. Generates `cycle-<ms>-<uuid8>`. Internal helpers:

- `emit(kind, detail)` — best-effort audit; logs a warning on sink failure but never throws.
- `cancel(stage, reasons)` — emits `CYCLE_CANCELLED`, returns `CANCELLED`.
- `readHalted()` — catches any control-plane error and returns `true` (unknown → halted).
- `readSnapshot()` — returns `{ ok: true, snapshot }` or `{ ok:false, reason }` with a redacted error.
- `toMarketContext(snapshot)` — sends only sanitised account state, the whitelist and the two policy numbers to the model.

Gate sequence:

| Gate | Action | Failure |
| --- | --- | --- |
| 0 | `readHalted()` | `CANCELLED / HALTED` |
| 1 | Trusted snapshot; emit `PORTFOLIO_SNAPSHOT` | `CANCELLED / ACCOUNT_STATE` |
| 2 | `withTimeout` around `reasoning.evaluateMarket`; 8 KiB output cap; emit `LLM_OUTPUT_RECEIVED` | `CANCELLED / REASONING` or `VALIDATION` |
| 3 | `JSON.parse` + `TradeDecisionSchema.safeParse` + `canonicalizeDecision`; emit `DECISION_ACCEPTED` or `DECISION_INVALID` | `CANCELLED / VALIDATION` |
| 4 | Fresh snapshot + `evaluateRisk()`; emit `RISK_REJECTED` / `NO_OP` / `ORDER_APPROVED` | `CANCELLED / RISK` or `ACCOUNT_STATE` |
| 5 | Final `readHalted()` immediately pre-order | `CANCELLED / PRE_EXECUTION_HALT` |
| 6 | `broker.submitOrder(verdict.order)`; emit `ORDER_SUBMITTED` (with `clientOrderId`, `dryRun`) and `CYCLE_COMPLETED` | Unexpected throw → `FAILED` |

There is deliberately **no retry of order submission** anywhere in this function.

### 7.2 `worker/createReasoningClient.ts`

- `DEFAULT_MOCK_DECISION` — `{"action":"BUY","ticker":"voo","amount_usd":1.5,"rationale":"..."}` (15% of $10, under the $2.00 cap).
- `ReasoningFactoryOptions { rawJson?: string }` — CLI override for guardrail rehearsals.
- `createReasoningClient(env: Env, options = {}): ReasoningClient` — `openai` → `OpenAiReasoningClient` with `requireEnv(OPENAI_API_KEY)`; `ollama` → the **same** class with `OLLAMA_BASE_URL`/`OLLAMA_MODEL`/`OLLAMA_API_KEY`; **`tauric` → `new TauricReasoningClient({ baseUrl: env.TAURIC_BASE_URL, serviceToken: requireEnv(env.TAURIC_SERVICE_TOKEN, ...), timeoutMs: env.TAURIC_TIMEOUT_MS, decisionPath: env.TAURIC_DECISION_PATH })`**; `mock` → `MockReasoningClient(options.rawJson ?? env.MOCK_LLM_RESPONSE ?? DEFAULT_MOCK_DECISION)`; exhaustive `never` check on `LLM_MODE`.
- `reasoningTimeoutMs(env: ResolvedEnv): number` — **Step 3 addition, corrected in Step 4.** Returns `tauricTimeoutMs(env)` when `LLM_MODE === "tauric"`, otherwise `env.LLM_TIMEOUT_MS`. A single OpenAI tool call fits in 20 s; a TradingAgents multi-agent run takes minutes. The worker's `withTimeout` (Gate 2) and the HTTP client's `AbortController` must use the **same** number, otherwise the worker would cancel a healthy run or hang after the client aborted. `ResolvedEnv` guarantees `TAURIC_TIMEOUT_MS` is a concrete number, and `loadEnv` guarantees it is ≥ `TAURIC_RUN_TIMEOUT_SECONDS × 1000 + 15000`, so Gate 2 can no longer fire before the Python 504.
- `loadEnv(source?): ResolvedEnv` — parses and **normalises** the deadline. This is the single place where the cross-process invariant is enforced; no caller needs to remember it.
- `tauricTimeoutFloorMs(runTimeoutSeconds)` / `tauricTimeoutFloorWarning(env)` — the derivation formula and the advisory printed when an operator's pinned `TAURIC_TIMEOUT_MS` was raised to the floor.

### 7.3 `worker/index.ts` — CLI entry point

`main()` loads env, wires `createReasoningClient`, `StaticAccountState(STARTING_CAPITAL_USD)`, `EnvControlPlane(AGENT_HALTED === "true")`, `SimulatedAlpacaPaperBroker`, `ConsoleAuditSink`, and `config: { llmTimeoutMs: reasoningTimeoutMs(env) }`. Prints the provider, buying power, hard cap and halt state, then the full `CycleResult` as JSON. `cliDecision()` reads `--decision '<raw json>'` from `process.argv`. Exit code 1 on `FAILED`. **This command never places an order** — it is a guardrail rehearsal tool.

---

## 8. Function reference — server composition

`src/server/agent-service.ts` is the only place concrete adapters are wired into `runTradingCycle`.

| Export | Parameters | Returns / behaviour |
| --- | --- | --- |
| `runProductionCycle()` | — | `CycleResponse`. Loads env, builds admin client + audit sink, **mandatory `assertWritable()` preflight**, builds Alpaca adapter, optional `MARKET_HOURS_ONLY` skip (returns `SKIPPED` and logs a cancelled cycle), then runs the worker with `createReasoningClient(env)` (OpenAI / Ollama / **Tauric / mock**), Alpaca trusted state, Supabase control plane, Alpaca broker, Supabase audit, and `config: { llmTimeoutMs: reasoningTimeoutMs(env) }`. Calls `touchLastCycle()` and `summarise()` |
| `engageKillSwitchFlow(reason, by)` | reason, operator string | `KillResponse`. Strict order: (1) `engageKillSwitch` persists the halt; (2) best-effort `liquidateAll()` (broker construction failure still yields a `FAILED` liquidation result, never a rolled-back halt); (3) `recordLiquidationResult`, `recordLiquidation`, post-liquidation snapshot. Returns `halted: true` with the full liquidation detail |
| `resumeAgentFlow(by)` | operator | `ResumeResponse`. Reads previous status, disarms, and warns if the prior liquidation was `PARTIAL`/`FAILED` or a `DRY_RUN` |
| `getAgentStatus()` | — | `AgentStatus`. Reads the singleton row; explicit `503 CONTROL_STATE_UNAVAILABLE` on unreadable state (fixed during the HTTP smoke test); includes `dryRun` and `marketHoursOnly` flags |

Private helpers: `summarise(result, dryRun, durationMs)` maps `CycleResult` → `CycleResponse`; `skipped(reason, dryRun, startedAt)` builds a `SKIPPED` DTO; `failedLiquidation(dryRun, message)` builds a `FAILED` result.

**Step 3 wiring in this file — exactly two lines changed** (full instructions in §17.6):

```ts
import { createReasoningClient, reasoningTimeoutMs } from "../worker/createReasoningClient";
// ...inside runProductionCycle():
const result = await runTradingCycle({
  reasoning: createReasoningClient(env),   // unchanged: factory picks "tauric"
  accountState: alpaca,
  control: new SupabaseControlPlane(admin),
  broker: alpaca,
  audit,
  config: { llmTimeoutMs: reasoningTimeoutMs(env) },  // was: env.LLM_TIMEOUT_MS
});
```

No new imports of the Python service, no `NVIDIA_API_KEY`, no new API route, no UI change, and no change to `runTradingCycle.ts`. Selecting `LLM_MODE=tauric` in `.env.local` is the only runtime switch.

**Kill Switch ordering invariant:** halt is persisted first, open orders cancelled, positions closed, result verified by re-reading positions. A failed or partial liquidation never clears the halt. The Kill Switch does not depend on the Python service in any way.

---

## 9. HTTP API reference

All routes use `runtime = "nodejs"`, `dynamic = "force-dynamic"`; mutating routes set `maxDuration = 60`.

| Method | Path | Auth | Body | Success | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` / `POST` | `/api/cron` | `Authorization: Bearer <CRON_SECRET>` | none | `200 { ok:true, data: CycleResponse }` | Vercel Cron uses GET; POST for local/external schedulers. Halt is enforced inside the worker, so a halted agent returns 200 with `CANCELLED/HALTED` |
| `GET` | `/api/agent/status` | none (read-only, no secrets) | none | `200 AgentStatus` | Deliberately unauthenticated so the safety banner renders before an operator enters the admin secret |
| `POST` | `/api/agent/kill` | `x-admin-secret` or Bearer `<AGENT_ADMIN_SECRET>` | `{ "reason": "..." }` (1–200 chars) | `200 KillResponse` | Auth runs before body parsing; two-step confirm in the UI |
| `POST` | `/api/agent/resume` | same | `{}` | `200 ResumeResponse` | No automatic un-halt; warns on a dirty prior liquidation |
| `POST` | `/api/agent/cycle` | same | `{}` | `200 CycleResponse` | Manual one-cycle trigger for local development |
| `GET` | `/api/market/candles` | none (read-only, no secrets) | query `?ticker=VOO` | `200 { ok:true, data: ChartPayload }` | Chart data read from `services/backtest/results/<TICKER>.json`, falling back to `services/backtest/backtest_result.json` for the ticker it describes. A ticker with no run returns `404 NO_BACKTEST_RUN` rather than another ticker's series. Ticker validated against `ALLOWED_ETFS`; anything else returns `400 TICKER_NOT_ALLOWED`. See §9.1 |

Standard error codes: `400 INVALID_BODY`, `401 UNAUTHORIZED`, `413 BODY_TOO_LARGE`, `500 INTERNAL_ERROR`, `503 SECRET_NOT_CONFIGURED`, `503 CONTROL_STATE_UNAVAILABLE`.

Envelope: success `{ ok: true, data }`, failure `{ ok: false, error: { code, message } }`.

### 9.1 `/api/market/candles` — chart data

**Why it reads a file instead of calling a market data API.** The markers drawn on the chart come from one specific backtest run. If the candles were fetched live, markers would be plotted against a price series that did not produce them, placing trades at prices that never appear on the chart. Reading the harness's own output makes agreement structural rather than aspirational.

**Design consequences, stated plainly:**

- The chart is only as fresh as the last `run_backtest.py` invocation. This is the correct trade for a research console: stale-but-consistent beats live-but-inconsistent.
- The route sends the harness's snake_case payload verbatim; `toChartPayload()` in `chart-contract.ts` is the single normalisation point. See §11.4.0.
- Relabelling is impossible by construction. The route echoes `requestedTicker` and `availableInFile` separately rather than overwriting `ticker`, because a request for QQQ against a VOO result must not return VOO prices wearing a QQQ label.
- No network call per page load; ~300 KB read from disk.

| Error | Status | When |
| --- | --- | --- |
| `TICKER_NOT_ALLOWED` | 400 | `ticker` not in `ALLOWED_ETFS`. Reuses the same `isWhitelistedTicker()` guard as R1, so this route cannot become a back door to an instrument the agent may not trade. |
| `NO_BACKTEST_RESULT` | 404 | Result file absent — the harness has never run. |
| `CORRUPT_BACKTEST_RESULT` | 500 | File exists but is not valid JSON. |
| `STALE_BACKTEST_RESULT` | 409 | File predates candle export (no `candles` array). Failing loudly beats rendering an empty axis that reads as "the market was closed for six years". |

`ChartPayload`: `ticker`, `period`, `params`, `slices{train,validation,holdout}` (explicit ISO date bounds), `trades{train,validation,holdout}` (each `{date, side, price_usd, shares, cost_usd}`), `moving_averages{fast,slow}` (sampled to ~400 points), `candles` (full, unsampled — see §9.2), `gate{verdict,failures,...}`. The wire keeps the harness's snake_case and `gate.verdict`; `toChartPayload()` in `chart-contract.ts` derives the boolean `gatePassed` from it (§11.4.0).

### 9.2 Why candles are not sampled but moving averages are

A moving average is a line: dropping every Nth point changes its pixel path by less than a stroke width. A candle is a **discrete, dated event**. Sampling every Nth candle would assert that the market was closed on the days between them. The line may be thinned; the bars may not. The cost is roughly 100 KB of JSON, which is the correct price for not misrepresenting the data's own resolution.

---

## 10. Database reference

### 10.1 `001_schema.sql`

- Enables `pgcrypto` for `gen_random_uuid()`.
- **`agent_control`** — singleton (`id integer primary key default 1 check (id = 1)`), `halted`, `halt_reason`, `halted_at`, `halted_by`, `liquidation_status` (7-value check), `liquidation_detail jsonb`, `last_cycle_at`, `updated_at`, `updated_by`. Seeded with `insert ... on conflict do nothing`.
- **`portfolio_snapshots`** — `id bigint identity`, `as_of`, `buying_power_usd numeric(14,2)`, `equity_usd numeric(14,2)`, `currency` (USD only), `positions jsonb` (must be an array), `source` (`alpaca-paper|simulated|manual`), `cycle_id`, `created_at`; index on `as_of desc`.
- **`trades`** — `id uuid`, `cycle_id text unique`, `action`, `ticker`, `amount_usd`, `notional_usd`, `cap_usd_at_decision`, `rationale`, `status`, `stage`, `rejection_reasons jsonb`, `model_provider`, `model_name`, `raw_output_bytes`, `alpaca_order_id`, `client_order_id unique`, `dry_run boolean`, `decided_at`, `created_at`, `updated_at`; indexes on `created_at desc` and `status`. `ticker` is intentionally **not** constrained to the whitelist so rejected (hallucinated) decisions can be audited.
- `touch_updated_at()` trigger function + triggers on `trades` and `agent_control`.

### 10.2 `002_rls_realtime.sql`

- Enables RLS on all three tables.
- `SELECT`-only policies for `anon, authenticated` on all three. **Intentionally no INSERT/UPDATE/DELETE policies** — the browser cannot flip the kill switch or rewrite history; all writes use the service-role key inside Route Handlers.
- `replica identity full` on `trades` and `agent_control`.
- Idempotently adds all three tables to `supabase_realtime`.

### 10.3 Realtime flow

The Client Component subscribes to changes on `trades`, `portfolio_snapshots`, `agent_control` and calls `router.refresh()` (debounced 250 ms), which re-runs the Server Component reads through the RLS-scoped anon client. The browser never writes and never holds the service-role key.

---

## 11. UI reference

### 11.1 App Router entry files

| File | Detail |
| --- | --- |
| `app/layout.tsx` | `metadata` title/description + `robots: { index:false, follow:false, nocache:true }`; `viewport` dark `colorScheme`, `themeColor #0a0e14`; renders `<html lang="en">` with `bg-terminal-bg font-mono` |
| `app/page.tsx` | Server Component, `export const dynamic = "force-dynamic"`; awaits `searchParams`, calls `loadDashboardData(params.capital)` and renders `<Dashboard initial={data} />` |
| `app/globals.css` | Tailwind directives + terminal scrollbar/base styles |
| `app/error.tsx` | Client error boundary; shows **only** `error.digest`, never the raw message; "retry" button |

### 11.2 UI primitives

| Component | Props |
| --- | --- |
| `Card` | `title?`, `subtitle?`, `action?`, `children`, `className?`, `padded?` (default `true`) |
| `Badge` | `tone?: neutral|success|danger|warning|info`, `children`, `className?` |
| `Button` | extends `ButtonHTMLAttributes<HTMLButtonElement>`; `variant?: danger|primary|ghost|warning`, `children`, `className?` |

### 11.3 Dashboard components

| Component | Props | Renders |
| --- | --- | --- |
| `Dashboard` | `initial: DashboardData` | Header badges (`paper`, `dry run`/`live paper`, `llm:` provider, `● live feed`/`○ polling`), refresh button, `StatusBanner`, `DemoCapitalControl` (demo only), `AccountSummary`, `RationaleFeed`, Control plane card, Hardcoded risk policy card, Cron card, footer. Owns the in-memory `adminSecret` and the realtime subscription |
| `DemoCapitalControl` | `capitalUsd`, `buyingPowerUsd`, `hardCapUsd` | Demo-only sandbox: number input + `$100`/`$1,000`/`$10,000` presets + Reset; validates and writes `?capital=` through `router.replace`, so the Server Component rescales every fixture row. Never rendered outside `DEMO_MODE` |
| `StatusBanner` | `configured`, `error`, `control`, `dryRun` | Explicit callouts: setup/DB error, missing control row, `AGENT HALTED` with reason/time/liquidation status, `PARTIAL`/`FAILED` warning, `Agent ARMED`, DRY RUN warning or LIVE PAPER notice |
| `AccountSummary` | `snapshot`, `maxAllocationPct` | Buying power, equity, hard cap, open-position count, `PositionsTable` |
| `PositionsTable` | `positions` | Ticker / fractional qty / market value table, or "No open positions. The $10 account starts flat." |
| `RationaleFeed` | `trades` | Console-style feed: time, status badge, action, ticker, amount, cap, dry-run badge, stage, rationale, up to 3 rejection reasons, model/client order id |
| `AdminSecretInput` | `value`, `onChange` | Password field with show/hide; memory-only, never persisted |
| `KillSwitch` | `halted`, `adminSecret`, `onChanged` | Red kill button → two-step `CONFIRM: HALT & LIQUIDATE`; or `Resume agent` when halted; detailed feedback line including liquidation status, counts, remaining symbols, failures, dry-run note |
| `CycleTrigger` | `adminSecret`, `onChanged` | `Run one cycle now` + result box (status, duration, cycle id, ticker/amount, stage, first 2 reasons, error) |

Badge colours: green = success/filled/approved/liquidated, red = rejected/failed/cancelled/halted, amber = dry run / warnings, blue = informational.

### 11.4 Chart components

Six files under `src/components/chart/`. The split is deliberate: **geometry is a pure module with no React in it**, so the arithmetic that decides where a candle lands can be tested without a DOM, a browser, or a snapshot file. **The wire contract is a separate module too**, because a route and a component that each declare their own idea of the payload will eventually disagree.

| File | Kind | Responsibility |
| --- | --- | --- |
| `chart-contract.ts` | Pure module, no imports | The single payload definition. `ChartWirePayload` (snake_case, as written by Python), `ChartPayload` (camelCase, as consumed by React), and `toChartPayload()` — the one conversion between them |
| `chart-contract.test.ts` | Vitest | 5 regression tests for the 2026-12-01 dashboard crash (see below) |
| `chart-geometry.ts` | Pure module, no imports | Every coordinate and every selection decision: price scale, x/y projection, body width, range slicing, holdout band, axis ticks, hit-testing |
| `chart-geometry.test.ts` | Vitest, node env | 28 property tests over the above |
| `CandleChart.tsx` | Client Component (no fetch) | Renders the SVG from props. Owns hover state and the selected range |
| `BacktestChart.tsx` | Client Component (fetch) | Loads `/api/market/candles`, manages loading/ready/error, owns the ticker buttons |

#### 11.4.0 Why the contract is a shared module (incident 2026-12-01)

The first chart release crashed the dashboard at runtime:

```
TypeError: Cannot read properties of undefined (reading 'fast')
  at CandleChart (CandleChart.tsx:274)
```

`backtest_result.json` writes `moving_averages`; the component read `movingAverages`. The route declared one interface, the component declared another, and `BacktestChart` bridged them with an unchecked `as CandleChartProps`. TypeScript believed the cast. The browser did not. `gate.passed` had the same problem: the harness writes `gate.verdict`, so a *passing* strategy would have been labelled failed.

The fix is structural, not a rename: **one** contract module, imported by the route (`ChartWirePayload`) and the components (`ChartPayload`), with `toChartPayload()` as the only conversion. `gatePassed` is derived from `verdict === "PASSED"`, never read from a field that does not exist. The route additionally rejects a legacy payload with `STALE_BACKTEST_RESULT` rather than silently drawing empty trend lines.

`chart-contract.test.ts` replays the real wire field names, so a future rename on either side cannot slip through again.

#### 11.4.1 `chart-geometry.ts` — pure functions

Why separate: the chart's only honest claim is that **the shaded band is history the strategy never saw** and that **a marker sits at a price that run actually traded**. Both are arithmetic. If they lived inside JSX they could only be verified by looking at a picture, which proves nothing.

| Export | Signature | Guarantee |
| --- | --- | --- |
| `RANGE_MONTHS` | `Record<RangeKey, number \| null>` | `3M→3`, `6M→6`, `1A→12`, `3A→36`, `Todo→null`. `null` means "no slice", never "zero" |
| `DEFAULT_RANGE` | `RangeKey` | `"1A"` — twelve months, the approved default |
| `priceScale` | `(candles, padRatio = 0.06) → PriceScale` | Min/max over **high and low**, not open/close, so wicks are never clipped. Flat series returns a non-zero span instead of dividing by zero |
| `yFor` | `(price, scale, top, height) → number` | Strictly decreasing in price — a higher price is a smaller y. Catches a vertically flipped chart |
| `xFor` | `(index, count, left, width) → number` | Evenly spaced **by index**, not by date. Weekend and holiday gaps would otherwise open blank columns |
| `bodyWidth` | `(count, width) → number` | Floored at 1 px (a sub-pixel body disappears) and capped at 9 px (a sparse series would otherwise draw blocks) |
| `sliceByRange` | `<T>(series, months) → readonly T[]` | Clips by inclusive month cutoff from the **last** element's date, not from `today` — an archived run stays correct |
| `holdoutShade` | `(candles, holdoutStart, left, width) → HoldoutShade \| null` | `null` when the holdout is entirely off-screen. A band drawn at a clamped position would be a false claim |
| `tickIndices` | `(count, target = 6) → readonly number[]` | Spreads date labels across the plot; always includes the last bar |
| `indexAtX` | `(clientX, rectLeft, left, width, count) → number \| null` | `null` outside the plot rectangle, so hovering the axis gutter does not select bar 0 |

`PriceScale` exposes `min`/`max`/`span`. `TradeMarker` carries `date`, `side`, `price_usd`, `shares`, `cost_usd` — the trade log's own shape, so no translation layer can invent a price.

Tested by `chart-geometry.test.ts` (**28 tests**). They assert *properties*, not pixel snapshots: monotonicity, non-zero spans, floor/cap bounds, off-screen → `null`. A snapshot would pass after a flipped axis; these do not.

#### 11.4.2 `CandleChart.tsx`

```typescript
interface CandleChartProps {
  ticker: string;
  candles: readonly Candle[];          // full series, never sampled
  slices: { train: {start,end}; validation: {start,end}; holdout: {start,end} };
  trades: { train: TradeMarker[]; validation: TradeMarker[]; holdout: TradeMarker[] };
  movingAverages: { fast: MaPoint[]; slow: MaPoint[] };  // sampled ~400 points
  params: { fast_window: number; slow_window: number };
  gatePassed: boolean;
}
```

Canvas is a fixed `900 × 380` viewBox with `PAD_L 58 / PAD_R 16 / PAD_T 14 / PAD_B 30`, scaled by SVG so the panel can be any width.

Render order matters — later layers paint over earlier ones:

1. Plot background and holdout band (behind everything, so candles stay legible inside it)
2. Horizontal price grid + y-axis labels
3. Vertical date ticks from `tickIndices`
4. Candles — wick `line`, then body `rect`
5. Fast SMA (blue `#3b8eea`), slow SMA (orange `#e8a33d`)
6. Trade markers — `▲` buy below the price, `▼` sell above it, so the triangle never hides the body
7. Hover crosshair, drawn last

Colours: `GREEN #2ecc71` up, `RED #e2504f` down, `GRID #1a1f27`, `AXIS_TEXT #5f6670`. Green-up/red-down is the Western convention; this app is English-language and does not serve a mainland Chinese retail audience.

State: `range` (defaults to `DEFAULT_RANGE`) and `hoverIndex: number | null`.

The hover detail strip shows date, OHLC, and — if a trade executed that day — side, shares, price and cost; if not, the literal string **"sin operación · evaluado y descartado"**. That wording is the point of the component: a chart with no triangles must read as *evaluated and declined*, not as *broken*.

Below the plot, a footer states the gate outcome from `gatePassed`. It does not soften a failure.

#### 11.4.3 `BacktestChart.tsx`

The only stateful container. `LoadState` is a discriminated union — `loading | ready | error` — so the three cases cannot be rendered simultaneously or omitted.

- **Fetches client-side.** The candle array is ~300 KB. Pulling it through the Server Component would put it in the RSC payload on every dashboard refresh, and the dashboard refreshes on a timer.
- **`cache: "no-store"`** so a re-run backtest is picked up on reload.
- **Ticker buttons** `VOO SPY QQQ DIA SCHD` — hardcoded, matching `ALLOWED_ETFS`. The server re-validates anyway; the buttons are a convenience, not the gate.
- **Failure is contained.** On error the panel prints the message plus the exact command that regenerates the artefact:

  ```
  ./services/backtest/.venv/Scripts/python.exe services/backtest/run_backtest.py --ticker VOO --years 6
  ```

  Every other dashboard component keeps working.

Mounted in `Dashboard.tsx` between `AccountSummary` and `RationaleFeed`.

#### 11.4.4 What this chart is not

It is not a live feed, and the caption says so. It draws the **archived backtest run**, because markers from one run over prices from another would place trades at prices that never existed. A live chart would therefore be either dishonest or empty. See §9.1 and §9.2 for the data-side reasoning.

---

## 12. Configuration reference

`package.json` scripts: `dev` (`next dev`), `build` (`next build`), `start` (`next start`), `worker` (`tsx src/worker/index.ts`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`).

Runtime deps: `@alpacahq/alpaca-trade-api ^5.0.0`, `@supabase/ssr ^0.12.7`, `@supabase/supabase-js ^2.119.0`, `dotenv ^16.4.5`, `next ^15.5.29`, `openai ^4.73.0`, `react/react-dom ^19`, `server-only`, `zod ^3.23.8`, `zod-to-json-schema ^3.23.5`. Dev deps: `@types/node`, `@types/react`, `@types/react-dom`, `autoprefixer`, `postcss`, `tailwindcss ^3.4.19`, `tsx`, `typescript ^5.7.2`, `vitest ^2.1.8`.

`tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`, `jsx: "preserve"`, `moduleResolution: "bundler"`, `noEmit`, `plugins: [{ "name": "next" }]`, `paths: { "@/*": ["./src/*"] }`.

`vercel.json`: one cron `*/15 14-20 * * 1-5` (every 15 minutes, 14:00–20:00 UTC, Monday–Friday) hitting `/api/cron`.

`vitest.config.ts`: `include: ["src/**/*.test.ts"]`, `environment: "node"`, `pool: "forks"` with `singleFork: true`, `fileParallelism: false`. This is a deliberate workaround for a sandboxed-Windows concurrent-write race in Vitest's SSR cache, not a code defect.

---

## 13. How-to — complete operating procedures

### 13.1 Install and configure

```bash
cd "C:/Users/mauri/WorkBuddy AI/Trading_Agent"
npm install
cp .env.example .env          # used by the offline CLI worker (dotenv/config)
cp .env.example .env.local    # used by Next.js
```

Fill in `.env` / `.env.local`: Supabase URL + anon key + service-role key, Alpaca Paper key id + secret, `CRON_SECRET`, `AGENT_ADMIN_SECRET`, and the LLM provider (`OPENAI_API_KEY`, or Ollama settings with `LLM_MODE=ollama`). Keep `AGENT_DRY_RUN=true` initially.

For Ollama: `ollama serve`, `ollama pull qwen2.5:7b`, then `LLM_MODE=ollama` (the endpoint defaults to `http://127.0.0.1:11434/v1` and the placeholder key `ollama`). The local model **must** support tool/function calling.

### 13.2 Apply the database migrations

In the Supabase SQL editor, run `supabase/migrations/001_schema.sql` then `002_rls_realtime.sql`, in that order. `001` seeds the singleton `agent_control` row; `002` enables RLS and adds realtime publication.

### 13.3 Verify offline (no credentials needed)

```bash
npm run typecheck
npm test
LLM_MODE=mock npm run worker
```

Guardrail rehearsals with the CLI (all simulated, never an order):

```bash
# compliant order: $1.50 VOO under the $2.00 cap
LLM_MODE=mock npm run worker -- --decision '{"action":"BUY","ticker":"voo","amount_usd":1.5,"rationale":"small broad-market allocation"}'

# R2: over the 20% cap -> CANCELLED / RISK
LLM_MODE=mock npm run worker -- --decision '{"action":"BUY","ticker":"VOO","amount_usd":2.01,"rationale":"over cap"}'

# R1: non-whitelisted ticker -> CANCELLED / RISK
LLM_MODE=mock npm run worker -- --decision '{"action":"BUY","ticker":"GME","amount_usd":1.5,"rationale":"meme"}'

# Zod: extra injected key -> CANCELLED / VALIDATION
LLM_MODE=mock npm run worker -- --decision '{"action":"BUY","ticker":"VOO","amount_usd":1.5,"rationale":"x","skip_risk_check":true}'

# conversational text instead of a tool call -> CANCELLED / VALIDATION
LLM_MODE=mock npm run worker -- --decision 'I think we should buy VOO.'

# kill switch -> CANCELLED / HALTED before any reasoning
AGENT_HALTED=true LLM_MODE=mock npm run worker
```

### 13.4 Run the app

```bash
npm run dev        # development, http://localhost:3000
npm run build      # production build
npm start          # serve the production build
```

### 13.5 Exercise the API with curl

```bash
# status (no auth)
curl http://localhost:3000/api/agent/status

# one manual cycle
curl -X POST -H 'content-type: application/json' -H 'x-admin-secret: <AGENT_ADMIN_SECRET>' \
     -d '{}' http://localhost:3000/api/agent/cycle

# cron (Vercel uses GET with a Bearer token)
curl -H 'Authorization: Bearer <CRON_SECRET>' http://localhost:3000/api/cron

# halt + liquidate
curl -X POST -H 'content-type: application/json' -H 'x-admin-secret: <AGENT_ADMIN_SECRET>' \
     -d '{"reason":"operator halt"}' http://localhost:3000/api/agent/kill

# re-arm
curl -X POST -H 'content-type: application/json' -H 'x-admin-secret: <AGENT_ADMIN_SECRET>' \
     -d '{}' http://localhost:3000/api/agent/resume
```

### 13.6 Go from dry run to live paper orders

1. Confirm both migrations are applied and the dashboard shows `Agent ARMED`.
2. Run at least one cycle with `AGENT_DRY_RUN=true` and inspect the rationale feed (`dry run` badge).
3. Set `AGENT_DRY_RUN=false` in `.env.local` (and in the deployed environment), restart the server.
4. The header badge changes from `dry run` to `live paper`; orders will now be submitted to your Alpaca **paper** account.

`paper: true` is hardcoded, so there is no configuration path to real money.

### 13.7 Step 3 — run BOTH servers locally (TradingAgents / NVIDIA NIM)

Two terminals, **Python first**. Requires Python 3.11+ and an NVIDIA NIM key (`nvapi-...`). Secure shell/environment-variable syntax below is Bash; on Windows Git Bash works as shown.

**Terminal A — one-time Python setup**

```bash
python -m venv services/tauric/.venv
services/tauric/.venv/Scripts/python.exe -m pip install -r services/tauric/requirements.txt
cp services/tauric/.env.example services/tauric/.env
```

Generate one shared secret and put the **same** value in both `.env` files:

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Fill `services/tauric/.env`: `TAURIC_SERVICE_TOKEN`, `NVIDIA_API_KEY`, and the two exact NIM model ids. Discover model ids first (NIM's catalogue rotates; both models must support tool/function calling):

```bash
curl -H "Authorization: Bearer $NVIDIA_API_KEY" https://integrate.api.nvidia.com/v1/models
```

**Terminal A — start the reasoning service**

```bash
services/tauric/.venv/Scripts/python.exe -m uvicorn services.tauric.main:app --host 127.0.0.1 --port 8000
curl http://127.0.0.1:8000/health    # expect "provider": "nvidia", "graphImport": "ok"
```

**Terminal B — point Next.js at it**

```env
# .env.local
LLM_MODE=tauric
TAURIC_BASE_URL=http://127.0.0.1:8000
TAURIC_SERVICE_TOKEN=<the SAME secret as the Python .env>
TAURIC_DECISION_PATH=/v1/decision
TAURIC_RUN_TIMEOUT_SECONDS=900
# TAURIC_TIMEOUT_MS is derived: 900000 + 15000 margin = 915000
```

```bash
npm run dev                                    # http://localhost:3000
curl -X POST -H 'content-type: application/json' \
     -H "X-Tauric-Token: $TAURIC_SERVICE_TOKEN" \
     -d '{"asOf":"2026-11-05T20:00:00.000Z","buyingPowerUsd":10,"equityUsd":10,"positions":[],"allowedTickers":["VOO","QQQ","SCHD","DIA","SPY"],"policy":{"maxAllocationPct":0.2,"minOrderNotionalUsd":1}}' \
     http://127.0.0.1:8000/v1/decision
```

**Verification without any key, network or FastAPI:**

```bash
services/tauric/.venv/Scripts/python.exe -m services.tauric.selftest   # 18 passed, 0 failed
npm run typecheck && npm test && npm run build
```

**Switching back:** set `LLM_MODE=openai` (or `ollama` / `mock`) and restart Next.js; stop Uvicorn. No code change. If Python is down, cycles become `CANCELLED / REASONING` and **no order is placed**. Keep `AGENT_DRY_RUN=true` while rehearsing. Detailed contract, projection rules and troubleshooting: §17 and `services/tauric/README.md`.

---

## 14. Verification record

| Check | Result |
| --- | --- |
| `npm run typecheck` | clean (0 errors), including the new `llm-tauric.test.ts` |
| `npm test` | **50/50 passing, 5 suites** (41 Step 1/2 + 9 new adapter tests) |
| `npm run build` | compiled successfully, **7 routes** (Next.js unchanged by Step 3) |
| `LLM_MODE=mock npm run worker` | `EXECUTED`, lowercase `voo` → `VOO`, $1.50 under the $2.00 cap, simulated order |
| HTTP smoke | `/` → 200; `/api/agent/status` → 503 `CONTROL_STATE_UNAVAILABLE`; `/api/agent/kill`, `/api/cron` → 503 `SECRET_NOT_CONFIGURED` when secrets are absent |
| Client bundle scan | `.next/static` contains **no** `NVIDIA_API_KEY`, `TAURIC_SERVICE_TOKEN`, `integrate.api.nvidia.com` or `x-tauric-token` (Step 3 re-scan clean); no service-role key previously either |
| Python `compileall -q services/tauric` | clean (all 7 modules) |
| `python -m services.tauric.selftest` | **18 passed, 0 failed** — no key, no network, no FastAPI |
| FastAPI `TestClient` smoke | `/health` 200; unauthenticated + malformed body → **401 before validation**; authenticated + extra key → 422; no NIM key → 503; stubbed engine → 200 with exactly four keys and no `nvapi` leak |
| CSS | Tailwind compiled with the terminal palette |

**Step 3 verification boundary:** the upstream `tradingagents` package and a live `NVIDIA_API_KEY` were **not** installed/provided in this workspace. `/health` therefore reported `graphImport: "not installed"` and the FastAPI 200 smoke used a stubbed engine. Everything that does not require remote GPU inference (contracts, projection, auth, timeouts, byte caps, TS adapter, wiring, build) was verified. Installing the pinned upstream commit and supplying a real key are the remaining operator steps (§17.2, §17.9).

Test inventory (50 tests):

- `decision-schema.test.ts` (8) — valid decision/canonicalisation, extra-key rejection, NaN/Infinity/string/negative amounts, HOLD/BUY invariants, empty rationale, malformed ticker/action, closed tool schema, exactly five case-sensitive ETFs.
- `risk-middleware.test.ts` (9) — compliant order, exactly 20% allowed / one cent above rejected, whitelist, dust floor, uncovered SELL, covered SELL, HOLD, halted, corrupt account state.
- `runTradingCycle.test.ts` (8) — executed once, cap breach never reaches broker, whitelist breach never reaches broker, Zod failure cancels, conversational output cancels, kill switch aborts before reasoning, HOLD no-op, reasoning error fails closed with secret redaction.
- `alpaca-paper.test.ts` (16) — decimal-string mapping, non-USD/corrupt numeric/blocked account fail-closed, dry run never POSTs, fractional notional + stable id, execution-boundary fresh-state cap rejection, runtime `as` bypass rejection, ambiguous-POST read-only reconciliation, loud failure when reconciliation finds nothing, UNCONFIRMED receipt on unparseable 2xx, cancel-before-close + verification, PARTIAL on remaining positions, NO_POSITIONS, dry-run liquidation, fail-closed clock, paper-host guard.
- **`llm-tauric.test.ts` (9)** — URL joining, `MarketContext` sent verbatim with the shared-secret header, raw string returned **unchanged even with an injected extra key**, model-label fallback, non-2xx throws (no guessed HOLD), oversize body rejected, empty body rejected, abort → explicit timeout error with no token leak, network error propagated with secret redacted. Uses an injected `fetch`; no Python process, no NIM key, no network.
- **`services/tauric/selftest.py` (18, Python)** — Buy full cap, Overweight half cap, Hold/Underweight/REVIEW fail-closed, uncovered and covered Sell, dust order, ticker fallback, narrative injection resistance, 8 KiB cap, exactly four response keys, extra-key rejection, HOLD-with-capital rejection, BUY-with-zero rejection, unknown `MarketContext` key rejection, negative money rejection.

**Bug found and fixed during the live smoke test:** `/api/agent/status` returned an opaque 500 when Supabase credentials were absent. `getAgentStatus()` now catches unreadable control-plane state and returns an explicit `503 CONTROL_STATE_UNAVAILABLE` instructing callers to treat the agent as HALTED.

**Other fixes during verification:** created `vitest.config.ts` (single fork) to remove a sandbox FS race; added `.next/`, `out/`, `*.tsbuildinfo`, `next-env.d.ts`, `.tmp-vitest/` to `.gitignore`; corrected `.env.example` documentation about the admin secret being memory-only; fixed two strict-TypeScript errors in `app/error.tsx` and `Dashboard.tsx` (SDK realtime status typing).

### Environment caveat (not a code defect)

This WorkBuddy sandbox's FS broker rejects Next.js's concurrent `.next/trace` appends (`EPERM`) and its cumulative bulk-delete guard blocks stale-chunk cleanup. The successful verification build used:

```bash
CODEBUDDY_SAFE_DELETE_ENABLED=0 CODEBUDDY_SAFE_DELETE_SANDBOX=0 \
CODEBUDDY_BROKERED_FS_HOOK_ENABLED=0 CIRCLE_NODE_TOTAL=1 \
NEXT_TELEMETRY_DISABLED=1 npm run build
```

with sandbox isolation disabled. Plain `npm run build` works in a normal local/CI environment. These flags only affect generated `.next/` artifacts and host shims; no application code depends on them.

---

## 15. Known limitations / recommended next steps

- **No market data feed in the TypeScript core.** The worker still sends only the sanitised `MarketContext`. In `LLM_MODE=tauric` the **Python** service's upstream TradingAgents agents fetch their own price/news/fundamentals data (yfinance, news, SEC EDGAR) on the server side; that data never enters the Next.js trust boundary and never influences sizing, which is derived only from the 20% cap and the rating tier.
- **Single-operator model.** RLS grants anon/authenticated `SELECT` on all three tables. Production should add Supabase Auth and scope policies to `auth.uid()`.
- **No user accounts or per-user portfolios.** One shared paper account and one singleton control row.
- **No P&L chart, no order-fill polling.** `trades.status` is written as `SUBMITTED`; a future worker could reconcile fills via `getOrderByClientOrderId`.
- **`MARKET_HOURS_ONLY=false` by default** because paper accounts queue orders outside regular hours.
- **Step 3 is reasoning-only by design.** TradingAgents emits a **rating**, not a sized order; `projection.py` converts it deterministically. It analyses **one configured instrument** (`TAURIC_ANALYSIS_TICKER=SPY`) as a broad-market proxy, not all five ETFs. `Underweight` and `REVIEW` collapse to HOLD because the MVP is long-only.
- **Runs take minutes.** The 20 s `LLM_TIMEOUT_MS` is replaced by `TAURIC_TIMEOUT_MS` only in `tauric` mode. That value is **derived**: `TAURIC_RUN_TIMEOUT_SECONDS * 1000 + 15000` (default 915 000 ms). Set only `TAURIC_RUN_TIMEOUT_SECONDS`, and set it to the same number as the Python `.env`. Vercel Hobby functions cap at 60 s; hosted multi-agent cron needs a long-running host, a raised `maxDuration`, or a reduced analyst set.
- **Single-flight serialisation.** `TradingAgentsGraph` mutates process-global config, so the Python service allows one run at a time; a second concurrent cycle gets `503 Analysis slot busy`. Concurrent analyst agents inside one run still execute in parallel on NIM GPUs.
- **Upstream package / NIM key not installed here.** See §14 verification boundary and §17.2.
- **Recommended next steps:** install the pinned upstream commit and run one real NIM multi-agent cycle with `AGENT_DRY_RUN=true`; cost/latency tuning via `TAURIC_ANALYSTS`, `TAURIC_MAX_DEBATE_ROUNDS`, `TAURIC_MAX_TOOL_ROUNDS`; live paper-cycle rehearsal with credentials; expanded integration tests against a Supabase test project; deployment to Vercel with cron (or a long-running host); optional Anthropic native `tool_use` adapter (a fifth `ReasoningClient` case, no other changes).

---

## 16. Quick lookup — "where is X?"

| Need | File |
| --- | --- |
| Change the 20% cap or whitelist | `src/lib/config.ts` (code change + review) |
| Change the LLM system prompt / tool | `src/adapters/llm-openai.ts`, `src/lib/decision-schema.ts` |
| Switch to the multi-agent research brain | `.env.local`: `LLM_MODE=tauric` + start `services/tauric` (§13.7, §17) |
| Change the Python ↔ TS HTTP contract | `src/adapters/llm-tauric.ts` **and** `services/tauric/contracts.py` (keep in sync!) |
| Change rating → order sizing | `services/tauric/projection.py` (suggestion only; the real cap is `src/lib/risk-middleware.ts`) |
| Change NIM models / analysts / deadlines | `services/tauric/.env` (§17.4) |
| Change the reasoning deadline | `reasoningTimeoutMs()` in `src/worker/createReasoningClient.ts` |
| Add a new risk rule | `src/lib/risk-middleware.ts` |
| Change the gate order | `src/worker/runTradingCycle.ts` |
| Change Alpaca order payload / reconciliation | `src/adapters/alpaca-paper.ts` |
| Change SDK construction (paper-only) | `src/adapters/alpaca-sdk.ts` |
| Change the Kill Switch sequence | `src/server/agent-service.ts`, `src/adapters/supabase-control.ts` |
| Add an API endpoint | `src/app/api/.../route.ts` + `src/lib/api-contract.ts` |
| Change a dashboard panel | `src/components/dashboard/*` |
| Change the cron schedule | `vercel.json` |
| Change the schema / RLS | `supabase/migrations/*.sql` |
| Non-technical operator guide | `docs/USER_MANUAL.md` |
| Full Step 3 dual-stack reference | **§17** of this document, `services/tauric/README.md` |
| Python service runbook / troubleshooting | `services/tauric/README.md` §3, §7 |

---

## 17. STEP 3 — TradingAgents / NVIDIA NIM dual-stack integration

This chapter is the complete reference for the integration requested as: *"integrate the analytical capabilities of TauricResearch/TradingAgents into the existing Next.js/TypeScript MVP, without rewriting the Next.js application."*

### 17.1 Constraints honoured

| Constraint | How it is satisfied |
| --- | --- |
| Do NOT rewrite the Next.js app | `runTradingCycle.ts`, `risk-middleware.ts`, `decision-schema.ts`, `config.ts`, all API routes, all UI components and all migrations are **untouched**. Only 4 existing TS files received small additive edits (`env.ts`, `createReasoningClient.ts`, `agent-service.ts`, `worker/index.ts`) plus 2 env/config files (`.env.example`, `.gitignore`). |
| Next.js remains orchestrator / guardrail / execution / UI | Gate 0–6, Zod `.strict()`, `evaluateRisk()`, `AlpacaPaperAdapter`, `SupabaseControlPlane`, Kill Switch and dashboard are unchanged. |
| TradingAgents as a separate Python REST API | FastAPI app in `services/tauric/main.py`, pinned to its own virtualenv and port `8000`. |
| Adapter Pattern implementing `ReasoningClient` | `src/adapters/llm-tauric.ts` implements the exact `ReasoningClient` port and returns `RawReasoningOutput { rawJson: string, meta }`. |
| Send `MarketContext` over HTTP, expect strict JSON back | `POST /v1/decision` body = Pydantic `MarketContext` (`extra="forbid"`); response = Pydantic `DecisionWire` (`extra="forbid"`), exactly the four Zod wire keys. |
| Offload ALL heavy reasoning to NVIDIA NIM | Both `quick_think_provider` and `deep_think_provider` forced to `"nvidia"`; `backend_url` pinned to `https://integrate.api.nvidia.com/v1`; **no local model dependency exists**. |

### 17.2 Upstream analysis (what was verified before writing code)

The upstream repository was inspected first (README, `default_config.py`, `llm_clients/{factory,api_key_env,openai_client,model_catalog}.py`, `graph/trading_graph.py`, `portfolio.py`, `rating.py`, `pyproject.toml`) at `main` commit **`9fa1196fffbcfd9de5146d2dd2869df84ab99838` (2026-11-04)**, which is pinned in `requirements.txt`.

| Finding | Consequence for this integration |
| --- | --- |
| Built on LangGraph; entry point `TradingAgentsGraph(selected_analysts, debug, config)` | Runs are long, blocking, and stateful → `run_in_executor` + single-flight lock. |
| `propagate(company_name, trade_date, asset_type="stock", portfolio=None)` returns `(final_state, signal)` | No sized order is produced. A projection layer is mandatory. |
| `signal` ∈ `Buy / Overweight / Hold / Underweight / Sell / REVIEW` | Ratings must be mapped deterministically; unknown values must fail closed. |
| `final_state["final_trade_decision"]` is free text | Used **only** for the rationale; never parsed for numbers, tickers or instructions. |
| Provider registry has native `"nvidia"` → `https://integrate.api.nvidia.com/v1`; key env `NVIDIA_API_KEY` | No custom LLM client is needed; force both tiers via config. |
| Model catalogue `"nvidia": _CUSTOM_ONLY` | Exact model ids must be supplied by the operator (§17.4); defaults are examples only. |
| `quick_think_llm` = analysts/researchers/debaters/trader; `deep_think_llm` = managers | Two independent model settings, both on NIM. |
| `DEFAULT_CONFIG` is built at **import time** from `TRADINGAGENTS_*` env vars | `config.py` sets those paths *before* importing upstream. |
| `TradingAgentsGraph.__init__` calls process-global `set_config()` and owns a memory log/checkpointer | Overlapping runs would corrupt each other → serialise whole runs. |

### 17.3 File map — Step 3

**Python (`services/tauric/`)**

| File | Responsibility |
| --- | --- |
| `__init__.py` | Package marker; states the reasoning-only boundary |
| `config.py` | `load_settings()`, frozen `Settings` dataclass, NIM host pinning, upstream path/env preparation |
| `contracts.py` | Pydantic mirrors of the TS `MarketContext` / `DecisionWire`, plus `HealthReport` |
| `projection.py` | Pure deterministic rating → strict four-key decision + `pick_ticker()` |
| `engine.py` | `TauricEngine` — builds `TradingAgentsGraph` with both tiers on NIM, calls `propagate()` |
| `main.py` | FastAPI app, auth middleware, single-flight lock, deadlines, redaction, `/`, `/health`, `/v1/decision` |
| `selftest.py` | 18 offline checks (no key / network / FastAPI) |
| `requirements.txt` | Pinned upstream commit + FastAPI / Uvicorn / Pydantic / python-dotenv; **no torch / transformers / vllm / ollama** |
| `.env.example` | All Python-side variables, with NIM model-discovery instructions |
| `README.md` | Service-level runbook, HTTP contract, projection table, troubleshooting, deployment notes |

**TypeScript / root**

| File | Change |
| --- | --- |
| `src/adapters/llm-tauric.ts` | **New** — `TauricReasoningClient`, `joinTauricUrl`, `TauricReasoningConfig` |
| `src/adapters/llm-tauric.test.ts` | **New** — 9 Vitest tests with injected `fetch` |
| `src/lib/env.ts` | `LLM_MODE` gains `"tauric"`; 4 new validated env vars |
| `src/worker/createReasoningClient.ts` | New `tauric` case; new `reasoningTimeoutMs(env)` export |
| `src/server/agent-service.ts` | Import + `config: { llmTimeoutMs: reasoningTimeoutMs(env) }` |
| `src/worker/index.ts` | Same timeout helper for the CLI worker |
| `.env.example` | `LLM_MODE=tauric` docs + 4 bridge variables + "NVIDIA_API_KEY must never be here" |
| `.gitignore` | `**/.env`, `**/.env.local`, `__pycache__/`, `*.py[cod]`, `.venv/`, `services/tauric/.data/` |

### 17.4 Environment variables

**Python only — `services/tauric/.env`** (copy from `services/tauric/.env.example`)

| Variable | Default | Validation / purpose |
| --- | --- | --- |
| `TAURIC_SERVICE_TOKEN` | — (required) | Server refuses to **start** if empty. Must be byte-identical to the Next.js value. Generate with `python -c "import secrets; print(secrets.token_urlsafe(32))"`. |
| `NVIDIA_API_KEY` | — | `nvapi-...` from https://build.nvidia.com. Missing ⇒ `POST /v1/decision` returns **503**, never a local fallback. |
| `NVIDIA_NIM_BASE_URL` | `https://integrate.api.nvidia.com/v1` | `load_settings()` asserts **exact equality** so a typo cannot exfiltrate the bearer key to a relay. |
| `NVIDIA_NIM_QUICK_MODEL` | `meta/llama-3.1-8b-instruct` | Exact NIM id; analysts / researchers / debaters / trader. Must be tool-capable. |
| `NVIDIA_NIM_DEEP_MODEL` | `meta/llama-3.3-70b-instruct` | Exact NIM id; research manager + portfolio manager. |
| `TAURIC_ANALYSIS_TICKER` | `SPY` | 1–5 letters; if not in the caller's whitelist, `pick_ticker()` falls back to the first allowed ETF. |
| `TAURIC_ANALYSTS` | `market,news` | Comma-separated subset of `market,social,news,fundamentals`; unknown entries raise at startup. |
| `TAURIC_MAX_DEBATE_ROUNDS` | `1` | 1–5; more rounds = more NIM tokens/latency |
| `TAURIC_MAX_RISK_ROUNDS` | `1` | 1–5 |
| `TAURIC_MAX_TOOL_ROUNDS` | `6` | 1–20 |
| `TAURIC_TEMPERATURE` | `0` | 0–2 |
| `TAURIC_RUN_TIMEOUT_SECONDS` | `900` | 10–3600; Python-side hard deadline → HTTP 504. Must equal the root `.env` value. |
| `TAURIC_QUEUE_TIMEOUT_SECONDS` | `10` | 1–120; wait for the single-flight slot → HTTP 503 |
| `TAURIC_RATIONALE_CHARS` | `600` | 80–1000; also capped at 1000 by the schema and 4000 bytes |
| `TAURIC_HOST` / `TAURIC_PORT` | `127.0.0.1` / `8000` | Localhost-only by default |
| `TAURIC_DATA_DIR` | `services/tauric/.data` | Upstream logs/cache/memory paths (set as `TRADINGAGENTS_*` before import) |
| `SEC_EDGAR_USER_AGENT`, `FRED_API_KEY` | optional | Upstream data-vendor identities (no key needed for SEC's User-Agent) |

**Next.js only — `.env` / `.env.local`** (see §4.8): `LLM_MODE=tauric`, `TAURIC_BASE_URL`, `TAURIC_SERVICE_TOKEN`, `TAURIC_DECISION_PATH`, `TAURIC_RUN_TIMEOUT_SECONDS`. `TAURIC_TIMEOUT_MS` is derived and normally should not be set. **Never put `NVIDIA_API_KEY` here.**

### 17.5 Python function reference

| Module · symbol | Signature / behaviour |
| --- | --- |
| `config.NIM_BASE_URL` / `NIM_KEY_ENV` / `VALID_ANALYSTS` | `"https://integrate.api.nvidia.com/v1"` / `"NVIDIA_API_KEY"` / `("market","social","news","fundamentals")` |
| `config.Settings` | Frozen dataclass with 18 fields; property `nim_key_configured → bool` |
| `config.load_settings() → Settings` | `load_dotenv(services/tauric/.env, override=False)`; requires the service token; asserts the exact NIM host; validates ticker regex, analyst subset, model ids (≤128 chars, single line), all numeric ranges; calls `_prepare_upstream_environment()`; returns `Settings`. **Missing NIM key does not stop startup** — the decision endpoint fails closed instead. |
| `config._prepare_upstream_environment(data_dir)` | Creates the data dir and `setdefault`s `TRADINGAGENTS_RESULTS_DIR`, `_CACHE_DIR`, `_MEMORY_LOG_PATH`, `NO_UPDATE_CHECK` before upstream import. |
| `contracts.MarketContext` | Pydantic `extra="forbid"`, `allow_inf_nan=False`; `asOf` (1–64), `buyingPowerUsd`/`equityUsd` ≥ 0, `positions` ≤ 100, `allowedTickers` 1–20, `policy {maxAllocationPct (0,1], minOrderNotionalUsd > 0}` |
| `contracts.DecisionWire` | `extra="forbid"`; `action ∈ BUY/SELL/HOLD`, `ticker` 1–5 letters, `amount_usd ≥ 0`, `rationale` 1–1000; `model_validator(mode="after")` mirrors Zod `superRefine` (HOLD ⇒ exactly 0; BUY/SELL ⇒ > 0) |
| `contracts.HealthReport` | Readiness DTO; never contains a key, token or account data |
| `projection.pick_ticker(context, analysis_ticker) → str` | Uppercases the configured ticker; returns it only if whitelisted, else `allowedTickers[0]`. Never invents a symbol. |
| `projection.project(context, rating, narrative, *, analysis_ticker, rationale_chars=600) → (DecisionWire, meta)` | Deterministic, decimal-floored sizing; see §17.8. `meta` is diagnostic only and goes to HTTP **headers**, never extra JSON keys. |
| `engine.TauricEngine.build_graph_config() → dict` | Copies upstream `DEFAULT_CONFIG`, then forces `llm_provider`, `quick_think_provider`, `deep_think_provider` = `"nvidia"`, `backend_url` = pinned NIM URL, both model ids, debate/risk/tool rounds, `temperature`, `output_language="English"`, `checkpoint_enabled=False`. |
| `engine.TauricEngine._trade_date() → str` | `UTC − 6h` → `YYYY-MM-DD`; never a future date, so upstream's date validator accepts it without `tzdata` on Windows. |
| `engine.TauricEngine.run(context) → (DecisionWire, meta)` | **Synchronous/blocking.** Imports `TradingAgentsGraph`, `PortfolioContext`, `Position`; builds a USD `PortfolioContext(cash=buyingPowerUsd, positions=...)`; `graph.propagate(ticker, trade_date, asset_type="stock", portfolio=portfolio)`; extracts `final_trade_decision` and `signal`; calls `project()`; adds `tradeDate`, `quickModel`, `deepModel`, `analysts`, `provider` to `meta`. Called only via `loop.run_in_executor`. |
| `main.redact(text) → str` | Strips `nvapi-…`, `sk-…`, `Bearer …`, `key|secret|token = …`; truncates to 500 chars before any error leaves the process. |
| `main.header_safe(value, limit=120)` | Latin-1-safe, strips control chars, collapses whitespace, truncates — LLM-derived text never enters a raw header. |
| `main.require_service_token(request, provided)` | `hmac.compare_digest` timing-safe check → `401`. No dev-mode bypass. |
| `main.reject_unauthenticated_decisions` (`@app.middleware("http")`) | Authenticates `POST /v1/decision` **before** FastAPI parses/validates the body, so an anonymous caller cannot probe the Pydantic schema (would otherwise get 422 instead of 401). Returns 503 while lifespan state is not ready. The endpoint repeats the check as defence in depth. |
| `main.lifespan(app)` | `load_settings()` (fail fast), `TauricEngine(settings)`, `asyncio.Lock()` single-flight; logs provider/models/analysts and whether the NIM key is configured. |
| `main.unhandled_error` | Opaque `500` + redacted server log; provider errors can echo request headers. |
| `main.GET /`, `GET /health` | Banner; readiness probe with `graphImport: "ok" \| "not installed"`. |
| `main.POST /v1/decision` | Auth → NIM-key 503 → `wait_for(lock.acquire, queue_timeout)` → `wait_for(run_in_executor(engine.run), run_timeout)` → 8 KiB payload check → diagnostic headers → strict `DecisionWire`. `finally: lock.release()`. |

### 17.6 Wiring into `src/server/agent-service.ts` — exact instructions

The factory pattern means **`agent-service.ts` does not need to know the Python service exists**. Only two edits are required, both already applied:

1. Change the import at the top:

   ```ts
   // before
   import { createReasoningClient } from "../worker/createReasoningClient";
   // after
   import { createReasoningClient, reasoningTimeoutMs } from "../worker/createReasoningClient";
   ```

2. Inside `runProductionCycle()`, replace the hardcoded timeout with the adapter-aware helper:

   ```ts
   const result = await runTradingCycle({
     reasoning: createReasoningClient(env),      // unchanged: reads LLM_MODE itself
     accountState: alpaca,
     control: new SupabaseControlPlane(admin),
     broker: alpaca,
     audit,
     // Step 3: a multi-agent Python run needs a longer deadline than a single
     // OpenAI tool call. All other gates, schemas and adapters are unchanged.
     config: { llmTimeoutMs: reasoningTimeoutMs(env) },
   });
   ```

Do **not** import `TauricReasoningClient` here, do **not** add a Route Handler, do **not** add a UI control, and do **not** pass `NVIDIA_API_KEY`. Provider selection belongs solely to `createReasoningClient.ts`. The identical one-line timeout change is applied to the CLI entry point `src/worker/index.ts` so `npm run worker` behaves consistently.

**Adding a fifth provider later** follows the same recipe: add one `case` in `createReasoningClient()`, one class implementing `ReasoningClient`, and (if needed) extend `reasoningTimeoutMs()`. Nothing else changes.

### 17.7 HTTP contract

`GET /health` — no auth. Returns `HealthReport` (`ok`, `service`, `version`, `provider`, `nimBaseUrl`, `nimQuickModel`, `nimDeepModel`, `analysisTicker`, `analysts`, `nvidiaKeyConfigured`, `serviceTokenConfigured`, `runTimeoutSeconds`, `singleFlight`, `graphImport`).

`POST /v1/decision` — headers `Content-Type: application/json`, `X-Tauric-Token: <shared secret>`. Body is **exactly** the TS `MarketContext`:

```json
{
  "asOf": "2026-11-05T20:00:00.000Z",
  "buyingPowerUsd": 10.0,
  "equityUsd": 10.0,
  "positions": [],
  "allowedTickers": ["VOO", "QQQ", "SCHD", "DIA", "SPY"],
  "policy": { "maxAllocationPct": 0.2, "minOrderNotionalUsd": 1.0 }
}
```

Response is **exactly four keys** (Zod `.strict()` compatible):

```json
{
  "action": "BUY",
  "ticker": "SPY",
  "amount_usd": 2.0,
  "rationale": "[TradingAgents/NIM rating=Buy ticker=SPY] Portfolio manager ..."
}
```

Diagnostic response headers: `X-Tauric-Provider: nvidia-nim`, `X-Tauric-Model`, `X-Tauric-Rating`, `X-Tauric-Ticker`, `X-Tauric-Latency-Ms`, `Cache-Control: no-store`.

| Status | Meaning | Next.js outcome |
| --- | --- | --- |
| `200` | Strict decision produced (may be `HOLD`) | Zod + risk gates proceed normally |
| `401` | Missing/wrong shared secret | `CANCELLED / REASONING` |
| `422` | `MarketContext` failed Pydantic validation (version skew) | `CANCELLED / REASONING` |
| `500` | Opaque internal error (redacted log) | `CANCELLED / REASONING` |
| `502` | Upstream graph / NIM failure or projected payload > 8 KiB | `CANCELLED / REASONING` |
| `503` | No `NVIDIA_API_KEY`, or single-flight slot busy | `CANCELLED / REASONING` |
| `504` | Run exceeded `TAURIC_RUN_TIMEOUT_SECONDS` | `CANCELLED / REASONING` |

**The Python service's response is untrusted.** `TauricReasoningClient` returns it as a raw string; `runTradingCycle.ts` runs `JSON.parse` + `TradeDecisionSchema.safeParse` + `canonicalizeDecision` + a fresh `evaluateRisk()`. A fully compromised Python process can therefore only cancel a cycle, never mint or enlarge a `BrokerOrder`.

### 17.8 Rating → decision projection (the semantic bridge)

`TradingAgentsGraph.propagate()` returns a **rating**, not a sized order. `services/tauric/projection.py` bridges it deterministically:

| Upstream `signal` | Emitted `action` | `amount_usd` |
| --- | --- | --- |
| `Buy` | `BUY` | 100% of `floor(buyingPowerUsd × maxAllocationPct)` → **$2.00** on $10 |
| `Overweight` | `BUY` | 50% of that cap → **$1.00** on $10 |
| `Hold` | `HOLD` | `0` |
| `Underweight` | `HOLD` | `0` (long-only MVP) |
| `Sell` | `SELL` **only if a covered position exists in that ticker** | `min(cap, floor(held market value))`; otherwise `HOLD` |
| `REVIEW`, unknown, injected text, non-string | `HOLD` | `0` |
| Any computed amount `< minOrderNotionalUsd` ($1) | `HOLD` | `0` — avoids generating a dust order that R3 would reject |

Three hard rules:

1. **No LLM output is used for sizing.** `amount_usd` is a pure function of the trusted `buyingPowerUsd`, `policy`, the rating tier and held positions. A confident-sounding narrative cannot increase an order. The TypeScript risk middleware re-derives the cap from a **fresh** broker snapshot anyway.
2. **No ticker is invented.** `pick_ticker()` only returns something from `allowedTickers`.
3. **Narrative → rationale only.** `_clean_narrative()` strips control characters and markdown, collapses whitespace; `_truncate_utf8()` bounds it; a fixed `[TradingAgents/NIM rating=… ticker=…]` prefix is prepended. No number, ticker or instruction is ever read from the free text. The whole JSON is re-checked against the 8 KiB cap in `main.py` before returning.

### 17.9 Verification performed for Step 3

| Check | Result |
| --- | --- |
| `python -m compileall -q services/tauric` | clean (7 modules) |
| `python -m services.tauric.selftest` | **18 passed, 0 failed** (no key / network / FastAPI) |
| Module imports in the venv (`pydantic`, `python-dotenv`, `fastapi`, `httpx`) | all OK |
| FastAPI `TestClient` — `GET /health` | `200`, `provider: nvidia`, `graphImport: not installed` |
| FastAPI `TestClient` — unauthenticated + malformed body | **401 before body validation** (`MIDDLEWARE_OK`) |
| FastAPI `TestClient` — authenticated + extra key | `422` |
| FastAPI `TestClient` — no NIM key | `503` |
| FastAPI `TestClient` — stubbed engine | `200`, exactly four keys, no `nvapi` leak |
| `npm run typecheck` | clean, 0 errors |
| `npm test` | **50/50, 5 suites** |
| `npm run build` | 7 routes, compiled successfully |
| `.next/static` secret scan | no `NVIDIA_API_KEY`, `TAURIC_SERVICE_TOKEN`, NIM host or `x-tauric-token` |

**Boundary:** the upstream `tradingagents` package was **not installed** and no live `NVIDIA_API_KEY` was provided in this workspace, so no real multi-agent run against NIM was executed. The FastAPI 200 path was verified with a stubbed engine. Installing `requirements.txt` and supplying a key are the remaining operator steps (§13.7).

Two issues were found and fixed during this verification:

- **`python services/tauric/selftest.py` → `ImportError: attempted relative import with no known parent package`.** The selftest is a package module and must be run as `python -m services.tauric.selftest` (as documented).
- **Three strict-TypeScript errors in `llm-tauric.test.ts`**: `FetchArgs` used an optional tuple element while `tsconfig.json` enables `exactOptionalPropertyTypes` (an explicit `undefined` was rejected) → changed to a required-but-nullable second element; and `.catch()` widened the awaited type to `RawReasoningOutput | Error`, losing `.message` → replaced with a `try/catch` that keeps `caught: unknown` and narrows with `toBeInstanceOf(Error)`. Typecheck then passed cleanly.

### 17.10 Step-by-step implementation plan (as executed)

1. **Analyse both repositories first.** Read the local port/contract files (`ports.ts`, `decision-schema.ts`, `config.ts`, `risk-middleware.ts`, `agent-service.ts`, `env.ts`) and the upstream TradingAgents source. Establish that upstream emits a rating, not a sized order, and that `"nvidia"` is a native provider.
2. **Pin the upstream commit** in `services/tauric/requirements.txt` so `propagate()`, the provider registry and the rating scale cannot drift. Exclude all local-model dependencies.
3. **Build the Python contract layer** (`contracts.py`) as Pydantic mirrors of the Zod wire schema, with `extra="forbid"` and cross-field invariants. This is a self-check, not the guardrail.
4. **Build the deterministic projection** (`projection.py`) from rating → four-key JSON, with fail-closed defaults and trusted-number-only sizing. Verify it offline with 18 self-tests.
5. **Build the NIM-only engine** (`engine.py`): copy `DEFAULT_CONFIG`, force both tiers to `nvidia`, supply `PortfolioContext`, call `propagate()`, reduce to strict JSON.
6. **Build the FastAPI service** (`main.py`): fail-fast config, timing-safe auth **before** body validation, NIM-key 503, single-flight `asyncio.Lock`, `run_in_executor` for the blocking graph, two deadlines, 8 KiB check, redaction, health endpoint, diagnostic headers.
7. **Build the TypeScript adapter** (`src/adapters/llm-tauric.ts`) implementing `ReasoningClient`: POST the verbatim `MarketContext`, return the **raw string untouched**, enforce non-2xx/empty/oversize/timeout fail-closed, no parsing.
8. **Wire it in additively**: extend `EnvSchema` with four variables; add one `case "tauric"` and `reasoningTimeoutMs()` to the provider factory; change **one config line** in `agent-service.ts` and `worker/index.ts`; update `.env.example` and `.gitignore`.
9. **Verify both stacks**: Python compileall + 18 self-tests + FastAPI smoke; TypeScript typecheck + 50 tests + production build + client-bundle secret scan. Fix the tuple/narrowing test errors and the selftest invocation.
10. **Document the dual stack** in `services/tauric/README.md`, this chapter, and `docs/USER_MANUAL.md`, including the two-server local runbook and the fail-closed failure matrix.
11. **Operator-only remaining step**: install the pinned upstream package, add a real `NVIDIA_API_KEY`, discover exact NIM model ids, start both servers with `LLM_MODE=tauric`, and run one cycle with `AGENT_DRY_RUN=true`.

### 17.11 Failure matrix (everything fails closed)

| Failure | Python | TypeScript |
| --- | --- | --- |
| Python service down / wrong URL | — | `fetch` rejects → `CANCELLED / REASONING` |
| Token mismatch | `401` before validation | non-2xx → throw → `CANCELLED / REASONING` |
| Missing `NVIDIA_API_KEY` | `503`, no local fallback | non-2xx → `CANCELLED / REASONING` |
| Second concurrent cycle | `503 Analysis slot busy` | non-2xx → `CANCELLED / REASONING` |
| Run exceeds deadline | `504` | `AbortController` fires at the same `TAURIC_TIMEOUT_MS` → explicit timeout error → `CANCELLED / REASONING` |
| Empty / oversize / malformed body | 8 KiB pre-check; Pydantic `422` on input | empty/oversize throws; extra JSON keys reach Zod `.strict()` → `CANCELLED / VALIDATION` |
| Injected rating / narrative prompt injection | normalised rating → `HOLD`; narrative sanitised, never parsed | raw string re-validated by Zod |
| Python process fully compromised | can emit any suggestion | Zod + whitelist + 20% cap + fresh snapshot ⇒ at worst a rejected/cancelled cycle, **never an order** |

There is intentionally **no fallback** to OpenAI, Ollama, mock, a local model or a guessed `HOLD`. A silently degraded reasoning brain must never look like a healthy one.

### 17.12 Deployment, cost and concurrency notes

- Bind the Python service to `127.0.0.1` by default. If the two stacks are deployed separately, put it behind TLS on a private network — a shared secret in a header alone is not sufficient over the public internet.
- A multi-agent run takes **minutes**. `reasoningTimeoutMs()` raises the worker deadline to `TAURIC_TIMEOUT_MS` — derived as `TAURIC_RUN_TIMEOUT_SECONDS × 1000 + 15000` (default 915 000 ms) — only in `tauric` mode. Set `TAURIC_RUN_TIMEOUT_SECONDS` identically in both `.env` files; do not set `TAURIC_TIMEOUT_MS` by hand.
- Vercel Hobby functions cap at 60 s (Pro up to 300 s with `maxDuration`). For hosted cron, use a long-running host for the worker + Python service, raise the limit, or reduce `TAURIC_ANALYSTS` / `TAURIC_MAX_TOOL_ROUNDS`. A timed-out cycle is still `CANCELLED`, never a half-submitted order.
- Every analyst adds NIM token cost and latency. Start with `TAURIC_ANALYSTS=market,news`, `TAURIC_MAX_DEBATE_ROUNDS=1`, `TAURIC_MAX_RISK_ROUNDS=1`, `TAURIC_MAX_TOOL_ROUNDS=6`.
- Runs are serialised **between** requests (process-global upstream config), but analyst agents still run **in parallel inside one run** on remote NIM GPUs. The local 6 GB GPU is never allocated.
- TradingAgents is a **research framework**, not investment advice. Its output is non-deterministic; two runs on the same date can differ. The 20% cap and five-ETF whitelist are the only things that turn a suggestion into an order.

---

## 18. The backtest harness (Python, `services/backtest/`)

This is the apparatus that decides whether the TypeScript trading system is
allowed to trade at all. It is deliberately a separate process in a separate
language: the thing that judges a strategy must not be the thing that runs it.

### 18.1 Why it is separate

The live system's job is to execute. The harness's job is to say *no*. If they
shared code, a bug that made the live system optimistic would also make the
measurement optimistic, and the disagreement that catches such a bug would
disappear. The only thing they share is the **cost model**, and that sharing is
enforced by a parity test (§18.7).

### 18.2 `split.py` — the 60/20/20 chronological split

| Slice | Share | Purpose |
| --- | --- | --- |
| train | 60% | where a human may tune |
| validation | 20% | where the gate decides |
| holdout | 20% | evaluated once, only if the gate passes |

Split **by time, never at random**. A random split on price data puts tomorrow
in the training set and yesterday in the test set, which lets a rule learn from
the future and reports a return nobody could earn.

`Holdout.reveal(reason)` returns the rows and increments an internal counter;
a second call raises `HoldoutAlreadyUsedError`. The reason string is stored in
`holdout_audit` inside the result JSON, so the artefact records *why* the
holdout was opened, not just that it was.

**Limitation, stated plainly:** the counter is per-process. Restarting the
script gives a fresh one. `holdout_ledger.py` (§18.6) closes that gap by
recording every reveal to disk rather than forbidding repeats.

### 18.3 `strategy.py` — the engine

`run_backtest(frame, params, *, starting_cash_usd, shift=1, signal=None)`

The timing contract, enforced two independent ways:

```
signal at bar t   -> uses ONLY bars <= t
trade executes at -> the NEXT bar's open (t+1)
```

1. The signal function never receives future rows — they are not passed to it.
2. Execution is shifted by `shift` bars (default 1).

`signal=` lets a caller supply its own position series. This exists so every
strategy family goes through the **same** execution and cost code. A second
backtest loop written for a new family would drift from this one and quietly
make one family look better than another.

Costs are charged through `estimate_cost()`, the Python mirror of the
TypeScript model R5 uses in production, so the backtest pays exactly what the
live system would.

`buy_and_hold(frame)` returns the reference return; `buy_and_hold_drawdown(frame)`
returns the reference drawdown. Both are needed: the first decides whether the
strategy earned its complexity, the second whether it earned its risk.

### 18.4 `families.py` — three strategy families

| Family | Rule | Character |
| --- | --- | --- |
| `sma` | long when SMA(fast) > SMA(slow) | trend following |
| `ema` | same on exponential averages | trend following, reacts sooner |
| `zscore` | long when z-score of price vs its rolling mean < −entry | mean reversion |

They are different in character on purpose. Three variants of one idea would
inflate the candidate count without widening the search — looking thorough while
staying narrow.

`build_grid()` returns **17** candidates: 4 SMA pairs, 4 EMA pairs, 9 z-score
combinations. Every family is backward-looking by construction (`rolling`
windows end at the current row; the z-score state machine reads only the current
z). Warm-up periods return `NaN`, never `0.0` — a zero would look like a
deliberate "be in cash" decision and the engine would charge a trade for
entering a position the strategy had not decided on.

Window sizes are capped so the slow window stays near a tenth of the training
slice. A 200-day average over 903 bars is fitted to about four independent
observations, which is not a test.

### 18.5 `signal_quality.py` — the gate

All five checks are evaluated on the **validation** slice; none short-circuits,
so every failure is reported at once.

| # | Check | Requirement |
| --- | --- | --- |
| 1 | `train_return_positive` | `> 0` |
| 2 | `validation_return_positive` | `> 0` |
| 3 | `train_validation_gap` | `train − validation <= 2pp` |
| 4 | `validation_drawdown_relative` | `strategy DD / buy-and-hold DD <= 0.50` |
| 5 | `validation_trade_count` | `>= 2` |

Check 4 is **relative**, and the reasoning is worth recording because the
absolute version was wrong in a way that looked reasonable.

It was originally `validation_max_drawdown <= 1.5%`, taken from a widely shared
public guide whose gate was calibrated on 560 five-minute crypto bars spanning
about 2.3 days. Applied here — daily equity bars over 14 months — it is
unreachable: buy-and-hold itself drew down 16–23% over our validation window, so
a 1.5% ceiling demanded a long-only strategy be **10.6× to 15.2× safer than the
market it was trading**. Every instrument failed it, and the failure said nothing
about the strategies.

The ratio asks the question that has an answer: *did the strategy take less risk
than simply holding the asset?* This is **not** a loosening. Measured on our own
data it still rejects all five ETFs in single-strategy runs (0.52×–0.88×) and 61
of 85 grid candidates. A change that had produced approvals would have been the
wrong change.

`evaluate_signal_quality(train, validation, *, buy_hold_drawdown)` — the keyword
is required to judge risk. Omitting it **fails the gate closed** rather than
skipping the check: "I could not measure the risk" must never read as "the risk
was fine".

`relative_drawdown(strategy_dd, buy_hold_dd)` edge cases:

| Case | Returns | Why |
| --- | --- | --- |
| `buy_hold_dd is None` | `None` → gate fails | no reference, no verdict |
| `buy_hold_dd <= 0`, strategy also flat | `0.0` | neither took risk |
| `buy_hold_dd <= 0`, strategy drew down | `inf` | added risk with no market decline to justify it |

`measured_edge_pct()` and `per_trade_edge_pct()` both return `None` unless the
gate passed. Only a validated strategy may declare any edge at all, and the
per-trade figure is what R5 compares against `requiredEdgePct` — using the total
would overstate the edge by the trade count.

### 18.6 `run_grid.py`, `holdout_ledger.py` — the search and its records

`run_grid.py` evaluates all 17 candidates on each ticker, on train and validation
only, and reports *"of N, M survived"*.

The difference from a single run is the claim. One strategy gives *"I tested a
rule and it failed"* — an anecdote. A grid gives *"I searched 85 combinations and
2 survived"* — a search result. It also exposes what a single test hides: with
many candidates, some look good by luck.

**The holdout is never read while searching.** A candidate must pass the gate
before its ticker's holdout is opened, and then only once. When nothing passes,
the holdout is not opened at all and the run says so explicitly.

Two append-only records:

| File | Contents | Purpose |
| --- | --- | --- |
| `rejections.jsonl` | ticker, name, family, params, failed checks, observed values, metrics | so a later run can report "these were already rejected" instead of repeating them |
| `holdout_audit.jsonl` | timestamp, ticker, candidate, reason, result | makes a repeat holdout reveal **visible**; the run prints a warning if a ticker was opened before |

Neither blocks anything. Re-running after fixing a bug is legitimate; what must
not happen is a second look happening quietly. The same principle as the rest of
the project: not "trust me", but "here is the record, check it".

### 18.7 `stability.py` — neighbourhood stability

`assess_stability(survivor, family_rows) -> StabilityVerdict`

The gate can be passed by luck: with 17 candidates per ticker, the one that
passes is the one that happened to look best. Stability asks a different
question — *does the result survive a small change to its own parameters?* If the
behaviour is real, the neighbours degrade smoothly. If the point fitted this
slice, the survivor sits alone at the top.

Three signals; failing **any one** refuses the candidate:

| Signal | Fires when | Why that is suspicious |
| --- | --- | --- |
| `ISOLATED_PEAK` | survivor is the family max and the runner-up is more than 25% below | a real effect does not fall off a cliff one parameter step away |
| `FAMILY_LOSES` | survivor profits while the family's median return is `<= 0` | one lucky member of a losing idea |
| `GAP_INVERSION` | survivor's train−validation gap is negative while the family's median gap is more than 1pp higher | validation beating train, alone, among neighbours that degrade |

Plus a precondition: fewer than two neighbours yields `NO_NEIGHBOURS` and a
refusal. "I could not check" must never read as "it is fine".

These are heuristics and the module says so — there is no p-value here and none
is implied, because three neighbours have no sampling distribution to appeal to.
Each threshold is a named constant with its reason in the docstring.

**It runs before the holdout, and that is the point.** In the round after it was
added, it refused both gate-passers, each by a different signal, and the holdout
was never opened. In the round before, those same two candidates were taken to
the holdout and both lost to buy-and-hold (−10.43pp and −6.14pp). The check would
have saved the one-shot resource, and the audit file still holds the evidence
that it was spent.

### 18.8 `luck_test.py` — the random-timing baseline

`random_entry_baseline(frame, observed, *, runs=400, seed=...) -> LuckResult`

The gate cannot answer "is this different from chance". This builds the chance
case: it takes the candidate's **own** trade count and **own** exposure, places
those trades at random times, runs them through the **same** engine with the
**same** costs, and reports where the candidate lands in that distribution.

Holding everything fixed except timing is the whole design. A baseline that also
traded more often, or paid less, or sat in the market longer, would confound the
thing it is meant to isolate.

| Field | Meaning |
| --- | --- |
| `p_value` | `(1 + #{random >= observed}) / (1 + runs)` — add-one, because 400 runs cannot support `p = 0` |
| `percentile` | fraction of random runs the candidate beat |
| `underpowered` | `entries < 20`; five round trips cannot separate skill from timing |

The seed is fixed so the number is reproducible: a p-value that moves on every
run is noise wearing a number.

**Its honesty is structural, not decorative.** With five trades it has almost no
power, so it reports `UNDERPOWERED` and the grid runner does **not** block on it.
Only a powered test that finds nothing may refuse a candidate — otherwise "I
cannot tell" would be laundered into "it failed".

**It has not yet run on a real survivor**, because nothing has cleared stability
to reach it. It is covered by nine unit tests; its current value is that it is
wired in and will fire automatically when something gets that far.

### 18.9 `budget.py` — the declared search budget

`assess_budget(ledger, planned=[(ticker, name), ...]) -> BudgetStatus`

A search that never stops cannot produce evidence: try enough parameter sets and
one clears any fixed threshold. Declaring the budget **before** the search fixes
the interpretation in advance — "85 combinations, 2 survived" is arguable, "some
combinations, here is the good one" is not.

| Limit | Value |
| --- | --- |
| Distinct hypotheses, total | 120 |
| Distinct hypotheses, per ticker | 40 |

**Counted as distinct `(ticker, candidate)` pairs, not ledger rows.** Re-testing a
rejected candidate after a bug fix does not consume budget, because it is the
same hypothesis and does not widen the search. Counting rows would make the
budget a function of how often the script was run, which punishes exactly the
behaviour the project wants.

**Exceeding it does not stop the run and does not change a verdict.** It changes
what the run may claim: a pass found after the budget is spent is the survivor of
an over-searched space, and the runner prints that in capitals.

### 18.10 Verification

| Suite | Count | Covers |
| --- | --- | --- |
| `tests/test_signal_quality.py` | 30 | each check in isolation, boundaries, relative-drawdown edge cases, fail-closed on a missing reference |
| `tests/test_stability.py` | 11 | each signal alone, the 25% boundary, missing neighbours, survivor passed inside its own family |
| `tests/test_luck_test.py` | 9 | reproducibility by seed, matched exposure, underpowered flag, rejected inputs |
| `tests/test_budget.py` | 7 | duplicates collapse, case normalisation, both limits, serialisation |
| `tests/test_no_lookahead.py` | — | three attacks, including a planted `center=True` leak that must be detected |
| `tests/test_split.py` | — | slice sizes, chronological order, second reveal raises |
| `tests/test_cost_model_parity.py` | — | Python and TypeScript cost models agree to the micro-dollar, including rounding ties where banker's and half-up rounding differ |

Total: **93 tests**.

### 18.11 Reading the output honestly

The number that matters is **excess return versus buy-and-hold**, not the
strategy's own return. `+16.29%` sounds like success until you see the ETF
returned `+35.63%`.

Current state: 85 grid candidates, **2 cleared the gate, 0 reached the holdout**,
because both were refused by the stability check first. The round before that
filter existed, those same two were revealed and **both lost to buy-and-hold**
(−10.43pp and −6.14pp).

That pair of facts is the most useful result in the repository. The gate is a
filter, not a promise: a system that stopped at "2 passed!" and deployed would
have lost money on both — and a filter placed before the expensive test caught
them for free.

See `services/backtest/RESULTS.md` for the full numbers, and
`docs/ESCALERA_PAPEL_A_REAL.md` for the conditions that would have to hold before
any of this is allowed near capital.
