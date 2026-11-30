import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The Alpaca v5 SDK is CommonJS and uses Node built-ins. Keeping it external
  // on the server avoids bundler interop surprises; it is never a client dep.
  serverExternalPackages: ["@alpacahq/alpaca-trade-api"],
};

export default nextConfig;
