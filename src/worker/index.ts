import "dotenv/config";
import { SimulatedAlpacaPaperBroker } from "../adapters/alpaca-simulated";
import { ConsoleAuditSink, EnvControlPlane, StaticAccountState } from "../adapters/local-state";
import { MAX_ALLOCATION_PCT } from "../lib/config";
import { loadEnv, tauricTimeoutFloorWarning } from "../lib/env";
import { safeErrorMessage } from "../lib/errors";
import { createReasoningClient, reasoningTimeoutMs } from "./createReasoningClient";
import { runTradingCycle } from "./runTradingCycle";
import type { WorkerDeps } from "./runTradingCycle";

function cliDecision(): string | undefined {
  const index = process.argv.indexOf("--decision");
  return index >= 0 ? process.argv[index + 1] : undefined;
}

/**
 * Offline CLI entry point. Deliberately uses in-memory state and a SIMULATED
 * broker regardless of provider: this command is for rehearsing guardrails,
 * never for placing orders. The Next.js cron route is the production path.
 */
async function main(): Promise<void> {
  const env = loadEnv();

  // Surface a corrected deadline instead of letting the operator believe a
  // pinned TAURIC_TIMEOUT_MS is in effect. Safe to warn: the correction only
  // ever makes the wait LONGER, never shortens it.
  const deadlineWarning = tauricTimeoutFloorWarning(env);
  if (deadlineWarning !== undefined) console.warn(`[worker] ${deadlineWarning}`);

  const deps: WorkerDeps = {
    reasoning: createReasoningClient(env, { rawJson: cliDecision() }),
    accountState: new StaticAccountState(env.STARTING_CAPITAL_USD),
    control: new EnvControlPlane(env.AGENT_HALTED === "true"),
    broker: new SimulatedAlpacaPaperBroker(),
    audit: new ConsoleAuditSink(),
    config: { llmTimeoutMs: reasoningTimeoutMs(env) },
  };

  const capUsd = env.STARTING_CAPITAL_USD * MAX_ALLOCATION_PCT;
  console.log(
    `[worker] provider=${env.LLM_MODE} buyingPower=$${env.STARTING_CAPITAL_USD.toFixed(2)} ` +
      `hardCap=$${capUsd.toFixed(2)} halted=${env.AGENT_HALTED} (PAPER / SIMULATED)`,
  );
  console.log(
    "[worker] offline rehearsal: LLM_MODE=mock npm run worker -- --decision '<raw json>'",
  );

  const result = await runTradingCycle(deps);
  console.log("\n[worker] cycle result:\n" + JSON.stringify(result, null, 2));
  if (result.status === "FAILED") process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error("[worker] fatal:", safeErrorMessage(error));
  process.exitCode = 1;
});
