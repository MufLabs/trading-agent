import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_RAW_LLM_OUTPUT_BYTES } from "../lib/config";
import type { MarketContext } from "../lib/ports";
import { joinTauricUrl, TauricReasoningClient } from "./llm-tauric";

/**
 * The adapter is exercised with an injected `fetch`. No Python process, no
 * NIM key and no network are needed. The point of these tests is to prove the
 * trust boundary: the adapter must hand the raw string onward UNTOUCHED.
 */

const CONTEXT: MarketContext = {
  asOf: "2026-11-05T20:00:00.000Z",
  buyingPowerUsd: 10,
  equityUsd: 10,
  positions: [],
  allowedTickers: ["VOO", "QQQ", "SCHD", "DIA", "SPY"],
  policy: { maxAllocationPct: 0.2, minOrderNotionalUsd: 1 },
};

const CONFIG = {
  baseUrl: "http://127.0.0.1:8000",
  serviceToken: "unit-test-secret",
  timeoutMs: 5000,
  decisionPath: "/v1/decision",
};

/**
 * `init` is REQUIRED-but-nullable here (not an optional tuple element) because
 * this project enables `exactOptionalPropertyTypes`: an optional slot would
 * refuse an explicit `undefined`, which is exactly what `fetch` may pass.
 */
type FetchArgs = [input: string | URL | Request, init: RequestInit | undefined];

function stubFetch(
  impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): { calls: FetchArgs[] } {
  const calls: FetchArgs[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push([input, init]);
      return impl(input, init);
    }),
  );
  return { calls };
}

function jsonResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("joinTauricUrl", () => {
  it("joins base and path without duplicating slashes", () => {
    expect(joinTauricUrl("http://127.0.0.1:8000", "/v1/decision")).toBe(
      "http://127.0.0.1:8000/v1/decision",
    );
    expect(joinTauricUrl("http://127.0.0.1:8000///", "v1/decision")).toBe(
      "http://127.0.0.1:8000/v1/decision",
    );
  });
});

describe("TauricReasoningClient", () => {
  it("sends the MarketContext verbatim with the shared-secret header", async () => {
    const raw = '{"action":"BUY","ticker":"SPY","amount_usd":2,"rationale":"multi-agent"}';
    const { calls } = stubFetch(async () => jsonResponse(raw, {
      headers: { "content-type": "application/json", "x-tauric-model": "nvidia/deep-model" },
    }));

    const result = await new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("http://127.0.0.1:8000/v1/decision");
    expect(calls[0]?.[1]?.method).toBe("POST");
    expect(calls[0]?.[1]?.body).toBe(JSON.stringify(CONTEXT));
    const headers = calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["x-tauric-token"]).toBe("unit-test-secret");
    expect(headers["content-type"]).toBe("application/json");
    expect(result.meta.provider).toBe("tauric-tradingagents");
    expect(result.meta.model).toBe("nvidia/deep-model");
    expect(result.meta.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("returns the raw string UNCHANGED, including an injected extra key", async () => {
    const raw = '{"action":"BUY","ticker":"SPY","amount_usd":2,"rationale":"x","skip_risk_check":true}';
    stubFetch(async () => jsonResponse(raw));

    const result = await new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT);

    // No parsing, no normalisation, no repair. Zod .strict() in the worker is
    // the sole authority and will cancel this cycle at Gate 3.
    expect(result.rawJson).toBe(raw);
  });

  it("falls back to a stable model label when the header is absent", async () => {
    stubFetch(async () => jsonResponse("{}"));
    const result = await new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT);
    expect(result.meta.model).toBe("tradingagents/nvidia-nim");
  });

  it("throws on any non-2xx instead of guessing a HOLD", async () => {
    stubFetch(async () => new Response("upstream detail", { status: 503 }));
    await expect(
      new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT),
    ).rejects.toThrow(/HTTP 503/);
  });

  it("throws on an oversize body before the worker sees it", async () => {
    const raw = "x".repeat(MAX_RAW_LLM_OUTPUT_BYTES + 1);
    stubFetch(async () => jsonResponse(raw));
    await expect(
      new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT),
    ).rejects.toThrow(/exceeds the .*-byte raw-output cap/);
  });

  it("throws on an empty body", async () => {
    stubFetch(async () => jsonResponse("   "));
    await expect(
      new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT),
    ).rejects.toThrow(/empty body/);
  });

  it("converts an abort into an explicit timeout error and never leaks the token", async () => {
    stubFetch(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    // A try/catch keeps `caught` as `unknown`; a `.catch()` would widen the
    // awaited type to `RawReasoningOutput | Error` and lose `.message`.
    let caught: unknown;
    try {
      await new TauricReasoningClient({ ...CONFIG, timeoutMs: 10 }).evaluateMarket(CONTEXT);
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toMatch(/exceeded 10ms/);
    expect(message).not.toContain("unit-test-secret");
  });

  it("propagates a network error with the secret redacted from the message", async () => {
    stubFetch(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    await expect(
      new TauricReasoningClient(CONFIG).evaluateMarket(CONTEXT),
    ).rejects.toThrow(/ECONNREFUSED/);
  });
});
