import { z } from "zod";
import {
  TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT,
  TAURIC_RUN_TIMEOUT_SECONDS_MAX,
  TAURIC_TIMEOUT_MARGIN_MS,
} from "./config";

/**
 * Fail-fast configuration. A typo in the deployment must crash the worker at
 * boot, not silently turn into a $0 or $10_000 risk limit mid-cycle.
 *
 * NOTE: this module is imported by both the CLI worker and Next.js server
 * code. It contains NO client-side imports and never reads secrets into a
 * Client Component. `requireEnv` is used lazily inside server functions so a
 * `next build` does not need live credentials.
 */
const EnvSchema = z.object({
  // --- LLM provider (OpenAI adapter is the default) ---
  // "tauric" -> separate Python TradingAgents microservice (NVIDIA NIM compute).
  LLM_MODE: z.enum(["openai", "ollama", "mock", "tauric"]).default("openai"),
  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_MODEL: z.string().min(1).default("gpt-4o-mini"),
  OPENAI_BASE_URL: z.string().url().optional(),
  OLLAMA_BASE_URL: z.string().url().default("http://127.0.0.1:11434/v1"),
  OLLAMA_MODEL: z.string().min(1).default("qwen2.5:7b"),
  OLLAMA_API_KEY: z.string().min(1).default("ollama"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  MOCK_LLM_RESPONSE: z.string().optional(),

  // --- TradingAgents Python bridge (Step 3 dual-stack) ---
  // Only these four values cross the process boundary. The NIM key lives
  // exclusively in services/tauric/.env and is NEVER seen by Next.js.
  TAURIC_BASE_URL: z.string().url().default("http://127.0.0.1:8000"),
  TAURIC_SERVICE_TOKEN: z.string().min(1).optional(),
  TAURIC_DECISION_PATH: z
    .string()
    .regex(/^\/[A-Za-z0-9/_-]*$/, "TAURIC_DECISION_PATH must be an absolute URL path")
    .default("/v1/decision"),
  // The Python-side deadline this TS deadline must outlive. Declared here so
  // the derivation below is explicit and greppable from the TS side: set this
  // to the SAME number you put in services/tauric/.env. Bounds mirror
  // `_float("TAURIC_RUN_TIMEOUT_SECONDS", ...)` in services/tauric/config.py.
  TAURIC_RUN_TIMEOUT_SECONDS: z.coerce
    .number()
    .int()
    .min(10)
    .max(TAURIC_RUN_TIMEOUT_SECONDS_MAX)
    .default(TAURIC_RUN_TIMEOUT_SECONDS_DEFAULT),
  // OPTIONAL override. Left unset (the normal case) we DERIVE it from
  // TAURIC_RUN_TIMEOUT_SECONDS + margin, so the two processes cannot drift.
  // A real multi-agent run takes MINUTES, not the 20 s single-call default.
  TAURIC_TIMEOUT_MS: z.coerce.number().int().positive().optional(),

  // --- Supabase ---
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),

  // --- Alpaca PAPER only ---
  ALPACA_API_KEY_ID: z.string().min(1).optional(),
  ALPACA_SECRET_KEY: z.string().min(1).optional(),
  // Guarded at adapter construction: must equal the official PAPER host. The
  // SDK derives its host from `paper: true`; this variable exists so a typo or
  // an attempted switch to the LIVE host fails loudly at boot instead of
  // silently placing real-money orders.
  ALPACA_PAPER_BASE_URL: z.string().url().default("https://paper-api.alpaca.markets"),
  ALPACA_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  AGENT_DRY_RUN: z.enum(["true", "false"]).default("true"),
  // Paper accounts accept/queue orders outside regular hours. Set true to make
  // the cron route skip cycles when the US market is closed.
  MARKET_HOURS_ONLY: z.enum(["true", "false"]).default("false"),

  // --- R5: transaction-cost gate ---------------------------------------------
  // Measured expected gross return per trade, as a FRACTION (0.01 = 1%).
  //
  // Unset is the honest default and means R5 rejects every order. It must only
  // be set from a number the system measured -- a validated backtest or a
  // calibration table of realised outcomes -- never from intuition, and never
  // from the model's own claim about its edge. Bounded to a sane range so a
  // typo (0.05 meaning "0.05 dollars") cannot silently open the gate.
  AGENT_EXPECTED_EDGE_PCT: z.coerce.number().finite().min(0).max(1).optional(),

  // --- Control plane ---
  CRON_SECRET: z.string().min(1).optional(),
  AGENT_ADMIN_SECRET: z.string().min(1).optional(),

  // --- Legacy offline CLI ---
  STARTING_CAPITAL_USD: z.coerce.number().finite().positive().default(10),
  AGENT_HALTED: z.enum(["true", "false"]).default("false"),
});

export type Env = z.infer<typeof EnvSchema>;

/**
 * `Env` as every consumer actually receives it from `loadEnv`: the deadline is
 * always resolved to a concrete number, never left undefined. Narrowing the
 * type here (instead of lying in each adapter with `!`) means the "TS deadline
 * must outlive the Python one" invariant is checked by the compiler, not by
 * whoever remembers to call a helper.
 */
export type ResolvedEnv = Env & { readonly TAURIC_TIMEOUT_MS: number };

/**
 * Effective HTTP/worker deadline for a Python run.
 *
 * Derived by default (TAURIC_RUN_TIMEOUT_SECONDS * 1000 + margin) so both
 * sides move together: raising the Python deadline automatically raises the TS
 * one. An explicit TAURIC_TIMEOUT_MS still wins when it is LARGER, because a
 * deployment may need extra headroom for latency. It is never allowed to be
 * SMALLER: a TS deadline shorter than the Python one is the exact
 * misconfiguration that produced systematic CANCELLED/REASONING in Step 3, so
 * `loadEnv` normalises it upward (see `tauricTimeoutFloorWarning` for the log
 * line that reports the correction).
 */
export function tauricTimeoutMs(env: ResolvedEnv): number {
  return env.TAURIC_TIMEOUT_MS;
}

/**
 * Derived floor for TAURIC_TIMEOUT_MS. Exported for tests and docs so the
 * formula exists in exactly one place.
 */
export function tauricTimeoutFloorMs(runTimeoutSeconds: number): number {
  return runTimeoutSeconds * 1000 + TAURIC_TIMEOUT_MARGIN_MS;
}

/**
 * Advisory: returned when the operator pinned TAURIC_TIMEOUT_MS below the
 * Python deadline and we raised it. Reporting instead of throwing keeps a
 * deploy bootable (the failure mode is only "slower", never "unsafe") while
 * making the override visible in logs.
 */
export function tauricTimeoutFloorWarning(env: Env): string | undefined {
  const derived = tauricTimeoutFloorMs(env.TAURIC_RUN_TIMEOUT_SECONDS);
  if (env.TAURIC_TIMEOUT_MS === undefined) return undefined;
  if (env.TAURIC_TIMEOUT_MS >= derived) return undefined;
  return (
    `TAURIC_TIMEOUT_MS=${env.TAURIC_TIMEOUT_MS} is below ` +
    `TAURIC_RUN_TIMEOUT_SECONDS*1000+${TAURIC_TIMEOUT_MARGIN_MS}=${derived}; ` +
    `using ${derived} so the Python 504 always wins the race.`
  );
}

/**
 * Accepts a plain object rather than `NodeJS.ProcessEnv` so tests can pass a
 * literal without fabricating `NODE_ENV`; every real caller passes
 * `process.env`, which satisfies it structurally.
 */
export function loadEnv(
  source: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedEnv {
  // Empty .env values ("OPENAI_BASE_URL=") must behave as "not set".
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ""),
  );

  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid worker environment: ${issues}`);
  }

  // Normalise the deadline here, once, so every consumer (worker Gate 2,
  // TauricReasoningClient, the Next.js route) reads the SAME correct number
  // and none of them has to remember to call a helper.
  const floor = tauricTimeoutFloorMs(parsed.data.TAURIC_RUN_TIMEOUT_SECONDS);
  return {
    ...parsed.data,
    TAURIC_TIMEOUT_MS: Math.max(parsed.data.TAURIC_TIMEOUT_MS ?? floor, floor),
  };
}

/**
 * The measured edge R5 will gate trades on, or `undefined` when none has been
 * established.
 *
 * Returning `undefined` is not an error: it is the correct, fail-closed answer
 * before a strategy has been validated. The worker turns it into a rejection
 * with an explanation rather than a default. Callers must not substitute a
 * guess here.
 */
export function measuredEdgePct(env: Env): number | undefined {
  return env.AGENT_EXPECTED_EDGE_PCT;
}

/** Lazy, explicit secret access: fails at the call site, never at import time. */export function requireEnv(value: string | undefined, name: string): string {
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required server environment variable: ${name}`);
  }
  return value;
}
