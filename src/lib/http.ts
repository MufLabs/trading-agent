import "server-only";

import { NextResponse } from "next/server";
import { safeErrorMessage } from "./errors";

/** A typed, intentional HTTP failure (as opposed to an unexpected throw). */
export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;

  public constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function jsonOk<T>(data: T, status = 200): NextResponse {
  return NextResponse.json({ ok: true, data }, { status });
}

export function jsonFail(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false, error: { code, message } }, { status });
}

/**
 * Single error boundary for every Route Handler.
 *  - HttpError  -> its own status/code, message is redacted before sending.
 *  - unexpected -> 500 with a GENERIC client message; the redacted detail is
 *    logged server-side only. Nothing about keys, SQL or stack traces escapes.
 */
export function handleRouteError(error: unknown): NextResponse {
  if (error instanceof HttpError) {
    return jsonFail(error.status, error.code, safeErrorMessage(error));
  }
  console.error("[api] unhandled route error:", safeErrorMessage(error));
  return jsonFail(500, "INTERNAL_ERROR", "Internal server error. Check server logs.");
}

export async function route(handler: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await handler();
  } catch (error: unknown) {
    return handleRouteError(error);
  }
}

/** Strict JSON body parsing with a size cap (no unbounded request bodies). */
export async function parseJsonBody(request: Request, maxBytes = 4_096): Promise<unknown> {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > maxBytes) {
    throw new HttpError(413, "BODY_TOO_LARGE", "Request body too large.");
  }
  if (raw.trim().length === 0) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }
}
