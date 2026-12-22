"use client";

import { createBrowserClient } from "@supabase/ssr";

/**
 * SUPABASE CLIENT FOR CLIENT COMPONENTS (realtime subscriptions).
 *
 * Uses @supabase/ssr's singleton-safe browser client with the PUBLIC ANON key
 * only. RLS limits this role to SELECT, so a compromised browser session can
 * read the dashboard but can NEVER flip the kill switch or rewrite trade
 * history -- all mutations go through authenticated Route Handlers.
 *
 * NEXT_PUBLIC_* references must stay as literal property accesses so Next.js
 * can inline them at build time. No service-role key exists in this bundle.
 */
let cached: ReturnType<typeof createBrowserClient> | null = null;

export function createBrowserSupabaseClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (url === undefined || url === "" || anonKey === undefined || anonKey === "") {
    throw new Error(
      "Supabase browser client is not configured (NEXT_PUBLIC_SUPABASE_URL / " +
        "NEXT_PUBLIC_SUPABASE_ANON_KEY). Realtime updates are disabled.",
    );
  }

  // A single client per browser tab avoids opening a new websocket per render.
  if (cached === null) {
    cached = createBrowserClient(url, anonKey);
  }
  return cached;
}

export function isSupabaseBrowserConfigured(): boolean {
  return (
    typeof process.env.NEXT_PUBLIC_SUPABASE_URL === "string" &&
    process.env.NEXT_PUBLIC_SUPABASE_URL.length > 0 &&
    typeof process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY === "string" &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY.length > 0
  );
}
