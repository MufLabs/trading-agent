import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { ALLOWED_ETFS, MAX_RATIONALE_CHARS } from "./config";

export const TRADE_ACTIONS = ["BUY", "SELL", "HOLD"] as const;

/**
 * THE TRUST BOUNDARY.
 *
 * This is the single source of truth for (a) what the model is told to emit
 * via function/tool calling and (b) what the runtime will accept. The LLM's
 * output is UNTRUSTED DATA, never a typed object: it may only become a
 * `TradeDecision` by passing `TradeDecisionSchema.safeParse`.
 *
 * `.strict()` is a security control, not just tidiness: it rejects extra keys
 * such as `{"action":"BUY", ..., "skip_risk_check": true}`. A prompt-injected
 * model that smuggles in override flags cannot reach the execution layer.
 */
export const DecisionWireSchema = z
  .object({
    action: z
      .enum(TRADE_ACTIONS)
      .describe("BUY, SELL or HOLD. HOLD deploys zero capital."),
    ticker: z
      .string({ invalid_type_error: "ticker must be a string" })
      .trim()
      .min(1)
      .max(5)
      .regex(/^[A-Za-z]{1,5}$/, "ticker must be 1-5 alphabetic characters")
      .describe(`One of the approved ETFs: ${ALLOWED_ETFS.join(", ")}`),
    amount_usd: z
      .number({ invalid_type_error: "amount_usd must be a JSON number, not a string" })
      .finite()
      .nonnegative()
      .describe("Notional USD for this decision. MUST be exactly 0 for HOLD."),
    rationale: z
      .string()
      .trim()
      .min(1, "rationale must not be empty")
      .max(MAX_RATIONALE_CHARS)
      .describe("One concise, factual sentence explaining the decision. No prose output."),
  })
  .strict();

/**
 * Cross-field invariants that JSON Schema cannot express and that the model
 * therefore cannot be trusted to respect. Enforced here, in code, before risk.
 */
export const TradeDecisionSchema = DecisionWireSchema.superRefine((decision, ctx) => {
  if (decision.action === "HOLD" && decision.amount_usd !== 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["amount_usd"],
      message: "HOLD must not allocate capital (amount_usd must be exactly 0).",
    });
  }
  if (decision.action !== "HOLD" && decision.amount_usd <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["amount_usd"],
      message: `${decision.action} requires a strictly positive amount_usd.`,
    });
  }
});

export type TradeDecision = z.infer<typeof TradeDecisionSchema>;
export type TradeAction = TradeDecision["action"];

/** Normalised shape consumed by the risk layer (never the raw LLM string). */
export interface CanonicalDecision {
  readonly action: TradeAction;
  readonly ticker: string;
  readonly amountUsd: number;
  readonly rationale: string;
}

/**
 * Canonicalisation prevents case-based whitelist bypass ("voo" / "Voo" must
 * be treated identically to "VOO") and keeps the feed clean.
 */
export function canonicalizeDecision(decision: TradeDecision): CanonicalDecision {
  return {
    action: decision.action,
    ticker: decision.ticker.toUpperCase(),
    amountUsd: decision.amount_usd,
    rationale: decision.rationale,
  };
}

/** Provider-agnostic tool definition (OpenAI / Ollama / Anthropic tool_use). */
export interface ToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

const generatedParameters = zodToJsonSchema(DecisionWireSchema, {
  target: "jsonSchema7",
  $refStrategy: "none",
}) as object;

/**
 * Derived from the Zod wire schema => no duplicated, drifting schema.
 * `additionalProperties: false` is forced explicitly so the model is told the
 * same "no extra keys" rule that `.strict()` enforces at runtime.
 */
export const TRADE_DECISION_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "submit_trade_decision",
    description:
      "Submit exactly one trading decision for this cycle. Call this tool instead of writing conversational text.",
    parameters: {
      ...generatedParameters,
      additionalProperties: false,
      required: ["action", "ticker", "amount_usd", "rationale"],
    } as Record<string, unknown>,
  },
};
