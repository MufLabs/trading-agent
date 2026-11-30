import type { MarketContext, RawReasoningOutput, ReasoningClient } from "../lib/ports";

/**
 * Offline reasoning adapter for Step 1. Returns a caller-supplied RAW JSON
 * string so the full pipeline (including malformed / malicious payloads) can
 * be exercised without an API key, network access or token spend.
 *
 * Crucially it still goes through JSON.parse + Zod in the worker: there is no
 * "trusted mock" shortcut around the guardrails.
 */
export class MockReasoningClient implements ReasoningClient {
  private readonly rawJson: string;

  public constructor(rawJson: string) {
    this.rawJson = rawJson;
  }

  public async evaluateMarket(_context: MarketContext): Promise<RawReasoningOutput> {
    return {
      rawJson: this.rawJson,
      meta: { provider: "mock", model: "scripted", latencyMs: 0 },
    };
  }
}
