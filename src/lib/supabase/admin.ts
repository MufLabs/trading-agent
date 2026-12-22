import "server-only";

import { createClient } from "@supabase/supabase-js";
import { requireEnv } from "../env";

/**
 * PRIVILEGED SUPABASE CLIENT -- SERVER ONLY.
 *
 * The SERVICE ROLE KEY bypasses RLS. It is the ONLY client allowed to write
 * `trades`, `portfolio_snapshots` and `agent_control`. It must never be
 * imported into a Client Component or prefixed with NEXT_PUBLIC_; both are
 * enforced by `import "server-only"` and by the absence of an anon fallback.
 *
 * `persistSession: false` prevents any token being written to cookies/storage,
 * which would otherwise leak a privileged session into a browser context.
 */
export function createAdminSupabaseClient() {
  const url = requireEnv(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    "NEXT_PUBLIC_SUPABASE_URL",
  );
  const serviceRoleKey = requireEnv(
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    "SUPABASE_SERVICE_ROLE_KEY",
  );

  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
