"use client";

import { z } from "zod";
import { parseApiResponse } from "./api-contract";

/**
 * Client-side API helper. Every response is schema-validated before use, and
 * the admin secret is sent as a request header only (never in a URL, never in
 * localStorage, never in a cookie). It lives in memory for the current tab.
 */
export async function postAdmin<S extends z.ZodTypeAny>(
  path: string,
  schema: S,
  body: unknown,
  adminSecret: string,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; message: string }> {
  if (adminSecret.trim().length === 0) {
    return { ok: false, message: "Enter the AGENT_ADMIN_SECRET first." };
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-admin-secret": adminSecret,
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: "Network error: could not reach the API." };
  }

  let json: unknown;
  try {
    json = (await response.json()) as unknown;
  } catch {
    return { ok: false, message: `API returned a non-JSON response (HTTP ${response.status}).` };
  }

  if (!response.ok) {
    const envelope = z
      .object({ error: z.object({ message: z.string() }) })
      .safeParse(json);
    return {
      ok: false,
      message: envelope.success
        ? envelope.data.error.message
        : `Request failed with HTTP ${response.status}.`,
    };
  }

  return parseApiResponse(schema, json);
}

export async function fetchStatus<S extends z.ZodTypeAny>(
  schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; message: string }> {
  try {
    const response = await fetch("/api/agent/status", { cache: "no-store" });
    const json: unknown = await response.json();
    if (!response.ok) {
      return { ok: false, message: `Status endpoint returned HTTP ${response.status}.` };
    }
    return parseApiResponse(schema, json);
  } catch {
    return { ok: false, message: "Network error: could not read agent status." };
  }
}
