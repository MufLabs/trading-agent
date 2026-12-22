"use client";

import type { ReactNode } from "react";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";

export interface ErrorBoundaryProps {
  readonly error: Error & { readonly digest?: string | undefined };
  readonly reset: () => void;
}

/**
 * Route-level error boundary.
 *
 * SECURITY: the raw error message is intentionally NOT rendered. Server errors
 * may contain upstream details (Alpaca/Supabase/OpenAI responses, URLs, keys).
 * Next.js already sanitises server errors in production; we show only the
 * opaque digest, which can be correlated with server logs that themselves go
 * through safeErrorMessage(). Nothing here is written to localStorage or to a
 * third party.
 */
export default function DashboardError({ error, reset }: ErrorBoundaryProps): ReactNode {
  const digest = error.digest ?? "unavailable";

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <Card
        title="Console unavailable"
        subtitle="The dashboard failed to render. No order was placed by this error."
      >
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-terminal-muted">
            Trading state could not be loaded. The agent is designed to fail
            closed: a failed read never becomes an approval. Verify Supabase
            connectivity and that both migrations were applied, then retry.
          </p>
          <dl className="font-mono text-[11px] text-terminal-muted">
            <div className="flex justify-between border-b border-terminal-border py-2">
              <dt>reference</dt>
              <dd className="text-terminal-text">{digest}</dd>
            </div>
          </dl>
          <Button variant="primary" onClick={reset}>
            retry
          </Button>
        </div>
      </Card>
    </main>
  );
}
