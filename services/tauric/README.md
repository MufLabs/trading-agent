# TradingAgents / NVIDIA NIM reasoning bridge

A **separate Python REST service** that adds the multi-agent analytical power of
[TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents) to the
existing Next.js Autonomous Trading Agent MVP **without rewriting the app**.

```
Next.js (TypeScript)                         Python (FastAPI)                    Cloud
┌───────────────────────────┐              ┌────────────────────────┐        ┌──────────────┐
│ runTradingCycle()         │  MarketContext│ POST /v1/decision      │        │ NVIDIA NIM   │
│  Gate 0..6, Zod, risk     │ ────────────▶ │ TradingAgentsGraph     │ ─────▶ │ integrate.   │
│ createReasoningClient()   │              │  analysts (parallel)   │        │ api.nvidia.  │
│  → TauricReasoningClient  │ ◀──────────── │  researchers / trader  │ ◀───── │ com/v1       │
│ Alpaca PAPER / Supabase   │  4-key JSON   │  risk + portfolio mgr  │        │ (NO local    │
│ UI + Kill Switch          │  (untrusted)  │  ↓ projection.py       │        │  GPU needed) │
└───────────────────────────┘              └────────────────────────┘        └──────────────┘
```

**The Python service is a reasoning adapter, not a trading system.** It has no Alpaca
keys, no Supabase client, no order type, no kill switch and no database. It returns a
*suggestion*. The Next.js worker parses it as an untrusted raw string, runs the Zod
`.strict()` trust boundary and the pure `evaluateRisk()` middleware on a **fresh**
broker snapshot. The 20% cap, the five-ETF whitelist and the $1 dust floor remain
compiled TypeScript constants. A fully compromised Python process still cannot place
or enlarge an order.

---

## 1. Why NVIDIA NIM

The local machine has **6 GB of VRAM**; a local 70B model would OOM immediately and
even a quantised 8B model would leave no room for concurrent agents. TradingAgents
v0.7.x has a **native `nvidia` provider** in its OpenAI-compatible registry:

| Upstream fact | Value |
| --- | --- |
| Provider key | `"nvidia"` (`OPENAI_COMPATIBLE_PROVIDERS` in `llm_clients/openai_client.py`) |
| Default endpoint | `https://integrate.api.nvidia.com/v1` |
| API key env var | `NVIDIA_API_KEY` (`llm_clients/api_key_env.py`) |
| Model catalogue | `"nvidia": _CUSTOM_ONLY` — you must supply an exact model id |
| Quick tier | analysts, researchers, debaters, trader |
| Deep tier | research manager + portfolio manager |

`config.py` pins the endpoint to that exact host so a typo cannot exfiltrate the key.
`engine.py` forces **both** tiers (`quick_think_provider` and `deep_think_provider`)
to `nvidia`. There is no local-model branch and no silent fallback: if
`NVIDIA_API_KEY` is missing, `POST /v1/decision` returns **503** and no analysis runs.

Within one run the analyst agents execute **in parallel** on remote NIM GPUs. The
service serialises *runs* (one `asyncio.Lock`) only because `TradingAgentsGraph`
calls process-global `set_config()` and owns a memory log — a correctness measure,
not a VRAM measure. The blocking graph runs in `run_in_executor()`, so `/health`
stays responsive.

---

## 2. Install

Python **3.11+** is required by upstream. From the repository root:

```bash
# Windows
python -m venv services/tauric/.venv
services/tauric/.venv/Scripts/python -m pip install -r services/tauric/requirements.txt

# macOS / Linux
python3 -m venv services/tauric/.venv
source services/tauric/.venv/bin/activate
pip install -r services/tauric/requirements.txt
```

`requirements.txt` pins TradingAgents to commit
`9fa1196fffbcfd9de5146d2dd2869df84ab99838` (main, 2026-11-04) so the provider
registry, `propagate()` signature and rating scale cannot drift silently.

Copy the template and fill it in:

```bash
cp services/tauric/.env.example services/tauric/.env
```

Before the first run, discover the exact model ids your key can access:

```bash
curl -H "Authorization: Bearer $NVIDIA_API_KEY" \
     https://integrate.api.nvidia.com/v1/models
```

Pick two **tool/function-calling capable** models (TradingAgents' analysts call
tools) and set `NVIDIA_NIM_QUICK_MODEL` / `NVIDIA_NIM_DEEP_MODEL` to their exact
`id` values. The defaults (`meta/llama-3.1-8b-instruct`,
`meta/llama-3.3-70b-instruct`) are examples; NIM's catalogue rotates.

> `TAURIC_SERVICE_TOKEN` must be **identical** to `TAURIC_SERVICE_TOKEN` in the
> Next.js `.env` / `.env.local`. The service refuses to start without it.

---

## 3. Run (two servers)

Terminal A — Python reasoning service:

```bash
python -m uvicorn services.tauric.main:app --host 127.0.0.1 --port 8000
# or: python -m services.tauric.main  (see note below)
curl http://127.0.0.1:8000/health
```

Terminal B — Next.js app:

```bash
# .env.local
LLM_MODE=tauric
TAURIC_BASE_URL=http://127.0.0.1:8000
TAURIC_SERVICE_TOKEN=<same value as the Python .env>
TAURIC_RUN_TIMEOUT_SECONDS=900
npm run dev
```

Order matters: start Python first, then Next.js. A cycle with Python down is
`CANCELLED / REASONING` — **no order is placed**. That is the intended fail-closed
behaviour; kill switches and risk rules never depend on this service.

> `python -m services.tauric.main` does not start Uvicorn by itself — use the
> `uvicorn ... :app` command above. The module is intentionally import-only so
> tests and `/health` can be exercised without binding a port.

---

## 4. HTTP contract

### `GET /health` (no auth)

```json
{
  "ok": true, "service": "tauric-bridge", "version": "0.3.0",
  "provider": "nvidia",
  "nimBaseUrl": "https://integrate.api.nvidia.com/v1",
  "nimQuickModel": "meta/llama-3.1-8b-instruct",
  "nimDeepModel": "meta/llama-3.3-70b-instruct",
  "analysisTicker": "SPY", "analysts": ["market", "news"],
  "nvidiaKeyConfigured": true, "serviceTokenConfigured": true,
  "runTimeoutSeconds": 300.0, "singleFlight": true, "graphImport": "ok"
}
```

Never returns a key, a token or account data.

### `POST /v1/decision`

Headers: `Content-Type: application/json`, `X-Tauric-Token: <shared secret>`.
Body = **exactly** the TypeScript `MarketContext` (unknown keys are rejected):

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

Response = **exactly four keys**, matching Zod `DecisionWireSchema`:

```json
{
  "action": "BUY",
  "ticker": "SPY",
  "amount_usd": 2.0,
  "rationale": "[TradingAgents/NIM rating=Buy ticker=SPY] Portfolio manager ..."
}
```

Diagnostic headers: `X-Tauric-Provider`, `X-Tauric-Model`, `X-Tauric-Rating`,
`X-Tauric-Ticker`, `X-Tauric-Latency-Ms`, `Cache-Control: no-store`.

curl:

```bash
curl -s -X POST http://127.0.0.1:8000/v1/decision \
  -H 'content-type: application/json' \
  -H "X-Tauric-Token: $TAURIC_SERVICE_TOKEN" \
  -d '{"asOf":"2026-11-05T20:00:00.000Z","buyingPowerUsd":10,"equityUsd":10,"positions":[],"allowedTickers":["VOO","QQQ","SCHD","DIA","SPY"],"policy":{"maxAllocationPct":0.2,"minOrderNotionalUsd":1}}'
```

| Status | Meaning |
| --- | --- |
| `200` | Strict decision produced (may be `HOLD`) |
| `401` | Missing / wrong shared secret |
| `422` | `MarketContext` failed Pydantic validation (version skew) |
| `500` | Opaque internal error, see logs |
| `502` | Upstream graph / NIM failure (redacted message) |
| `503` | No NIM key, or the single-flight slot is busy |
| `504` | Run exceeded `TAURIC_RUN_TIMEOUT_SECONDS` |

---

## 5. Rating → decision projection

`TradingAgentsGraph.propagate()` returns `(final_state, signal)`, where `signal` is
one of the five tiers or `"REVIEW"` — **not** a sized order. `projection.py` performs
a deterministic, fail-closed translation:

| Upstream rating | Emitted action | `amount_usd` |
| --- | --- | --- |
| `Buy` | `BUY` | 100% of `floor(buyingPower × maxAllocationPct)` → **$2.00** on $10 |
| `Overweight` | `BUY` | 50% of the cap → **$1.00** on $10 |
| `Hold` | `HOLD` | `0` |
| `Underweight` | `HOLD` | `0` (MVP is long-only) |
| `Sell` | `SELL` **only if a covered position exists** | `min(cap, held market value)`, else `HOLD` |
| `REVIEW` / unknown / injected text | `HOLD` | `0` |
| Any result below the $1 dust floor | `HOLD` | `0` |

The free-text `final_trade_decision` is used **only** to build the rationale:
control characters and markdown are stripped, whitespace collapsed, and the result
truncated (`TAURIC_RATIONALE_CHARS`, max 1000 / 4000 bytes). **No number, ticker or
instruction is ever read from it.** The ticker always comes from `allowedTickers`.

---

## 6. Files

| File | Responsibility |
| --- | --- |
| `config.py` | Load/validate `.env`, pin NIM host, set `TRADINGAGENTS_*` data paths before upstream import |
| `contracts.py` | Pydantic mirrors of the TS `MarketContext` and `DecisionWireSchema` (`extra="forbid"`) |
| `engine.py` | Build `TradingAgentsGraph` with both tiers on NIM, pass `PortfolioContext`, call `propagate()` |
| `projection.py` | Pure deterministic rating → four-key JSON |
| `main.py` | FastAPI app, timing-safe auth, single-flight lock, deadlines, redaction, `/health` |
| `selftest.py` | 18 offline checks, no key / no network / no FastAPI |
| `requirements.txt` | Pinned upstream commit + FastAPI/Uvicorn/Pydantic |
| `.env.example` | All Python-side variables |

Run the offline self-test (only needs `pydantic` + `python-dotenv`):

```bash
python -m services.tauric.selftest
```

---

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `TAURIC_SERVICE_TOKEN is required` on startup | Copy `.env.example` → `.env` and set a long random value |
| `503 NVIDIA_API_KEY is not configured` | Set `NVIDIA_API_KEY=nvapi-...` in `services/tauric/.env`, restart Uvicorn |
| `NVIDIA_NIM_BASE_URL must be exactly ...` | Restore `https://integrate.api.nvidia.com/v1`; the key is host-pinned on purpose |
| `502 ... model not found` / `404` from NIM | List `/v1/models` and copy exact ids into the two model variables |
| Analysts produce tool-call errors | Use tool/function-calling capable NIM models; a plain completion model will not work |
| `504 TradingAgents exceeded 900s` | Raise `TAURIC_RUN_TIMEOUT_SECONDS` here (the Next.js deadline follows automatically); reduce `TAURIC_ANALYSTS` / `TAURIC_MAX_TOOL_ROUNDS` |
| `CANCELLED / REASONING` in the dashboard | Python service down, wrong `TAURIC_BASE_URL`, token mismatch, or timeout. No order was placed |
| `CANCELLED / VALIDATION` in the dashboard | Response shape drifted between the two stacks. Re-run the self-test and compare `contracts.py` with `decision-schema.ts` |
| Slow first run | yfinance / news / SEC EDGAR fetches plus a cold NIM model. Expected |
| Out of memory on the local GPU | Impossible by design — nothing loads a local model. Check that no other process is using VRAM |

---

## 8. Deployment notes

* Bind to `127.0.0.1` (default). If the two stacks are deployed separately, put
  the service behind TLS on a private network; the shared secret in a header is
  not sufficient over the public internet.
* A multi-agent run takes **minutes**, while the default `LLM_TIMEOUT_MS` in the
  Next.js worker is 20 s. `LLM_MODE=tauric` switches the worker to a deadline
  **derived** from this service's value via `reasoningTimeoutMs()`:
  `TAURIC_RUN_TIMEOUT_SECONDS * 1000 + 15 000` ms (default 915 000). Set only
  `TAURIC_RUN_TIMEOUT_SECONDS`, identically in both `.env` files.
* Vercel serverless functions have a maximum duration (60 s on Hobby, up to
  300 s on Pro with `maxDuration`). For hosted cron either raise the limit,
  reduce the analyst set, or run the Python service + worker on a long-running
  host. A timed-out cycle is still `CANCELLED` — never a half-submitted order.
* TradingAgents is a **research framework**, not investment advice. Its output is
  non-deterministic; two runs on the same date can differ.
