import type {
  AccountSnapshot,
  AccountStateProvider,
  AuditEvent,
  AuditSink,
  ControlPlane,
} from "../lib/ports";

/**
 * Step 1 in-memory adapters. Step 2 swaps these for Supabase tables
 * (`portfolio_snapshots`, `agent_control`, `trades`, `decision_log`) and step 3
 * for the live Alpaca account endpoint -- WITHOUT changing any port or any
 * line of the worker orchestrator.
 */

export class StaticAccountState implements AccountStateProvider {
  private readonly startingCapitalUsd: number;

  public constructor(startingCapitalUsd: number) {
    this.startingCapitalUsd = startingCapitalUsd;
  }

  public async getSnapshot(): Promise<AccountSnapshot> {
    return {
      asOf: new Date().toISOString(),
      currency: "USD",
      buyingPowerUsd: this.startingCapitalUsd,
      equityUsd: this.startingCapitalUsd,
      positions: [],
    };
  }
}

/**
 * Kill-switch stub. Step 2's implementation reads a persisted `halted` flag
 * from Supabase so the Next.js dashboard and the cron worker share one source
 * of truth. The worker re-reads it three times per cycle (see runTradingCycle).
 */
export class EnvControlPlane implements ControlPlane {
  private readonly halted: boolean;

  public constructor(halted: boolean) {
    this.halted = halted;
  }

  public async isHalted(): Promise<boolean> {
    return this.halted;
  }
}

export class ConsoleAuditSink implements AuditSink {
  public async record(event: AuditEvent): Promise<void> {
    console.log(
      `[audit ${event.at}] ${event.cycleId} ${event.kind} ${JSON.stringify(event.detail)}`,
    );
  }
}
