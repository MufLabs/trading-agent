import { KillRequestSchema } from "../../../../lib/api-contract";
import { assertAdminSecret } from "../../../../lib/auth";
import { HttpError, jsonOk, parseJsonBody, route } from "../../../../lib/http";
import { engageKillSwitchFlow } from "../../../../server/agent-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * RED KILL SWITCH endpoint.
 *
 * Authentication happens BEFORE any body parsing or state change. The halt is
 * persisted FIRST inside `engageKillSwitchFlow`, then liquidation is attempted;
 * a failed liquidation still leaves the agent halted (and is reported as such).
 */
export const POST = (request: Request): Promise<Response> =>
  route(async () => {
    assertAdminSecret(request);

    const raw = await parseJsonBody(request);
    const parsed = KillRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(
        400,
        "INVALID_BODY",
        "Expected a JSON body with a non-empty `reason` (max 200 chars).",
      );
    }

    return jsonOk(
      await engageKillSwitchFlow(parsed.data.reason, "dashboard-operator"),
      200,
    );
  });
