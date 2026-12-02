#!/usr/bin/env node
/**
 * Runs Next.js with DEMO_MODE=true, in any shell.
 *
 * Why this file exists: `DEMO_MODE=true npm run dev` is bash syntax. In
 * PowerShell it fails with "The term 'DEMO_MODE=true' is not recognized", and
 * in cmd.exe with "'DEMO_MODE' is not recognized". Passing the variable through
 * Node's spawn() avoids the shell entirely, so the same command works on
 * Windows, macOS and Linux.
 *
 * Usage: node scripts/demo.mjs [dev|build|start]
 */

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMANDS = new Set(["dev", "build", "start"]);

const command = process.argv[2] ?? "dev";

if (!COMMANDS.has(command)) {
  console.error(`Unknown command "${command}". Use one of: dev, build, start.`);
  process.exit(1);
}

// Forward anything after the command, so `npm run demo -- --port 3001` works
// without relying on shell-specific variable syntax.
const forwarded = process.argv.slice(3);

const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");

const child = spawn(process.execPath, [nextBin, command, ...forwarded], {
  cwd: ROOT,
  stdio: "inherit",
  env: { ...process.env, DEMO_MODE: "true" },
});

child.on("error", (error) => {
  console.error("Could not start Next.js:", error.message);
  console.error("Run `npm install` first.");
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
