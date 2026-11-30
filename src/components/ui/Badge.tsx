import type { ReactNode } from "react";
import type { BadgeTone } from "../../lib/format";

const TONES: Record<BadgeTone, string> = {
  neutral: "border-terminal-border bg-white/5 text-terminal-muted",
  success:
    "border-terminal-down/30 bg-terminal-down/10 text-terminal-down",
  danger: "border-terminal-up/30 bg-terminal-up/10 text-terminal-up",
  warning: "border-terminal-warn/30 bg-terminal-warn/10 text-terminal-warn",
  info: "border-terminal-accent/30 bg-terminal-accent/10 text-terminal-accent",
};

export interface BadgeProps {
  readonly tone?: BadgeTone | undefined;
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

export function Badge({ tone = "neutral", children, className = "" }: BadgeProps): ReactNode {
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${TONES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
