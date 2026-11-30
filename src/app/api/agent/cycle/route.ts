import { assertAdminSecret } from "../../../../lib/auth";
import { jsonOk, route } from "../../../../lib/http";
import { runProductionCycle } from "../../../../server/agent-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Manual "run one cycle" trigger for local development -- Vercel Cron is not
 * available on `npm run dev`. Same worker, same gates, same audit sink; only
 * the authentication differs (admin secret instead of cron secret).
 */
export const POST = (request: Request): Promise<Response> =>
  route(async () => {
    assertAdminSecret(request);
    return jsonOk(await runProductionCycle());
  });
