"""TradingAgentsGraph runner, hard-wired to NVIDIA NIM.

Upstream facts this module relies on (verified against
TauricResearch/TradingAgents @ 9fa1196, 2026-11-04):

* ``tradingagents.graph.trading_graph.TradingAgentsGraph.propagate(
      company_name, trade_date, asset_type="stock", portfolio=None)`` returns
  ``(final_state, signal)``. ``signal`` is a 5-tier rating or ``"REVIEW"``.
* ``tradingagents.portfolio.PortfolioContext`` carries the caller's book.
* ``tradingagents.llm_clients.api_key_env.PROVIDER_API_KEY_ENV`` maps
  ``"nvidia"`` -> ``NVIDIA_API_KEY``.
* ``OPENAI_COMPATIBLE_PROVIDERS["nvidia"]`` is pinned to
  ``https://integrate.api.nvidia.com/v1``.
* ``tradingagents.default_config.DEFAULT_CONFIG`` + ``create_tier_client``
  read ``llm_provider``, ``*_think_provider``, ``backend_url`` and the two
  ``*_think_llm`` model ids.

CONCURRENCY: ``TradingAgentsGraph.__init__`` calls ``set_config()``, which is
process-global, and the graph owns a memory log and checkpoint state. Runs are
therefore SERIALISED by ``main.py``'s single-flight lock. This is a correctness
measure, NOT a VRAM measure: within one run the analyst agents execute in
parallel and every token is generated remotely on NVIDIA NIM, so the local
6 GB GPU is never touched.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .config import Settings
from .contracts import MarketContext, DecisionWire
from .projection import pick_ticker, project


class TauricEngine:
    """Builds a fresh graph per request and reduces its output to strict JSON."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def build_graph_config(self) -> dict[str, Any]:
        """The TradingAgents config dict with BOTH model tiers on NVIDIA NIM.

        We copy ``DEFAULT_CONFIG`` (which already folds in any
        ``TRADINGAGENTS_*`` environment overrides) and then force every
        reasoning path to NIM. There is no local-model branch and no fallback:
        a missing ``NVIDIA_API_KEY`` is rejected by ``main.py`` before this
        method is ever reached.
        """
        from tradingagents.default_config import DEFAULT_CONFIG

        config: dict[str, Any] = DEFAULT_CONFIG.copy()
        config.update(
            {
                "llm_provider": "nvidia",
                "quick_think_provider": "nvidia",
                "deep_think_provider": "nvidia",
                "backend_url": self.settings.nim_base_url,
                "quick_think_llm": self.settings.nim_quick_model,
                "deep_think_llm": self.settings.nim_deep_model,
                "max_debate_rounds": self.settings.max_debate_rounds,
                "max_risk_discuss_rounds": self.settings.max_risk_rounds,
                "max_tool_rounds": self.settings.max_tool_rounds,
                "temperature": self.settings.temperature,
                "output_language": "English",
                # Keep the bridge stateless; no SQLite checkpoint resume
                # across REST requests.
                "checkpoint_enabled": False,
            }
        )
        return config

    @staticmethod
    def _trade_date() -> str:
        """A ``YYYY-MM-DD`` date that ``_validate_trade_date`` will accept.

        Upstream rejects future dates. US/Eastern is UTC-4 or UTC-5, so
        subtracting six hours from UTC always lands on the current (or just
        closed) US trading day and can never produce a future date. This
        avoids depending on the ``tzdata`` package on Windows.
        """
        return (datetime.now(timezone.utc) - timedelta(hours=6)).date().isoformat()

    def run(self, context: MarketContext) -> tuple[DecisionWire, dict[str, object]]:
        """Execute one multi-agent analysis and return the strict wire decision.

        This method is synchronous and BLOCKING (a run takes minutes). It is
        always invoked through ``loop.run_in_executor`` from the FastAPI route
        so the event loop stays responsive to ``/health``.

        Raises
        ------
        RuntimeError
            If the upstream package cannot be imported or the graph fails.
            The caller redacts the message before it leaves the process.
        """
        try:
            from tradingagents.graph.trading_graph import TradingAgentsGraph
            from tradingagents.portfolio import PortfolioContext, Position
        except Exception as exc:  # pragma: no cover - depends on install state
            raise RuntimeError(
                "TradingAgents is not importable. Run `pip install -r "
                "services/tauric/requirements.txt` in a Python >=3.11 venv."
            ) from exc

        ticker = pick_ticker(context, self.settings.analysis_ticker)
        trade_date = self._trade_date()

        portfolio = PortfolioContext(
            cash=float(context.buyingPowerUsd),
            currency="USD",
            positions=[
                Position(
                    ticker=p.ticker.strip().upper(),
                    quantity=float(p.quantity),
                    average_price=None,
                )
                for p in context.positions
            ],
        )

        try:
            graph = TradingAgentsGraph(
                selected_analysts=self.settings.analysts,
                debug=False,
                config=self.build_graph_config(),
            )
            # asset_type="stock" is explicit: ETFs use the stock pipeline.
            state, signal = graph.propagate(
                ticker, trade_date, asset_type="stock", portfolio=portfolio
            )
        except Exception as exc:
            raise RuntimeError(f"TradingAgentsGraph.propagate failed: {exc}") from exc

        final_state: dict[str, Any] = state if isinstance(state, dict) else {}
        narrative = str(final_state.get("final_trade_decision") or "")
        rating = str(signal or "REVIEW")

        decision, meta = project(
            context,
            rating,
            narrative,
            analysis_ticker=self.settings.analysis_ticker,
            rationale_chars=self.settings.rationale_chars,
        )
        meta["tradeDate"] = trade_date
        meta["quickModel"] = self.settings.nim_quick_model
        meta["deepModel"] = self.settings.nim_deep_model
        meta["analysts"] = list(self.settings.analysts)
        meta["provider"] = "nvidia"
        return decision, meta
