"""Wire contracts shared with the TypeScript application.

These Pydantic models MIRROR (they do not replace) the Zod schemas in
``src/lib/decision-schema.ts`` and the ``MarketContext`` interface in
``src/lib/ports.ts``. The TypeScript side treats everything this service
returns as an untrusted raw string and re-runs ``TradeDecisionSchema.safeParse``
plus ``evaluateRisk()``. That second, independent validation is the real
guardrail; this file only prevents our own service from emitting nonsense.

Keep the two sets of constraints in sync. If you change a bound here, change
``src/lib/config.ts`` / ``decision-schema.ts`` too (and vice versa).
"""

from __future__ import annotations

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

# --- Mirrors of hardcoded TypeScript constants (NOT authoritative) ----------
# src/lib/config.ts
TS_MIRROR_MAX_RATIONALE_CHARS = 1000
TS_MIRROR_MAX_RAW_OUTPUT_BYTES = 8 * 1024

Ticker = Annotated[
    str,
    StringConstraints(min_length=1, max_length=5, pattern=r"^[A-Za-z]{1,5}$"),
]

Money = Annotated[float, Field(ge=0)]


class PositionSnapshot(BaseModel):
    """Mirrors ``PositionSnapshot`` in src/lib/ports.ts."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    ticker: Annotated[
        str,
        StringConstraints(min_length=1, max_length=12, pattern=r"^[A-Za-z0-9.\-]{1,12}$"),
    ]
    quantity: Money
    marketValueUsd: Money


class Policy(BaseModel):
    """The two risk numbers the worker sends in ``MarketContext.policy``."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    maxAllocationPct: Annotated[float, Field(gt=0, le=1)]
    minOrderNotionalUsd: Annotated[float, Field(gt=0)]


class MarketContext(BaseModel):
    """Request body of ``POST /v1/decision`` — exactly the TS ``MarketContext``.

    ``extra="forbid"`` is deliberate: the Next.js worker is the only caller,
    so any unknown field is a version skew between the two stacks and must
    fail loudly instead of being silently ignored.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    asOf: Annotated[str, Field(min_length=1, max_length=64)]
    buyingPowerUsd: Money
    equityUsd: Money
    positions: Annotated[list[PositionSnapshot], Field(max_length=100)]
    allowedTickers: Annotated[list[Ticker], Field(min_length=1, max_length=20)]
    policy: Policy


class DecisionWire(BaseModel):
    """Strict JSON response, byte-for-byte compatible with ``DecisionWireSchema``.

    ``extra="forbid"`` mirrors Zod's ``.strict()``. The cross-field validator
    mirrors ``TradeDecisionSchema.superRefine``: HOLD deploys exactly zero
    capital and BUY/SELL require a strictly positive notional.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    action: Literal["BUY", "SELL", "HOLD"]
    ticker: Ticker
    amount_usd: Money
    rationale: Annotated[
        str, Field(min_length=1, max_length=TS_MIRROR_MAX_RATIONALE_CHARS)
    ]

    @model_validator(mode="after")
    def _check_cross_field_invariants(self) -> Self:
        if self.action == "HOLD" and self.amount_usd != 0:
            raise ValueError("HOLD must not allocate capital (amount_usd must be exactly 0).")
        if self.action != "HOLD" and self.amount_usd <= 0:
            raise ValueError(f"{self.action} requires a strictly positive amount_usd.")
        return self


class HealthReport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ok: bool
    service: str
    version: str
    provider: str
    nimBaseUrl: str
    nimQuickModel: str
    nimDeepModel: str
    analysisTicker: str
    analysts: list[str]
    nvidiaKeyConfigured: bool
    serviceTokenConfigured: bool
    runTimeoutSeconds: float
    singleFlight: bool
    graphImport: str
