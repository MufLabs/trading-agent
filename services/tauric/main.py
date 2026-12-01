"""FastAPI entry point for the TradingAgents / NVIDIA NIM reasoning bridge.

Run locally:

    python -m uvicorn services.tauric.main:app --host 127.0.0.1 --port 8000

Endpoints
---------
``GET  /health``                 no auth, no secrets, cheap readiness probe.
``GET  /``                      tiny service banner.
``POST /v1/decision``            requires ``X-Tauric-Token``; body is exactly
                                the TS ``MarketContext``; returns exactly the
                                four-key strict decision JSON.

The bridge is a REASONING adapter only. It has no Alpaca keys, no Supabase
client, no order type and no kill-switch capability. Even if this process is
fully compromised, the worst it can do is return a suggestion that the
Next.js Zod + risk middleware will reject.
"""

from __future__ import annotations

import asyncio
import hmac
import importlib.util
import logging
import re
import time
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from .config import load_settings
from .contracts import DecisionWire, HealthReport, MarketContext, TS_MIRROR_MAX_RAW_OUTPUT_BYTES
from .engine import TauricEngine

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("tauric.bridge")

SERVICE_VERSION = "0.3.0"
_SECRET_PATTERNS = (
    re.compile(r"(nvapi-[A-Za-z0-9_\-]{8,})", re.IGNORECASE),
    re.compile(r"(sk-[A-Za-z0-9_\-]{8,})", re.IGNORECASE),
    re.compile(r"(Bearer\s+\S+)", re.IGNORECASE),
    re.compile(r"((?:api[_-]?key|secret|token)\s*[:=]\s*\S+)", re.IGNORECASE),
)


def redact(text: object) -> str:
    """Strip anything key-shaped before an error leaves the process."""
    value = str(text)
    for pattern in _SECRET_PATTERNS:
        value = pattern.sub("[REDACTED]", value)
    return value[:500]


def header_safe(value: object, limit: int = 120) -> str:
    """HTTP headers must be latin-1 safe; LLM-derived text is untrusted."""
    cleaned = "".join(ch if 32 <= ord(ch) < 127 else " " for ch in str(value))
    return " ".join(cleaned.split())[:limit]


def _settings(request: Request):
    return request.app.state.settings


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # Fail fast: a missing TAURIC_SERVICE_TOKEN raises here and the server
    # never starts an unauthenticated endpoint.
    settings = load_settings()
    app.state.settings = settings
    app.state.engine = TauricEngine(settings)
    # SINGLE FLIGHT. TradingAgentsGraph mutates process-global config; two
    # overlapping runs would corrupt each other. NVIDIA NIM still serves the
    # parallel analyst agents inside ONE run, so no VRAM is used locally.
    app.state.run_lock = asyncio.Lock()
    logger.info(
        "tauric bridge ready: provider=nvidia endpoint=%s quick=%s deep=%s analysts=%s "
        "nim_key_configured=%s",
        settings.nim_base_url,
        settings.nim_quick_model,
        settings.nim_deep_model,
        ",".join(settings.analysts),
        settings.nim_key_configured,
    )
    yield


app = FastAPI(
    title="TradingAgents / NVIDIA NIM reasoning bridge",
    version=SERVICE_VERSION,
    description="Strict-JSON multi-agent analysis for the Next.js trading agent.",
    lifespan=lifespan,
)


@app.exception_handler(Exception)
async def unhandled_error(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("unhandled bridge error: %s", redact(exc))
    # Deliberately opaque: provider errors can echo request headers.
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal reasoning error. See the service logs."},
    )


def require_service_token(request: Request, provided: str | None) -> None:
    """Timing-safe shared-secret check. No dev-mode bypass exists."""
    expected = _settings(request).service_token
    if not provided or not hmac.compare_digest(
        provided.encode("utf-8", errors="ignore"), expected.encode("utf-8")
    ):
        raise HTTPException(status_code=401, detail="Unauthorized")


@app.middleware("http")
async def reject_unauthenticated_decisions(request: Request, call_next):
    """Authenticate BEFORE FastAPI parses/validates the request body.

    Without this, an anonymous caller could probe the Pydantic schema (and get
    a 422 instead of a 401) without ever presenting the shared secret. The
    endpoint repeats the check as defense in depth.
    """
    if request.url.path == "/v1/decision" and request.method == "POST":
        settings = getattr(request.app.state, "settings", None)
        if settings is None:
            return JSONResponse(
                status_code=503, content={"detail": "Bridge is still starting."}
            )
        provided = request.headers.get("x-tauric-token")
        if not provided or not hmac.compare_digest(
            provided.encode("utf-8", errors="ignore"),
            settings.service_token.encode("utf-8"),
        ):
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
    return await call_next(request)


@app.get("/")
async def root() -> dict[str, str]:
    return {"service": "tauric-bridge", "version": SERVICE_VERSION, "docs": "/docs"}


@app.get("/health", response_model=HealthReport)
async def health(request: Request) -> HealthReport:
    """Readiness probe. Never contains a key, a token or account data."""
    settings = _settings(request)
    graph_import = "ok" if importlib.util.find_spec("tradingagents") is not None else "not installed"
    return HealthReport(
        ok=True,
        service="tauric-bridge",
        version=SERVICE_VERSION,
        provider="nvidia",
        nimBaseUrl=settings.nim_base_url,
        nimQuickModel=settings.nim_quick_model,
        nimDeepModel=settings.nim_deep_model,
        analysisTicker=settings.analysis_ticker,
        analysts=list(settings.analysts),
        nvidiaKeyConfigured=settings.nim_key_configured,
        serviceTokenConfigured=True,
        runTimeoutSeconds=settings.run_timeout_seconds,
        singleFlight=True,
        graphImport=graph_import,
    )


@app.post("/v1/decision", response_model=DecisionWire)
async def decide(
    context: MarketContext,
    request: Request,
    response: Response,
    x_tauric_token: str | None = Header(default=None),
) -> DecisionWire:
    """One multi-agent analysis -> one strict four-key JSON decision.

    The response is UNTRUSTED data from the Next.js application's point of
    view. It is returned as raw text there and re-validated by Zod +
    ``evaluateRisk()``; nothing in this service can bypass those gates.
    """
    settings = _settings(request)
    require_service_token(request, x_tauric_token)

    # FAIL CLOSED: no NIM key => no analysis. Never fall back to a local model
    # (6 GB VRAM) or to another provider's key.
    if not settings.nim_key_configured:
        raise HTTPException(
            status_code=503,
            detail="NVIDIA_API_KEY is not configured. Refusing to reason locally.",
        )

    engine: TauricEngine = request.app.state.engine
    lock: asyncio.Lock = request.app.state.run_lock
    started = time.monotonic()

    try:
        await asyncio.wait_for(lock.acquire(), timeout=settings.queue_timeout_seconds)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Analysis slot busy; retry on the next cycle. No decision was produced.",
        ) from exc

    try:
        loop = asyncio.get_running_loop()
        decision, meta = await asyncio.wait_for(
            loop.run_in_executor(None, engine.run, context),
            timeout=settings.run_timeout_seconds,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=504,
            detail=(
                f"TradingAgents exceeded {settings.run_timeout_seconds:.0f}s. "
                "Raise TAURIC_RUN_TIMEOUT_SECONDS here; the Next.js deadline "
                "follows automatically (TAURIC_RUN_TIMEOUT_SECONDS + margin), or "
                "reduce TAURIC_ANALYSTS / TAURIC_MAX_TOOL_ROUNDS."
            ),
        ) from exc
    except Exception as exc:
        logger.warning("analysis failed: %s", redact(exc))
        raise HTTPException(
            status_code=502,
            detail=f"TradingAgents analysis failed: {redact(exc)}",
        ) from exc
    finally:
        lock.release()

    # Defense in depth: the TS worker caps raw LLM output at 8 KiB. A payload
    # larger than that would be cancelled anyway, so fail here with a clear
    # message instead of producing a mysterious VALIDATION cancellation.
    payload_bytes = len(decision.model_dump_json().encode("utf-8"))
    if payload_bytes > TS_MIRROR_MAX_RAW_OUTPUT_BYTES:
        raise HTTPException(
            status_code=502,
            detail="Projected decision exceeds the 8 KiB raw-output cap.",
        )

    response.headers["X-Tauric-Provider"] = "nvidia-nim"
    response.headers["X-Tauric-Model"] = header_safe(meta.get("deepModel", "unknown"))
    response.headers["X-Tauric-Rating"] = header_safe(meta.get("rating", "REVIEW"))
    response.headers["X-Tauric-Ticker"] = header_safe(meta.get("ticker", ""))
    response.headers["X-Tauric-Latency-Ms"] = str(int((time.monotonic() - started) * 1000))
    response.headers["Cache-Control"] = "no-store"
    logger.info(
        "decision action=%s ticker=%s rating=%s latency_ms=%d",
        decision.action,
        decision.ticker,
        header_safe(meta.get("rating", "REVIEW")),
        int((time.monotonic() - started) * 1000),
    )
    return decision
