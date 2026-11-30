"""Deterministic projection: TradingAgents rating -> strict decision wire.

WHY THIS MODULE EXISTS
----------------------
``TradingAgentsGraph.propagate()`` returns ``(final_state, signal)``. The signal
is a five-tier *rating* ("Buy" / "Overweight" / "Hold" / "Underweight" /
"Sell") or the non-tradeable "REVIEW" sentinel; ``final_state`` contains long
free-text analyst and portfolio-manager reports. Neither is a sized order.

Our Next.js worker, however, only accepts exactly four keys:
``action``, ``ticker``, ``amount_usd``, ``rationale``.

So this module does the translation with three hard rules:

1. NO LLM OUTPUT IS USED FOR SIZING. ``amount_usd`` is a pure function of the
   trusted ``buyingPowerUsd`` and ``policy`` numbers plus the rating tier. A
   confident-sounding narrative cannot increase the order. (The TypeScript
   risk middleware re-derives the cap from a FRESH broker snapshot anyway.)
2. NEVER INVENT A TICKER. The result is always taken from ``allowedTickers``.
3. FAIL CLOSED. "REVIEW", unknown ratings, unparseable reports, uncovered
   sells, and dust-sized orders all collapse to HOLD with zero capital.

Everything this module produces is still UNTRUSTED on the TypeScript side:
the adapter returns the JSON as a raw string and Zod + ``evaluateRisk()`` are
the only things that can promote it to a ``BrokerOrder``.
"""

from __future__ import annotations

import re
from decimal import Decimal, ROUND_FLOOR
from typing import Literal

from .contracts import DecisionWire, MarketContext, TS_MIRROR_MAX_RATIONALE_CHARS

Action = Literal["BUY", "SELL", "HOLD"]

# Upstream vocabulary: tradingagents/agents/rating.py :: RATINGS_5_TIER
RATING_BUY = "buy"
RATING_OVERWEIGHT = "overweight"
RATING_HOLD = "hold"
RATING_UNDERWEIGHT = "underweight"
RATING_SELL = "sell"
RATING_REVIEW = "review"

# How much of the hard cap each bullish tier may suggest. This is a suggestion,
# not a permission: R2 in src/lib/risk-middleware.ts is the authority.
BUY_CAP_FRACTION: dict[str, Decimal] = {
    RATING_BUY: Decimal("1.00"),
    RATING_OVERWEIGHT: Decimal("0.50"),
}

_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_WHITESPACE = re.compile(r"\s+")
_MARKDOWN = re.compile(r"[`*_#>]{1,}")

_RATIONALE_BYTE_BUDGET = 4000  # keeps the whole raw JSON under the 8 KiB cap


def _dec(value: float) -> Decimal:
    """float -> Decimal via its shortest string representation (no binary noise)."""
    return Decimal(str(value))


def _floor_cents(value: Decimal) -> Decimal:
    """Floor to whole cents, matching ``allocationCapCents`` / ``notionalToCents``."""
    return (value * 100).to_integral_value(rounding=ROUND_FLOOR) / Decimal(100)


def _normalise_rating(raw: str) -> str:
    return (raw or "").strip().lower()


def _clean_narrative(text: str) -> str:
    """One line, no control characters, no markdown, no prompt-injection noise."""
    cleaned = _CONTROL_CHARS.sub(" ", text or "")
    cleaned = _MARKDOWN.sub("", cleaned)
    return _WHITESPACE.sub(" ", cleaned).strip()


def _truncate_utf8(text: str, max_bytes: int) -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    return encoded[:max_bytes].decode("utf-8", errors="ignore").rstrip()


def pick_ticker(context: MarketContext, analysis_ticker: str) -> str:
    """Return a ticker that is definitely in the caller's whitelist.

    TradingAgents analyses ONE instrument per run. We run it on a configured
    broad-market proxy (default SPY). If that proxy is not in the whitelist we
    fall back to the first allowed ticker rather than inventing a symbol.
    """
    wanted = analysis_ticker.strip().upper()
    allowed = [t.upper() for t in context.allowedTickers]
    chosen = wanted if wanted in allowed else allowed[0]
    # Ticker is also constrained by the Pydantic ``Ticker`` type; keep it
    # uppercase so canonicalisation on the TS side is a no-op.
    return chosen


def project(
    context: MarketContext,
    rating: str,
    narrative: str,
    *,
    analysis_ticker: str,
    rationale_chars: int = 600,
) -> tuple[DecisionWire, dict[str, object]]:
    """Translate a TradingAgents run into the strict four-key wire decision.

    Parameters
    ----------
    context:
        Validated ``MarketContext`` from the Next.js worker (trusted account
        snapshot, whitelist and policy numbers).
    rating:
        Second return value of ``TradingAgentsGraph.propagate()``. May be one
        of the five tiers, "REVIEW", or anything else (untrusted LLM output).
    narrative:
        ``final_state["final_trade_decision"]`` free text, used ONLY to build
        the human-readable rationale. Never parsed for numbers or instructions.
    analysis_ticker:
        Configured instrument to analyse; must be whitelisted or it is replaced.
    rationale_chars:
        Hard cap on the rationale length (further capped at 1000 by the schema).

    Returns
    -------
    ``(DecisionWire, meta)`` where ``meta`` is diagnostic only and is sent as
    response headers, never as extra JSON keys (Zod ``.strict()`` would reject
    them).
    """
    ticker = pick_ticker(context, analysis_ticker)
    cap = _floor_cents(_dec(context.buyingPowerUsd) * _dec(context.policy.maxAllocationPct))
    dust_floor = _floor_cents(_dec(context.policy.minOrderNotionalUsd))

    normalised = _normalise_rating(rating)
    requested_action: Action = "HOLD"
    amount = Decimal("0.00")

    if normalised in BUY_CAP_FRACTION:
        requested_action = "BUY"
        amount = _floor_cents(cap * BUY_CAP_FRACTION[normalised])
    elif normalised == RATING_SELL:
        # MVP is long-only: never emit an uncovered sell. R4 in the TS risk
        # middleware checks this again against a FRESH broker snapshot.
        held = next(
            (p for p in context.positions if p.ticker.strip().upper() == ticker),
            None,
        )
        if held is not None:
            requested_action = "SELL"
            amount = min(cap, _floor_cents(_dec(held.marketValueUsd)))
    # hold / underweight / review / unknown -> HOLD (fail closed)

    if requested_action != "HOLD" and (amount <= 0 or amount < dust_floor):
        # A sub-$1 "BUY" would be rejected as a dust order by R3. Returning
        # HOLD is the graceful, capital-neutral outcome instead of a REJECTED
        # cycle caused by our own suggestion.
        requested_action = "HOLD"
        amount = Decimal("0.00")

    prefix = f"[TradingAgents/NIM rating={rating or 'REVIEW'} ticker={ticker}] "
    limit = max(80, min(rationale_chars, TS_MIRROR_MAX_RATIONALE_CHARS))
    body = _clean_narrative(narrative)
    if not body:
        body = "No portfolio-manager narrative was returned; defaulting to no action."
    rationale = _truncate_utf8(
        (prefix + body)[:limit].rstrip(), _RATIONALE_BYTE_BUDGET
    )
    if not rationale:
        rationale = prefix.strip()

    decision = DecisionWire(
        action=requested_action,
        ticker=ticker,
        amount_usd=float(amount),
        rationale=rationale,
    )

    meta: dict[str, object] = {
        "rating": rating or "REVIEW",
        "ticker": ticker,
        "capUsd": float(cap),
        "dustFloorUsd": float(dust_floor),
        "projectedAction": requested_action,
        "narrativeChars": len(narrative),
    }
    return decision, meta
