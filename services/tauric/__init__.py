"""TradingAgents reasoning bridge.

A separate Python process that exposes the TauricResearch/TradingAgents
multi-agent analysis as one strict-JSON endpoint. It is a REASONING adapter,
never an execution adapter: it has no broker credentials, no order type and no
database access. The Next.js application remains the sole risk and execution
authority.
"""
