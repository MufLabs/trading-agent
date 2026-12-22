import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

/**
 * Root layout. Deliberately thin: no providers, no data fetching, no secrets.
 *
 * Authentication/authorization state is NOT kept here. Every mutation goes
 * through an API route that re-checks AGENT_ADMIN_SECRET server-side, so a
 * rendered page never confers privilege on the browser.
 */
export const metadata: Metadata = {
  title: "Autonomous Trading Agent · Paper Console",
  description:
    "Operator console for an LLM-driven, risk-gated fractional ETF trading agent on Alpaca Paper Trading.",
  // A private financial console must never be indexed or cached by a CDN.
  robots: { index: false, follow: false, nocache: true },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#0a0e14",
  width: "device-width",
  initialScale: 1,
};

export interface RootLayoutProps {
  readonly children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps): ReactNode {
  return (
    <html lang="en">
      <body className="min-h-screen bg-terminal-bg font-mono text-terminal-text antialiased">
        {children}
      </body>
    </html>
  );
}
