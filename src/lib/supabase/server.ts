import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { requireEnv } from "../env";

/**
 * SUPABASE CLIENT FOR NEXT.JS APP ROUTER SERVER CODE
 * (Server Components, Route Handlers, Server Actions)
 *
 * Uses @supabase/ssr + the ANON key, so RLS applies. Cookie plumbing keeps an
 * auth session refreshable; the `try/catch` around setAll is the documented
 * Next.js pattern -- a Server Component may not write cookies, in which case a
 * middleware refresh is responsible. For this read-only MVP the anon role has
 * SELECT-only policies (see 002_rls_realtime.sql).
 *
 * `import "server-only"` makes it a BUILD ERROR to import this from a Client
 * Component. The service-role key is NEVER referenced here.
 */
export async function createServerSupabaseClient() {
  const url = requireEnv(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    "NEXT_PUBLIC_SUPABASE_URL",
  );
  const anonKey = requireEnv(
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  );
  const cookieStore = await cookies();

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const cookie of cookiesToSet) {
            cookieStore.set(cookie.name, cookie.value, cookie.options);
          }
        } catch {
          // Server Component render: cannot write cookies. Session refresh is
          // handled by middleware/auth callbacks instead. Reads are unaffected.
        }
      },
    },
  });
}
