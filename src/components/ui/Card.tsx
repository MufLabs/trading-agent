import type { ReactNode } from "react";

export interface CardProps {
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly action?: ReactNode | undefined;
  readonly children: ReactNode;
  readonly className?: string | undefined;
  readonly padded?: boolean | undefined;
}

/** Shared panel shell for the dashboard. */
export function Card({
  title,
  subtitle,
  action,
  children,
  className = "",
  padded = true,
}: CardProps): ReactNode {
  return (
    <section
      className={`rounded-lg border border-terminal-border bg-terminal-panel shadow-panel ${className}`}
    >
      {(title !== undefined || action !== undefined) && (
        <header className="flex items-start justify-between gap-3 border-b border-terminal-border px-4 py-3">
          <div className="min-w-0">
            {title !== undefined && (
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-terminal-text">
                {title}
              </h2>
            )}
            {subtitle !== undefined && (
              <p className="mt-1 text-xs text-terminal-muted">{subtitle}</p>
            )}
          </div>
          {action}
        </header>
      )}
      <div className={padded ? "p-4" : ""}>{children}</div>
    </section>
  );
}
