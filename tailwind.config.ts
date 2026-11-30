import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        mono: [
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "Liberation Mono",
          "monospace",
        ],
      },
      colors: {
        // Trading terminal palette. Chinese-market convention is respected in
        // the P&L widgets: gains are red, losses are green.
        terminal: {
          bg: "#0a0e14",
          panel: "#111820",
          border: "#1e2a38",
          muted: "#7d8da3",
          text: "#dce6f2",
          accent: "#4cc2ff",
          up: "#f2545b",
          down: "#2ecc8f",
          warn: "#f5a623",
        },
      },
      boxShadow: {
        panel: "0 1px 0 0 rgba(255,255,255,0.03) inset, 0 8px 24px -12px rgba(0,0,0,0.8)",
      },
    },
  },
  plugins: [],
};

export default config;
