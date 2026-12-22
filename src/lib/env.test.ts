import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT,
  TAURIC_TIMEOUT_MARGIN_MS,
} from "./config";
import { loadEnv, tauricTimeoutFloorWarning, tauricTimeoutMs } from "./env";
import { reasoningTimeoutMs } from "../worker/createReasoningClient";

/**
 * REGRESSION GUARD for the Step 3 defect.
 *
 * The TS deadline and the Python deadline were two independent env vars. They
 * drifted (300 000 ms vs 900 000 ms), so every real cycle aborted on the TS
 * side while the Python run was still healthy, and the dashboard reported a
 * generic `CANCELLED / REASONING` with no actionable cause.
 *
 * These tests pin the corrected invariant: the TS deadline is always strictly
 * greater than the Python deadline.
 */

const TAURIC_BASE = {
  LLM_MODE: "tauric" as const,
  TAURIC_SERVICE_TOKEN: "test-token",
};

describe("tauric deadline derivation", () => {
  it("defaults to the Python default plus margin when nothing is pinned", () => {
    const env = loadEnv({ ...TAURIC_BASE });
    const pythonDeadlineMs = TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT * 1000;

    expect(env.TAURIC_RUN_TIMEOUT_SECONDS).toBe(TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT);
    expect(env.TAURIC_TIMEOUT_MS).toBe(pythonDeadlineMs + TAURIC_TIMEOUT_MARGIN_MS);
    // Strictly greater: the Python 504 must win the race.
    expect(env.TAURIC_TIMEOUT_MS).toBeGreaterThan(pythonDeadlineMs);
  });

  it("follows TAURIC_RUN_TIMEOUT_SECONDS upward without touching TAURIC_TIMEOUT_MS", () => {
    const env = loadEnv({ ...TAURIC_BASE, TAURIC_RUN_TIMEOUT_SECONDS: "600" });

    expect(env.TAURIC_TIMEOUT_MS).toBe(600_000 + TAURIC_TIMEOUT_MARGIN_MS);
  });

  it("raises a pinned TAURIC_TIMEOUT_MS that would abort before Python", () => {
    // The exact historical failure: TS 300 s, Python 900 s.
    const env = loadEnv({
      ...TAURIC_BASE,
      TAURIC_RUN_TIMEOUT_SECONDS: "900",
      TAURIC_TIMEOUT_MS: "300000",
    });

    expect(env.TAURIC_TIMEOUT_MS).toBe(900_000 + TAURIC_TIMEOUT_MARGIN_MS);
    expect(env.TAURIC_TIMEOUT_MS).toBeGreaterThan(900 * 1000);
  });

  it("reports the correction instead of silently swallowing it", () => {
    const warning = tauricTimeoutFloorWarning({
      ...loadEnv({ ...TAURIC_BASE }),
      TAURIC_RUN_TIMEOUT_SECONDS: 900,
      TAURIC_TIMEOUT_MS: 300_000,
    });

    expect(warning).toContain("TAURIC_TIMEOUT_MS=300000");
    expect(warning).toContain("915000");
  });

  it("keeps a deliberately larger pinned deadline", () => {
    const env = loadEnv({
      ...TAURIC_BASE,
      TAURIC_RUN_TIMEOUT_SECONDS: "300",
      TAURIC_TIMEOUT_MS: "600000",
    });

    expect(env.TAURIC_TIMEOUT_MS).toBe(600_000);
  });

  it("accepts the documented minimum and rejects out-of-range seconds", () => {
    expect(loadEnv({ ...TAURIC_BASE, TAURIC_RUN_TIMEOUT_SECONDS: "10" }).TAURIC_TIMEOUT_MS).toBe(
      10_000 + TAURIC_TIMEOUT_MARGIN_MS,
    );
    expect(() => loadEnv({ ...TAURIC_BASE, TAURIC_RUN_TIMEOUT_SECONDS: "9" })).toThrow(
      /TAURIC_RUN_TIMEOUT_SECONDS/,
    );
    expect(() => loadEnv({ ...TAURIC_BASE, TAURIC_RUN_TIMEOUT_SECONDS: "3601" })).toThrow(
      /TAURIC_RUN_TIMEOUT_SECONDS/,
    );
  });

  it("uses the same number for the worker gate and the HTTP client", () => {
    // Gate 2 (`reasoningTimeoutMs`) and TauricReasoningClient's AbortController
    // read from the same normalised Env. A divergence here would either cancel
    // a healthy run or hang after the client gave up.
    const env = loadEnv({ ...TAURIC_BASE, TAURIC_RUN_TIMEOUT_SECONDS: "420" });

    expect(reasoningTimeoutMs(env)).toBe(tauricTimeoutMs(env));
    expect(reasoningTimeoutMs(env)).toBe(420_000 + TAURIC_TIMEOUT_MARGIN_MS);
  });

  it("leaves non-tauric modes on the 20 s single-call deadline", () => {
    const env = loadEnv({ LLM_MODE: "mock" });

    expect(reasoningTimeoutMs(env)).toBe(20_000);
  });
});

/**
 * The Step 3 defect was a CONFIGURATION drift spread across three files:
 * config.py's default (900), .env.example's value (300) and config.ts (300).
 * A unit test on any single file would have passed. This reads all three off
 * disk so the history cannot silently repeat.
 */
describe("cross-file deadline contract", () => {
  const root = resolve(import.meta.dirname, "..", "..");

  function read(relativePath: string): string {
    return readFileSync(resolve(root, relativePath), "utf8");
  }

  function matchValue(source: string, key: string): string | undefined {
    // Matches `KEY=123` and Python's `_float("KEY", 300.0, ...)`.
    const envLine = new RegExp(`^${key}=(\\d+)`, "m").exec(source);
    if (envLine?.[1] !== undefined) return envLine[1];
    const pyDefault = new RegExp(`_float\\(\\s*"${key}"\\s*,\\s*([\\d.]+)`, "m").exec(source);
    return pyDefault?.[1]?.replace(/\.0+$/, "");
  }

  it("uses the same Python default in config.py and .env.example", () => {
    const fromPython = matchValue(read("services/tauric/config.py"), "TAURIC_RUN_TIMEOUT_SECONDS");
    const fromExample = matchValue(
      read("services/tauric/.env.example"),
      "TAURIC_RUN_TIMEOUT_SECONDS",
    );

    expect(fromPython).toBe(TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT.toString());
    expect(fromExample).toBe(fromPython);
  });

  it("uses the same value in the root .env.example", () => {
    const fromRootExample = matchValue(
      read(".env.example"),
      "TAURIC_RUN_TIMEOUT_SECONDS",
    );

    expect(fromRootExample).toBe(TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT.toString());
  });

  it("does not ship a hand-pinned TAURIC_TIMEOUT_MS in the root .env.example", () => {
    // A pinned value is the thing that drifts. It must stay commented out so
    // the derived floor is what a fresh clone actually gets.
    const rootExample = read(".env.example");
    const active = /^TAURIC_TIMEOUT_MS=/m.test(rootExample);

    expect(active).toBe(false);
  });
});
