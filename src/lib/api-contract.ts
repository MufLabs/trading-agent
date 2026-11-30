import { z } from "zod";
import { LIQUIDATION_STATUSES } from "./supabase/schema";

/**
 * SHARED API CONTRACT (safe to import from Server AND Client Components).
 *
 * Outbound responses and inbound bodies are validated, so the browser never
 * trusts a raw `fetch()` JSON blob and the server never trusts a request body.
 * No secrets, no SDK imports, no `server-only` here.
 */

export const OkEnvelopeSchema = <S extends z.ZodTypeAny>(data: S) =>
  z.object({ ok: z.literal(true), data });

export const ErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }),
});

export const KillRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(200),
  })
  .strict();

export const ResumeRequestSchema = z.object({}).strict();

export const LiquidationResultSchema = z.object({
  status: z.enum(LIQUIDATION_STATUSES),
  dryRun: z.boolean(),
  cancelledOrders: z.number().int().nonnegative(),
  closedPositions: z.number().int().nonnegative(),
  remainingSymbols: z.array(z.string()),
  failures: z.array(z.string()),
  completedAt: z.string(),
});

export const AgentStatusSchema = z.object({
  halted: z.boolean(),
  haltReason: z.string().nullable(),
  haltedAt: z.string().nullable(),
  haltedBy: z.string(),
  liquidationStatus: z.enum(LIQUIDATION_STATUSES),
  liquidationDetail: z.record(z.unknown()),
  lastCycleAt: z.string().nullable(),
  updatedAt: z.string(),
  dryRun: z.boolean(),
  marketHoursOnly: z.boolean(),
});

export const KillResponseSchema = z.object({
  halted: z.literal(true),
  cycleId: z.string(),
  liquidation: LiquidationResultSchema,
});

export const ResumeResponseSchema = z.object({
  halted: z.literal(false),
  warning: z.string().nullable(),
});

/** Serialised worker cycle outcome (union collapsed to a dashboard-safe DTO). */
export const CycleResponseSchema = z.object({
  status: z.enum(["EXECUTED", "NO_OP", "CANCELLED", "FAILED", "SKIPPED"]),
  cycleId: z.string().nullable(),
  stage: z.string().nullable(),
  reasons: z.array(z.string()),
  error: z.string().nullable(),
  orderTicker: z.string().nullable(),
  orderNotionalUsd: z.number().nullable(),
  dryRun: z.boolean(),
  durationMs: z.number().int().nonnegative(),
});

export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export type LiquidationResultDto = z.infer<typeof LiquidationResultSchema>;
export type CycleResponse = z.infer<typeof CycleResponseSchema>;
export type KillResponse = z.infer<typeof KillResponseSchema>;
export type ResumeResponse = z.infer<typeof ResumeResponseSchema>;

/** Client-side envelope parser: returns a typed result or a readable error. */
export function parseApiResponse<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
): { ok: true; data: z.infer<S> } | { ok: false; message: string } {
  const outer = z
    .object({ ok: z.boolean(), data: z.unknown(), error: z.unknown() })
    .safeParse(value);
  if (!outer.success) return { ok: false, message: "Malformed API response." };
  if (outer.data.ok !== true) {
    const err = ErrorEnvelopeSchema.safeParse(value);
    return {
      ok: false,
      message: err.success ? err.data.error.message : "API returned an error.",
    };
  }
  const parsed = schema.safeParse(outer.data.data);
  if (!parsed.success) {
    return { ok: false, message: "API response failed schema validation." };
  }
  return { ok: true, data: parsed.data as z.infer<S> };
}
