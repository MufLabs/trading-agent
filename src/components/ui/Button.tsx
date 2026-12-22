import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "danger" | "primary" | "ghost" | "warning";

const VARIANTS: Record<ButtonVariant, string> = {
  danger:
    "bg-terminal-up text-white hover:bg-terminal-up/85 border-terminal-up/60 shadow-[0_0_20px_-6px_rgba(242,84,91,0.7)]",
  primary:
    "bg-terminal-accent/15 text-terminal-accent hover:bg-terminal-accent/25 border-terminal-accent/40",
  ghost:
    "bg-white/5 text-terminal-text hover:bg-white/10 border-terminal-border",
  warning:
    "bg-terminal-warn/15 text-terminal-warn hover:bg-terminal-warn/25 border-terminal-warn/40",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant | undefined;
  readonly children: ReactNode;
}

export function Button({
  variant = "ghost",
  className = "",
  children,
  ...rest
}: ButtonProps): ReactNode {
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-2 rounded border px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-colors focus:outline-none focus:ring-2 focus:ring-terminal-accent/60 disabled:cursor-not-allowed disabled:opacity-45 ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
