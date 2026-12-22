import { jsonOk, route } from "../../../../lib/http";
import { getAgentStatus } from "../../../../server/agent-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Read-only control-plane snapshot for the dashboard. Contains no secrets and
 * is deliberately unauthenticated so the UI can render its safety banner even
 * before an operator has entered the admin secret. All MUTATIONS are gated.
 */
export const GET = (): Promise<Response> =>
  route(async () => jsonOk(await getAgentStatus()));
