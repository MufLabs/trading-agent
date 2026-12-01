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
function harness(rawJson: string, halted = false): Harness {
  const broker = new CountingBroker();
  const events: AuditEvent[] = [];
  const audit: AuditSink = {
    async record(event: AuditEvent): Promise<void> {
      events.push(event);
    },
  };
  const accountState: AccountStateProvider = {
    async getSnapshot(): Promise<AccountSnapshot> {
      return SNAPSHOT;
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
