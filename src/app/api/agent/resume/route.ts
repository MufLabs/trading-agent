import { ResumeRequestSchema } from "../../../../lib/api-contract";
import { assertAdminSecret } from "../../../../lib/auth";
import { HttpError, jsonOk, parseJsonBody, route } from "../../../../lib/http";
import { resumeAgentFlow } from "../../../../server/agent-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Explicit, authenticated re-arm. There is NO automatic un-halt: after a kill
 * switch an operator must consciously resume, and the response warns if the
 * preceding liquidation was PARTIAL / FAILED / a DRY RUN.
 */
export const POST = (request: Request): Promise<Response> =>
  route(async () => {
    assertAdminSecret(request);

    const raw = await parseJsonBody(request);
    if (!ResumeRequestSchema.safeParse(raw).success) {
      throw new HttpError(400, "INVALID_BODY", "Expected an empty JSON object `{}`.");
    }

    return jsonOk(await resumeAgentFlow("dashboard-operator"));
  });
