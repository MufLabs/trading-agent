import { MAX_RAW_LLM_OUTPUT_BYTES } from "../lib/config";
import type { MarketContext, RawReasoningOutput, ReasoningClient } from "../lib/ports";

/**
 * ===========================================================================
 * STEP 3 ADAPTER — TradingAgents / NVIDIA NIM reasoning bridge
 * ===========================================================================
 *
 * Implements the SAME `ReasoningClient` port as `llm-openai.ts`. The worker,
 * the Zod trust boundary, the risk middleware, the Alpaca adapter and the
 * dashboard are untouched: they cannot tell whether the suggestion came from
 * a single OpenAI tool call or from a Python multi-agent research run.
 *
 * BOUNDARY CONTRACT
 *  - OUT  : `MarketContext` verbatim, over HTTP. Sanitised account state only;
 *           no broker credentials, no service-role key, no NIM key.
 *  - IN   : an UNTRUSTED RAW STRING. This adapter deliberately does NOT parse,
 *           normalise, type or "fix" the JSON. `JSON.parse` + Zod in
 *           `runTradingCycle.ts` is the only thing allowed to promote it to a
 *           `TradeDecision`. A compromised Python service can therefore only
 *           cause a `CANCELLED / VALIDATION` cycle, never an order.
 *
 * FAIL-CLOSED: non-2xx, empty body, oversize body, network error and timeout
 * all THROW. The worker's Gate 2 converts that into `CANCELLED / REASONING`.
 * There is intentionally no fallback to OpenAI, Ollama, mock, or a guessed
 * HOLD decision — a silently degraded brain must never look like a healthy one.
 */

export interface TauricReasoningConfig {
  /** e.g. http://127.0.0.1:8000 — no trailing slash required. */
  readonly baseUrl: string;
  /** Shared secret sent as `X-Tauric-Token`; NEVER logged or put in a URL. */
  readonly serviceToken: string;
  /** Multi-agent runs take minutes; `reasoningTimeoutMs()` supplies this. */
  readonly timeoutMs: number;
  /** Path of the decision endpoint, e.g. /v1/decision. */
  readonly decisionPath: string;
}

const FALLBACK_MODEL_LABEL = "tradingagents/nvidia-nim";

/** Join without double slashes, preserving a leading slash on `path`. */
export function joinTauricUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

export class TauricReasoningClient implements ReasoningClient {
  private readonly config: TauricReasoningConfig;
  private readonly url: string;

  public constructor(config: TauricReasoningConfig) {
    this.config = config;
    this.url = joinTauricUrl(config.baseUrl, config.decisionPath);
  }

  public async evaluateMarket(context: MarketContext): Promise<RawReasoningOutput> {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-tauric-token": this.config.serviceToken,
        },
        body: JSON.stringify(context),
        signal: controller.signal,
        cache: "no-store",
      });

      // Do NOT echo the response body: an upstream provider error can contain
      // request metadata. The status alone is enough for the audit feed.
      if (!response.ok) {
        throw new Error(
          `Tauric reasoning service returned HTTP ${response.status}; refusing to guess a decision.`,
        );
      }

      // Raw text, not `response.json()`. Re-serialising would create a second,
      // unvalidated path and could silently "repair" a malformed payload.
      const rawJson = await response.text();
      const bytes = Buffer.byteLength(rawJson, "utf8");
      if (rawJson.trim().length === 0) {
        throw new Error("Tauric reasoning service returned an empty body; no decision.");
      }
      if (bytes > MAX_RAW_LLM_OUTPUT_BYTES) {
        throw new Error(
          `Tauric response of ${bytes} bytes exceeds the ${MAX_RAW_LLM_OUTPUT_BYTES}-byte raw-output cap.`,
        );
      }

      return {
        rawJson,
        meta: {
          provider: "tauric-tradingagents",
          model: response.headers.get("x-tauric-model") ?? FALLBACK_MODEL_LABEL,
          latencyMs: Date.now() - startedAt,
        },
      };
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        throw new Error(
          `Tauric reasoning service exceeded ${this.config.timeoutMs}ms; no fallback decision is made.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
