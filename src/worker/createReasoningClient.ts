import { MockReasoningClient } from "../adapters/llm-mock";
import { OpenAiReasoningClient } from "../adapters/llm-openai";
import { TauricReasoningClient } from "../adapters/llm-tauric";
import { requireEnv, tauricTimeoutMs } from "../lib/env";
import type { ResolvedEnv } from "../lib/env";
import type { ReasoningClient } from "../lib/ports";

/** $1.50 of a $10 account = 15%, comfortably under the $2.00 hard cap. */
export const DEFAULT_MOCK_DECISION = JSON.stringify({
  action: "BUY",
  ticker: "voo",
  amount_usd: 1.5,
  rationale:
    "Offline smoke test: a small broad-market ETF allocation sized below the 20% buying-power cap.",
});

export interface ReasoningFactoryOptions {
  /** CLI override for the raw LLM payload (guardrail rehearsals). */
  readonly rawJson?: string | undefined;
}

/**
 * Single provider factory shared by the CLI worker and the Next.js cron route.
 *
 * "openai" is the DEFAULT provider (confirmed Step 2). "ollama" reuses the
 * exact same OpenAI-compatible adapter, pointed at the local Ollama /v1
 * endpoint with a local tool-capable model -- no second code path, no second
 * schema, no second validation chain. "tauric" is a fourth adapter: it talks
 * HTTP to a separate Python TradingAgents service whose heavy reasoning is
 * offloaded to NVIDIA NIM. All four implement the same `ReasoningClient` port
 * and return an untrusted raw string, so the worker never changes.
 */
export function createReasoningClient(
  env: ResolvedEnv,
  options: ReasoningFactoryOptions = {},
): ReasoningClient {
  switch (env.LLM_MODE) {
    case "openai":
      return new OpenAiReasoningClient({
        apiKey: requireEnv(env.OPENAI_API_KEY, "OPENAI_API_KEY"),
        model: env.OPENAI_MODEL,
        timeoutMs: env.LLM_TIMEOUT_MS,
        ...(env.OPENAI_BASE_URL !== undefined ? { baseURL: env.OPENAI_BASE_URL } : {}),
      });

    case "ollama":
      // Ollama's OpenAI compatibility layer: http://127.0.0.1:11434/v1
      // Requires a model with tool/function support (qwen2.5, llama3.1, ...).
      // The placeholder key is local-only and never sent to a third party.
      return new OpenAiReasoningClient({
        apiKey: env.OLLAMA_API_KEY,
        model: env.OLLAMA_MODEL,
        timeoutMs: env.LLM_TIMEOUT_MS,
        baseURL: env.OLLAMA_BASE_URL,
      });

    case "tauric":
      // No NIM key, no broker credentials and no Python SDK here: only the
      // base URL, a shared secret and a deadline. The Python service owns the
      // TradingAgentsGraph and the NVIDIA_API_KEY.
      return new TauricReasoningClient({
        baseUrl: env.TAURIC_BASE_URL,
        serviceToken: requireEnv(env.TAURIC_SERVICE_TOKEN, "TAURIC_SERVICE_TOKEN"),
        timeoutMs: env.TAURIC_TIMEOUT_MS,
        decisionPath: env.TAURIC_DECISION_PATH,
      });

    case "mock":
      return new MockReasoningClient(
        options.rawJson ?? env.MOCK_LLM_RESPONSE ?? DEFAULT_MOCK_DECISION,
      );

    default: {
      const exhaustive: never = env.LLM_MODE;
      throw new Error(`Unsupported LLM_MODE: ${String(exhaustive)}`);
    }
  }
}

/**
 * Adapter-specific reasoning deadline.
 *
 * A single OpenAI tool call fits in 20s; a TradingAgents multi-agent research
 * run takes minutes. The worker's `withTimeout` Gate 2 and the HTTP client's
 * own AbortController must use the SAME number, otherwise the worker would
 * cancel a still-healthy Python run (or wait forever after the client aborted).
 *
 * In `tauric` mode `env.TAURIC_TIMEOUT_MS` is already normalised by `loadEnv`
 * to at least `TAURIC_RUN_TIMEOUT_SECONDS * 1000 + margin`, so the Python 504
 * always fires before the TS abort. `tauricTimeoutMs` is the documented alias
 * for that normalised value; reading it through `Env` keeps the invariant true
 * even for callers that build an Env object by hand.
 */
export function reasoningTimeoutMs(env: ResolvedEnv): number {
  return env.LLM_MODE === "tauric" ? tauricTimeoutMs(env) : env.LLM_TIMEOUT_MS;
}
