"""Fail-fast configuration for the TradingAgents bridge.

Two rules drive this module:

1. NOTHING here is a risk control. The 20% cap, the ETF whitelist and the
   dust-order floor live in ``src/lib/config.ts`` and are re-enforced by the
   Zod middleware + risk middleware in the Next.js process. Values mirrored
   here are only used to produce a *reasonable suggestion*. A compromised or
   misconfigured Python service cannot widen the trading limits.

2. All heavy LLM inference MUST go to NVIDIA NIM. The local machine has only
   6 GB of VRAM, so no local model is ever constructed. We deliberately do
   NOT read or set OPENAI_API_KEY / OLLAMA_BASE_URL: if the NIM key is
   missing the endpoint fails closed with 503 instead of silently falling
   back to another provider or to a local model.

The TRADINGAGENTS_* filesystem variables are set here, BEFORE the upstream
package is imported (``DEFAULT_CONFIG`` is built at import time), so reports,
caches and the memory log stay inside this service's own data directory.
"""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

logger = logging.getLogger(__name__)

SERVICE_DIR = Path(__file__).resolve().parent
DATA_DIR = SERVICE_DIR / ".data"

# The official NVIDIA NIM OpenAI-compatible endpoint. Upstream TradingAgents
# registers this exact URL under the provider name "nvidia" (see
# tradingagents/llm_clients/openai_client.py :: OPENAI_COMPATIBLE_PROVIDERS).
NIM_BASE_URL = "https://integrate.api.nvidia.com/v1"

# ``api_key_env.py`` maps provider "nvidia" -> this variable.
NIM_KEY_ENV = "NVIDIA_API_KEY"

VALID_ANALYSTS = ("market", "social", "news", "fundamentals")
_TICKER_RE = re.compile(r"^[A-Za-z]{1,5}$")

# --- Cross-process deadline contract -------------------------------------
# Mirrors TAURIC_TIMEOUT_MARGIN_MS in src/lib/config.ts. The TS worker gives a
# run (run_timeout_seconds * 1000 + margin) ms before it aborts; this service
# gives up at run_timeout_seconds so it can answer with a structured 504 first.
# Keep these two numbers equal. A mismatch is not unsafe -- the TS abort still
# stops the wait -- but it downgrades the error from "which analyst stage ran
# long" to a bare timeout.
TS_TIMEOUT_MARGIN_SECONDS = 15
# Headroom that must remain inside the margin after the longest possible queue
# wait, covering HTTP round trip and the decision projection on the TS side.
QUEUE_MARGIN_HEADROOM_SECONDS = 5


def _env(name: str, default: str) -> str:
    value = os.environ.get(name)
    return default if value is None or value.strip() == "" else value.strip()


def _int(name: str, default: int, low: int, high: int) -> int:
    raw = _env(name, str(default))
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer, got {raw!r}") from exc
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}, got {value}")
    return value


def _float(name: str, default: float, low: float, high: float) -> float:
    raw = _env(name, str(default))
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number, got {raw!r}") from exc
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}, got {value}")
    return value


@dataclass(frozen=True)
class Settings:
    """Immutable, validated service configuration."""

    service_token: str
    nvidia_api_key: str
    nim_base_url: str
    nim_quick_model: str
    nim_deep_model: str
    analysis_ticker: str
    analysts: tuple[str, ...]
    run_timeout_seconds: float
    queue_timeout_seconds: float
    rationale_chars: int
    max_debate_rounds: int
    max_risk_rounds: int
    max_tool_rounds: int
    temperature: float
    host: str
    port: int
    data_dir: Path

    @property
    def nim_key_configured(self) -> bool:
        return bool(self.nvidia_api_key)


def _prepare_upstream_environment(data_dir: Path) -> None:
    """Pin upstream file locations before importing ``tradingagents``.

    ``tradingagents.default_config.DEFAULT_CONFIG`` is constructed at module
    import time from these environment variables. Setting them here keeps the
    memory log, checkpoints and reports out of the operator's home directory
    and makes the service self-contained.
    """
    data_dir.mkdir(parents=True, exist_ok=True)
    defaults = {
        "TRADINGAGENTS_RESULTS_DIR": str(data_dir / "logs"),
        "TRADINGAGENTS_CACHE_DIR": str(data_dir / "cache"),
        "TRADINGAGENTS_MEMORY_LOG_PATH": str(data_dir / "memory" / "trading_memory.md"),
        # No terminal is attached to a REST request; suppress the CLI-only
        # background update check.
        "TRADINGAGENTS_NO_UPDATE_CHECK": "1",
    }
    for key, value in defaults.items():
        os.environ.setdefault(key, value)


def load_settings() -> Settings:
    """Load ``services/tauric/.env`` and validate every value.

    Raises immediately on a missing service token: an unauthenticated
    reasoning endpoint must never start. A missing NIM key does NOT stop the
    process (``/health`` and the offline self-test still work), but the
    decision endpoint refuses every request with 503 while it is absent.
    """
    load_dotenv(SERVICE_DIR / ".env", override=False)

    service_token = _env("TAURIC_SERVICE_TOKEN", "")
    if not service_token:
        raise RuntimeError(
            "TAURIC_SERVICE_TOKEN is required. Copy services/tauric/.env.example "
            "to services/tauric/.env and set a long random shared secret. "
            "Refusing to start an unauthenticated reasoning endpoint."
        )

    nim_base_url = _env("NVIDIA_NIM_BASE_URL", NIM_BASE_URL).rstrip("/")
    # SECURITY: the NIM key is a bearer credential. Pinning the exact host
    # prevents a typo or an injected .env from exfiltrating it to a relay.
    if nim_base_url != NIM_BASE_URL:
        raise RuntimeError(
            f"NVIDIA_NIM_BASE_URL must be exactly {NIM_BASE_URL}. "
            f"Got {nim_base_url!r}. Refusing to send the NIM key elsewhere."
        )

    analysis_ticker = _env("TAURIC_ANALYSIS_TICKER", "SPY").upper()
    if not _TICKER_RE.match(analysis_ticker):
        raise RuntimeError("TAURIC_ANALYSIS_TICKER must be 1-5 letters (e.g. SPY).")

    raw_analysts = _env("TAURIC_ANALYSTS", "market,news").lower()
    analysts = tuple(a.strip() for a in raw_analysts.split(",") if a.strip())
    unknown = [a for a in analysts if a not in VALID_ANALYSTS]
    if not analysts or unknown:
        raise RuntimeError(
            f"TAURIC_ANALYSTS must be a comma-separated subset of {VALID_ANALYSTS}; "
            f"unknown entries: {unknown or 'empty list'}"
        )

    quick_model = _env("NVIDIA_NIM_QUICK_MODEL", "meta/llama-3.1-8b-instruct")
    deep_model = _env("NVIDIA_NIM_DEEP_MODEL", "meta/llama-3.3-70b-instruct")
    for label, model in (("NVIDIA_NIM_QUICK_MODEL", quick_model), ("NVIDIA_NIM_DEEP_MODEL", deep_model)):
        if not model or len(model) > 128 or "\n" in model:
            raise RuntimeError(f"{label} must be a single NIM model id (<=128 chars).")

    data_dir = Path(_env("TAURIC_DATA_DIR", str(DATA_DIR))).resolve()
    _prepare_upstream_environment(data_dir)

    # Default MUST equal TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT in src/lib/config.ts
    # and the value in .env.example. It was previously 300 while .env.example
    # said 900, so an unset variable produced a silent 3x drift between the two
    # processes -- the root cause of the Step 3 CANCELLED/REASONING storm.
    run_timeout_seconds = _float("TAURIC_RUN_TIMEOUT_SECONDS", 900.0, 10.0, 3600.0)
    queue_timeout_seconds = _float("TAURIC_QUEUE_TIMEOUT_SECONDS", 10.0, 1.0, 120.0)

    # The TS deadline is derived as run + margin. Warn (never fail) when the
    # margin cannot absorb this queue wait, so an operator who raises
    # TAURIC_QUEUE_TIMEOUT_SECONDS learns that TAURIC_TIMEOUT_MS must grow too.
    if queue_timeout_seconds + QUEUE_MARGIN_HEADROOM_SECONDS > TS_TIMEOUT_MARGIN_SECONDS:
        logger.warning(
            "TAURIC_QUEUE_TIMEOUT_SECONDS=%.0fs exceeds the TS deadline's %.0fs "
            "margin (minus %.0fs for the HTTP round trip). A run that waits for "
            "the lock could still be aborted by Next.js before this service "
            "answers. Set TAURIC_TIMEOUT_MS=%d explicitly to keep the 504 first.",
            queue_timeout_seconds,
            TS_TIMEOUT_MARGIN_SECONDS,
            QUEUE_MARGIN_HEADROOM_SECONDS,
            int((run_timeout_seconds + queue_timeout_seconds + QUEUE_MARGIN_HEADROOM_SECONDS) * 1000),
        )

    return Settings(
        service_token=service_token,
        # Read through os.environ (not _env) so a blank value is unambiguously
        # "not configured" and the endpoint fails closed.
        nvidia_api_key=os.environ.get(NIM_KEY_ENV, "").strip(),
        nim_base_url=nim_base_url,
        nim_quick_model=quick_model,
        nim_deep_model=deep_model,
        analysis_ticker=analysis_ticker,
        analysts=analysts,
        run_timeout_seconds=run_timeout_seconds,
        queue_timeout_seconds=queue_timeout_seconds,
        rationale_chars=_int("TAURIC_RATIONALE_CHARS", 600, 80, 1000),
        max_debate_rounds=_int("TAURIC_MAX_DEBATE_ROUNDS", 1, 1, 5),
        max_risk_rounds=_int("TAURIC_MAX_RISK_ROUNDS", 1, 1, 5),
        max_tool_rounds=_int("TAURIC_MAX_TOOL_ROUNDS", 6, 1, 20),
        temperature=_float("TAURIC_TEMPERATURE", 0.0, 0.0, 2.0),
        host=_env("TAURIC_HOST", "127.0.0.1"),
        port=_int("TAURIC_PORT", 8000, 1, 65535),
        data_dir=data_dir,
    )
