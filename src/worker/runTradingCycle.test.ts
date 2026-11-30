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
