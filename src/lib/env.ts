import { z } from "zod";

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
  // A multi-agent research run takes MINUTES, not the 20s single-call default.
  // Keep this >= the Python service's TAURIC_RUN_TIMEOUT_SECONDS (in ms).
  TAURIC_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),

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

  // --- Control plane ---
  CRON_SECRET: z.string().min(1).optional(),
  AGENT_ADMIN_SECRET: z.string().min(1).optional(),

  // --- Legacy offline CLI ---
  STARTING_CAPITAL_USD: z.coerce.number().finite().positive().default(10),
  AGENT_HALTED: z.enum(["true", "false"]).default("false"),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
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
  return parsed.data;
}

/** Lazy, explicit secret access: fails at the call site, never at import time. */
export function requireEnv(value: string | undefined, name: string): string {
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required server environment variable: ${name}`);
  }
  return value;
}
