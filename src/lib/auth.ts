import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { HttpError } from "./http";

/**
 * ===========================================================================
 * ROUTE AUTHENTICATION -- constant-time secret comparison
 * ===========================================================================
 *
 * A missing secret is DENY-BY-DEFAULT (503), never "allow in dev mode".
 * Comparing SHA-256 digests with timingSafeEqual avoids both a length leak and
 * a byte-by-byte timing oracle that a naive `===` would expose.
 */
function constantTimeEqual(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

function requiredSecret(name: "CRON_SECRET" | "AGENT_ADMIN_SECRET"): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new HttpError(
      503,
      "SECRET_NOT_CONFIGURED",
      `${name} is not configured on the server; refusing the request.`,
    );
  }
  return value;
}

/** Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. */
export function assertCronSecret(request: Request): void {
  const expected = requiredSecret("CRON_SECRET");
  const provided = bearerToken(request);
  if (provided === null) {
    throw new HttpError(401, "UNAUTHORIZED", "Missing bearer token.");
  }
  if (!constantTimeEqual(provided, expected)) {
    throw new HttpError(401, "UNAUTHORIZED", "Invalid cron credentials.");
  }
}

/**
 * Operator actions (kill / resume / manual cycle). The dashboard sends the
 * secret once per action via `x-admin-secret`; Bearer is also accepted for
 * curl / CLI use. The value is never persisted to localStorage or a cookie.
 */
export function assertAdminSecret(request: Request): void {
  const expected = requiredSecret("AGENT_ADMIN_SECRET");
  const provided = request.headers.get("x-admin-secret") ?? bearerToken(request);
  if (provided === null || provided.length === 0) {
    throw new HttpError(401, "UNAUTHORIZED", "Missing admin secret.");
  }
  if (!constantTimeEqual(provided, expected)) {
    throw new HttpError(401, "UNAUTHORIZED", "Invalid admin credentials.");
  }
}
