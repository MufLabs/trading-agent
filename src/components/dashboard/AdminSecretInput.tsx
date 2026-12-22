"use client";

import type { ReactNode } from "react";
import { useState } from "react";

export interface AdminSecretInputProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
}

/**
 * In-memory-only operator credential. It is NEVER written to localStorage,
 * sessionStorage, a cookie or a URL, and it is cleared when the tab closes.
 * Without it the kill switch / resume / manual-cycle endpoints return 401.
 */
export function AdminSecretInput({ value, onChange }: AdminSecretInputProps): ReactNode {
  const [visible, setVisible] = useState(false);

  return (
    <div>
      <label
        htmlFor="admin-secret"
        className="block text-[10px] uppercase tracking-widest text-terminal-muted"
      >
        Admin secret (AGENT_ADMIN_SECRET)
      </label>
      <div className="mt-1.5 flex gap-2">
        <input
          id="admin-secret"
          type={visible ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="paste once for this tab"
          className="min-w-0 flex-1 rounded border border-terminal-border bg-black/30 px-2 py-2 font-mono text-xs text-terminal-text placeholder:text-terminal-muted/50 focus:border-terminal-accent/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => setVisible((previous) => !previous)}
          className="rounded border border-terminal-border px-2 font-mono text-[10px] uppercase text-terminal-muted hover:text-terminal-text"
          aria-label={visible ? "Hide secret" : "Show secret"}
        >
          {visible ? "hide" : "show"}
        </button>
      </div>
      <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-terminal-muted/70">
        Held in memory only. Required for halt, resume and manual cycle actions.
      </p>
    </div>
  );
}
