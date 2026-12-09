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

  /**
   * No positions and NO PRICES.
   *
   * This adapter backs the offline CLI rehearsal, which has no market data
   * feed. It must not fabricate a price to make R5 pass: a made-up price is
   * exactly the assumption the cost gate exists to refuse. R5 therefore
   * rejects every order here, and the worker says so explicitly. Use the
   * Next.js cron path (Alpaca snapshots carry real quotes) for anything that
   * needs to clear the gate.
   */
  public async getSnapshot(): Promise<AccountSnapshot> {
    return {
      asOf: new Date().toISOString(),
      currency: "USD",
      buyingPowerUsd: this.startingCapitalUsd,
      equityUsd: this.startingCapitalUsd,
      // No history in a rehearsal, so the first observation is the peak. That
      // is what a real provider does on a fresh account, and it keeps R6 clear
      // instead of blocking the CLI on a number it could never have.
      peakEquityUsd: this.startingCapitalUsd,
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
