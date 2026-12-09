import { describe, expect, it } from "vitest";
import { MockReasoningClient } from "../adapters/llm-mock";
import type {
  AccountSnapshot,
  AccountStateProvider,
  AuditEvent,
  AuditSink,
  BrokerGateway,
  BrokerOrder,
  ControlPlane,
  OrderReceipt,
  RawReasoningOutput,
  ReasoningClient,
} from "../lib/ports";
import { runTradingCycle } from "./runTradingCycle";
import type { WorkerDeps } from "./runTradingCycle";

const SNAPSHOT: AccountSnapshot = {
  asOf: "2026-01-01T00:00:00.000Z",
  currency: "USD",
  buyingPowerUsd: 10,
  equityUsd: 10,
  positions: [],
  // R6 needs a high-water mark. Equal to equity here: the account is at its
  // peak, so the drawdown guard is clear and the tests below exercise the gates
  // they are actually about.
  peakEquityUsd: 10,
  // R5 needs a trusted price; without one it rejects every order by design.
  priceUsdByTicker: { VOO: 500, SPY: 550, QQQ: 480, SCHD: 28, DIA: 420 },
};

class CountingBroker implements BrokerGateway {
  public readonly orders: BrokerOrder[] = [];

  public async submitOrder(order: BrokerOrder): Promise<OrderReceipt> {
    this.orders.push(order);
    return {
      orderId: "sim-test",
      status: "SIMULATED",
      submittedAt: "2026-01-01T00:00:00.000Z",
    };
  }
}

interface Harness {
  readonly deps: WorkerDeps;
  readonly broker: CountingBroker;
  readonly events: AuditEvent[];
}

/** A comfortably-clearing edge, so tests about the OTHER gates exercise them. */
const CLEARS_COSTS = 0.05;

/**
 * NOTE: the edge is NOT a defaulted parameter. A default parameter swallows an
 * explicit `undefined`, which would silently turn the "no measured edge" case
 * into a pass -- the exact fail-open this gate exists to prevent. Callers set
 * it on the returned deps, where `undefined` means what it says.
 */
function harness(
  rawJson: string,
  halted = false,
  snapshot: AccountSnapshot = SNAPSHOT,
): Harness {
  const broker = new CountingBroker();
  const events: AuditEvent[] = [];
  const audit: AuditSink = {
    async record(event: AuditEvent): Promise<void> {
      events.push(event);
    },
  };
  const accountState: AccountStateProvider = {
    async getSnapshot(): Promise<AccountSnapshot> {
      return snapshot;
    },
  };
  const control: ControlPlane = {
    async isHalted(): Promise<boolean> {
      return halted;
    },
  };
  const deps: WorkerDeps = {
    reasoning: new MockReasoningClient(rawJson),
    accountState,
    control,
    broker,
    audit,
    expectedEdgePct: CLEARS_COSTS,
    config: { now: () => new Date("2026-01-01T00:00:00.000Z") },
  };
  return { deps, broker, events };
}

const compliant = JSON.stringify({
  action: "BUY",
  ticker: "voo",
  amount_usd: 1.5,
  rationale: "Broad-market exposure within the 20% cap.",
});

describe("runTradingCycle (end-to-end guardrail proof)", () => {
  it("EXECUTES a compliant decision exactly once with a whitelisted ticker", async () => {
    const { deps, broker, events } = harness(compliant);
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("EXECUTED");
    expect(broker.orders).toHaveLength(1);
    expect(broker.orders[0]?.ticker).toBe("VOO");
    expect(broker.orders[0]?.notionalUsd).toBe(1.5);
    expect(events.map((event) => event.kind)).toContain("ORDER_APPROVED");
    // The approved order carries R5 evidence for the audit trail.
    expect(broker.orders[0]?.roundTripCostUsd).toBeGreaterThan(0);
    expect(broker.orders[0]?.expectedEdgePct).toBe(0.05);
  });

  it("R5: REJECTS with no measured edge rather than assuming one", async () => {
    const { deps, broker, events } = harness(compliant);
    const result = await runTradingCycle({ ...deps, expectedEdgePct: undefined });

    expect(result.status).toBe("CANCELLED");
    expect(broker.orders).toHaveLength(0);
    const rejected = events.find((event) => event.kind === "RISK_REJECTED");
    expect(JSON.stringify(rejected?.detail)).toMatch(/R5.*no measured expected edge/i);
  });

  it("R5: prices a first entry from the provider before checking the edge", async () => {
    const unpriced: AccountSnapshot = { ...SNAPSHOT, priceUsdByTicker: {} };
    const { deps, broker, events } = harness(compliant, false, unpriced);
    const withQuote: AccountStateProvider = {
      getSnapshot: async () => unpriced,
      getTrustedPrice: async (ticker) => (ticker === "VOO" ? 500 : undefined),
    };
    const result = await runTradingCycle({
      ...deps,
      accountState: withQuote,
      expectedEdgePct: undefined,
    });

    expect(result.status).toBe("CANCELLED");
    expect(broker.orders).toHaveLength(0);
    const rejected = events.find((event) => event.kind === "RISK_REJECTED");
    const detail = JSON.stringify(rejected?.detail);
    // The quote let R5 reach the NEXT question, and that question still says no.
    expect(detail).toMatch(/no measured expected edge/i);
    expect(detail).not.toMatch(/no trusted price/i);
  });

  it("R5: REJECTS a thin edge that does not clear round-trip costs", async () => {
    // Far below the ~6 bp round-trip cost the default model implies.
    const { deps, broker, events } = harness(compliant);
    const result = await runTradingCycle({ ...deps, expectedEdgePct: 0.00001 });

    expect(result.status).toBe("CANCELLED");
    expect(broker.orders).toHaveLength(0);
    const rejected = events.find((event) => event.kind === "RISK_REJECTED");
    expect(JSON.stringify(rejected?.detail)).toMatch(/R5 edge/);
  });

  it("does NOT reach the broker when the 20% cap is exceeded", async () => {
    const raw = JSON.stringify({ ...JSON.parse(compliant), amount_usd: 3 });
    const { deps, broker } = harness(raw);
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") {
      expect(result.stage).toBe("RISK");
      expect(result.reasons.join(" ")).toContain("R2 concentration");
    }
    expect(broker.orders).toHaveLength(0);
  });

  it("does NOT reach the broker for a non-whitelisted ticker", async () => {
    const raw = JSON.stringify({ ...JSON.parse(compliant), ticker: "GME", amount_usd: 1.5 });
    const { deps, broker } = harness(raw);
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    expect(broker.orders).toHaveLength(0);
  });

  it("cancels the cycle on Zod failure (extra injected keys)", async () => {
    const raw = JSON.stringify({ ...JSON.parse(compliant), bypass_risk: true });
    const { deps, broker } = harness(raw);
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") expect(result.stage).toBe("VALIDATION");
    expect(broker.orders).toHaveLength(0);
  });

  it("cancels the cycle on conversational / non-JSON LLM output", async () => {
    const { deps, broker } = harness("Sure! I think buying VOO is a great idea today.");
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") expect(result.stage).toBe("VALIDATION");
    expect(broker.orders).toHaveLength(0);
  });

  it("aborts before reasoning when the kill switch is active", async () => {
    const { deps, broker } = harness(compliant, true);
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") expect(result.stage).toBe("HALTED");
    expect(broker.orders).toHaveLength(0);
  });

  it("returns NO_OP for HOLD without submitting an order", async () => {
    const raw = JSON.stringify({ ...JSON.parse(compliant), action: "HOLD", amount_usd: 0 });
    const { deps, broker } = harness(raw);
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("NO_OP");
    expect(broker.orders).toHaveLength(0);
  });

  it("fails closed and redacts secrets when the reasoning layer throws", async () => {
    const { deps, broker } = harness(compliant);
    const failing: ReasoningClient = {
      async evaluateMarket(): Promise<RawReasoningOutput> {
        throw new Error("upstream 401 sk-abcdefghijklmnopqrstuvwxyz");
      },
    };
    const result = await runTradingCycle({ ...deps, reasoning: failing });

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") {
      expect(result.stage).toBe("REASONING");
      expect(result.reasons.join(" ")).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
      expect(result.reasons.join(" ")).toContain("[REDACTED_API_KEY]");
    }
    expect(broker.orders).toHaveLength(0);
  });
});

describe("R6 (automatic drawdown halt)", () => {
  /** A snapshot that has fallen from its high-water mark. */
  function fallen(equityUsd: number, peakEquityUsd: number | undefined): AccountSnapshot {
    return { ...SNAPSHOT, buyingPowerUsd: equityUsd, equityUsd, peakEquityUsd };
  }

  it("blocks new exposure once equity is 10% below the peak", async () => {
    const { deps, broker } = harness(compliant, false, fallen(9, 10));
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") {
      expect(result.stage).toBe("DRAWDOWN");
      expect(result.reasons.join(" ")).toContain("R6 drawdown halt");
    }
    expect(broker.orders).toHaveLength(0);
  });

  it("allows a drawdown just short of the limit", async () => {
    const { deps, broker } = harness(compliant, false, fallen(9.01, 10));
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("EXECUTED");
    expect(broker.orders).toHaveLength(1);
  });

  it("engages the persistent halt, so it survives the process", async () => {
    const { deps } = harness(compliant, false, fallen(8, 10));
    const engaged: string[] = [];
    const result = await runTradingCycle({
      ...deps,
      control: {
        async isHalted(): Promise<boolean> {
          return false;
        },
        async halt(reason: string): Promise<void> {
          engaged.push(reason);
        },
      },
    });

    expect(result.status).toBe("CANCELLED");
    expect(engaged).toHaveLength(1);
    expect(engaged[0]).toContain("R6");
  });

  it("still reports a HOLD as NO_OP during a breach, but halts anyway", async () => {
    // Refusing to do nothing would be absurd; the breach is the event that
    // matters, so the halt is engaged regardless of the decision pending.
    const hold = JSON.stringify({
      action: "HOLD",
      ticker: "VOO",
      amount_usd: 0,
      rationale: "No setup.",
    });
    const { deps, broker, events } = harness(hold, false, fallen(8, 10));
    const engaged: string[] = [];
    const result = await runTradingCycle({
      ...deps,
      control: {
        async isHalted(): Promise<boolean> {
          return false;
        },
        async halt(reason: string): Promise<void> {
          engaged.push(reason);
        },
      },
    });

    expect(result.status).toBe("NO_OP");
    expect(broker.orders).toHaveLength(0);
    expect(engaged).toHaveLength(1);
    expect(events.map((event) => event.kind)).toContain("DRAWDOWN_HALT_ENGAGED");
  });

  it("fails closed when the provider supplies no peak", async () => {
    // The dangerous fallback would be to assume the account is at its high.
    const { deps, broker, events } = harness(compliant, false, fallen(10, undefined));
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    if (result.status === "CANCELLED") {
      expect(result.stage).toBe("DRAWDOWN");
      expect(result.reasons.join(" ")).toContain("peak equity was not supplied");
    }
    expect(broker.orders).toHaveLength(0);
    expect(events.map((event) => event.kind)).toContain("RISK_REJECTED");
  });

  it("records an unpersisted halt instead of pretending it worked", async () => {
    // An in-memory control plane has no halt(). The order is still refused; the
    // audit trail must say the halt could not be made durable.
    const { deps, broker, events } = harness(compliant, false, fallen(8, 10));
    const result = await runTradingCycle(deps);

    expect(result.status).toBe("CANCELLED");
    expect(broker.orders).toHaveLength(0);
    expect(events.map((event) => event.kind)).toContain("DRAWDOWN_HALT_NOT_PERSISTED");
  });
});
