import type { NextResponse } from "next/server";
import { assertCronSecret } from "../../../lib/auth";
import { jsonOk, route } from "../../../lib/http";
import { runProductionCycle } from "../../../server/agent-service";

// The Alpaca SDK and node:crypto auth require the Node.js runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Vercel Cron endpoint. Vercel invokes crons with GET; POST is also accepted
 * for local rehearsal / external schedulers. Both require the same bearer
 * secret -- an unauthenticated request can never start a trading cycle.
 *
 * The "halt" is enforced INSIDE the worker (Gate 0 reads the persisted
 * agent_control row), so a halted agent still returns 200 here with a
 * CANCELLED/HALTED result rather than silently doing nothing.
 */
function handle(request: Request): Promise<NextResponse> {
  assertCronSecret(request);
  return runProductionCycle().then(jsonOk);
}

export const GET = (request: Request): Promise<NextResponse> =>
  route(() => handle(request));

export const POST = (request: Request): Promise<NextResponse> =>
  route(() => handle(request));
