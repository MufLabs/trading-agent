import { describe, expect, it } from "vitest";
import type { BrokerOrder } from "../lib/ports";
import {
  AlpacaPaperAdapter,
  OFFICIAL_ALPACA_PAPER_HOST,
} from "./alpaca-paper";
import type {
  AlpacaCreateOrderRequest,
  AlpacaTradingPort,
} from "./alpaca-paper";

/**
 * Tests inject a fake `AlpacaTradingPort`, so NO network request is ever made
 * and no credential is needed. This is the payoff of keeping the SDK behind a
 * port: every risky branch (timeout, partial liquidation, corrupt response) can
 * be rehearsed deterministically.
 */

const ACCOUNT_10_USD = {
  buyingPower: "10.00",
  equity: "10.00",
  currency: "USD",
  accountBlocked: false,
  tradingBlocked: false,
};

class FakeAlpacaPort implements AlpacaTradingPort {
  public accountResponse: unknown = ACCOUNT_10_USD;
  /** Consumed in order; the last entry is reused once the queue is exhausted. */
  public positionResponses: unknown[] = [[]];
  public clockResponse: unknown = { isOpen: true };
  public orderResponse: unknown = { id: "alp-order-1" };
  public cancelResponse: unknown = [];
  public closeResponse: unknown = [];
  /** Trusted latest trade, used when the account holds no position. */
  public latestPrices: Record<string, number> = {
    VOO: 500,
    SPY: 550,
    QQQ: 480,
    SCHD: 28,
    DIA: 420,
  };
  public priceThrows = false;

  public postThrows: unknown = null;
  public lookupResponse: unknown = null;
  public lookupThrows = false;
  public clockThrows = false;

  public readonly posted: AlpacaCreateOrderRequest[] = [];
  public readonly lookups: string[] = [];
  public readonly calls: string[] = [];

  public async getAccount(): Promise<unknown> {
    this.calls.push("getAccount");
    return this.accountResponse;
  }

  public async getOpenPositions(): Promise<unknown> {
    this.calls.push("getOpenPositions");
    // Consume staged responses in order; reuse the last one once exhausted.
    const next =
      this.positionResponses.length > 1
        ? this.positionResponses.shift()
        : this.positionResponses[0];
    return next ?? [];
  }

  public async postOrder(request: AlpacaCreateOrderRequest): Promise<unknown> {
    this.calls.push("postOrder");
    this.posted.push(request);
    if (this.postThrows !== null) throw this.postThrows;
    return this.orderResponse;
  }

  public async getOrderByClientOrderId(clientOrderId: string): Promise<unknown> {
    this.calls.push("getOrderByClientOrderId");
    this.lookups.push(clientOrderId);
    if (this.lookupThrows) throw new Error("404 not found");
    return this.lookupResponse;
  }

  public async cancelAllOrders(): Promise<unknown> {
    this.calls.push("cancelAllOrders");
    return this.cancelResponse;
  }

  public async closeAllPositions(cancelOrders: boolean): Promise<unknown> {
    this.calls.push(`closeAllPositions:${String(cancelOrders)}`);
    return this.closeResponse;
  }

  public async getClock(): Promise<unknown> {
    this.calls.push("legacyClock");
    if (this.clockThrows) throw new Error("clock endpoint down");
    return this.clockResponse;
  }

  public async getLatestPrice(symbol: string): Promise<unknown> {
    this.calls.push(`getLatestPrice:${symbol}`);
    if (this.priceThrows) throw new Error("market data down");
    return this.latestPrices[symbol.toUpperCase()];
  }
}

function compliantOrder(overrides: Partial<BrokerOrder> = {}): BrokerOrder {
  return {
    side: "BUY",
    ticker: "VOO",
    notionalUsd: 1.5,
    rationale: "Small broad-market ETF allocation under the 20% cap.",
    decidedAt: "2026-01-01T00:00:00.000Z",
    cycleId: "cycle-test-0001",
    capUsdAtDecision: 2,
    // R5 re-checks the cost gate against a fresh snapshot; the order must
    // carry the edge it was approved against, exactly as the worker does.
    expectedEdgePct: 0.05,
    ...overrides,
  };
}

/**
 * A held position carrying a trusted price. R5 needs one to model costs, and
 * the snapshot has no other price source in these tests.
 */
function pricedPosition(symbol = "VOO", marketValue = "1.50"): unknown {
  return [{ symbol, qty: "0.00300", marketValue, currentPrice: "500.00" }];
}

function makeAdapter(
  port: FakeAlpacaPort,
  dryRun: boolean,
): AlpacaPaperAdapter {
  return new AlpacaPaperAdapter({
    port,
    dryRun,
    timeoutMs: 1_000,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
}

describe("AlpacaPaperAdapter.getSnapshot (trusted state boundary)", () => {
  it("maps decimal-string money and uppercases position tickers", async () => {
    const port = new FakeAlpacaPort();
    port.positionResponses = [
      [{ symbol: "voo", qty: "0.01234", marketValue: "1.50" }],
    ];
    const snapshot = await makeAdapter(port, true).getSnapshot();

    expect(snapshot.currency).toBe("USD");
    expect(snapshot.buyingPowerUsd).toBe(10);
    expect(snapshot.equityUsd).toBe(10);
    expect(snapshot.positions).toEqual([
      { ticker: "VOO", quantity: 0.01234, marketValueUsd: 1.5 },
    ]);
  });

  it("fails closed on a non-USD account and on corrupt numeric strings", async () => {
    const badCurrency = new FakeAlpacaPort();
    badCurrency.accountResponse = { ...ACCOUNT_10_USD, currency: "EUR" };
    await expect(makeAdapter(badCurrency, true).getSnapshot()).rejects.toThrow(/Zod validation/);

    const badNumber = new FakeAlpacaPort();
    badNumber.accountResponse = { ...ACCOUNT_10_USD, buyingPower: "Infinity" };
    await expect(makeAdapter(badNumber, true).getSnapshot()).rejects.toThrow(/Zod validation/);
  });

  it("fails closed when Alpaca reports the account as blocked", async () => {
    const port = new FakeAlpacaPort();
    port.accountResponse = { ...ACCOUNT_10_USD, tradingBlocked: true };
    await expect(makeAdapter(port, true).getSnapshot()).rejects.toThrow(/blocked/);
  });
});

describe("AlpacaPaperAdapter.getTrustedPrice", () => {
  it("returns a validated broker quote for a whitelisted first entry", async () => {
    const port = new FakeAlpacaPort();
    const adapter = makeAdapter(port, true);

    await expect(adapter.getTrustedPrice("voo")).resolves.toBe(500);
    expect(port.calls).toContain("getLatestPrice:VOO");
  });

  it("returns undefined -- not a guessed price -- on bad or missing quotes", async () => {
    const port = new FakeAlpacaPort();
    port.latestPrices = { VOO: Number.NaN };
    const adapter = makeAdapter(port, true);

    await expect(adapter.getTrustedPrice("VOO")).resolves.toBeUndefined();
    await expect(adapter.getTrustedPrice("GME")).resolves.toBeUndefined();

    port.priceThrows = true;
    await expect(adapter.getTrustedPrice("VOO")).resolves.toBeUndefined();
  });
});

describe("AlpacaPaperAdapter.submitOrder", () => {
  /**
   * R5 needs a trusted price for the ticker being ordered. The default fake
   * port returns no positions, so every case here seeds one priced VOO
   * holding -- which is also the realistic shape: this adapter only ever
   * sees an order on an account it just read.
   */
  function portWithPricedVoo(): FakeAlpacaPort {
    const port = new FakeAlpacaPort();
    port.positionResponses = [pricedPosition()];
    return port;
  }

  it("DRY RUN logs a fractional notional payload and never POSTs", async () => {
    const port = portWithPricedVoo();
    const receipt = await makeAdapter(port, true).submitOrder(compliantOrder());

    expect(receipt.status).toBe("SIMULATED");
    expect(receipt.dryRun).toBe(true);
    expect(receipt.clientOrderId).toBe("mvp-cycle-test-0001");
    expect(port.posted).toHaveLength(0);
    expect(port.calls).not.toContain("postOrder");
  });

  it("submits a notional (fractional) market order with a stable client_order_id", async () => {
    const port = portWithPricedVoo();
    const receipt = await makeAdapter(port, false).submitOrder(compliantOrder());

    expect(receipt.status).toBe("ACCEPTED");
    expect(receipt.orderId).toBe("alp-order-1");
    expect(receipt.clientOrderId).toBe("mvp-cycle-test-0001");
    expect(port.posted).toEqual([
      {
        symbol: "VOO",
        side: "buy",
        type: "market",
        timeInForce: "day",
        notional: "1.50",
        extendedHours: false,
        clientOrderId: "mvp-cycle-test-0001",
      },
    ]);
  });

  it("REFUSES an over-cap order at the execution boundary on FRESH state", async () => {
    const port = portWithPricedVoo();
    // Buying power dropped from $10 to $5 between the worker's risk verdict and
    // this call: the fresh 20% cap is now $1.00, so the $1.50 order must die.
    port.accountResponse = { ...ACCOUNT_10_USD, buyingPower: "5.00", equity: "5.00" };

    await expect(makeAdapter(port, false).submitOrder(compliantOrder())).rejects.toThrow(
      /Execution-boundary risk re-check rejected/,
    );
    expect(port.posted).toHaveLength(0);
  });

  it("REFUSES a non-whitelisted ticker even if a caller bypasses the type system", async () => {
    const port = portWithPricedVoo();
    const forged = compliantOrder({
      ticker: "GME" as BrokerOrder["ticker"],
    });
    await expect(makeAdapter(port, false).submitOrder(forged)).rejects.toThrow(
      /non-whitelisted ticker/,
    );
    expect(port.posted).toHaveLength(0);
  });

  it("reconciles an ambiguous POST timeout read-only, without resubmitting", async () => {
    const port = portWithPricedVoo();
    port.postThrows = new Error("socket hang up");
    port.lookupResponse = { id: "alp-order-recovered" };

    const receipt = await makeAdapter(port, false).submitOrder(compliantOrder());

    expect(receipt.status).toBe("ACCEPTED");
    expect(receipt.orderId).toBe("alp-order-recovered");
    expect(port.posted).toHaveLength(1); // exactly ONE POST, no blind retry
    expect(port.lookups).toEqual(["mvp-cycle-test-0001"]);
  });

  it("fails loudly (never resubmits) when reconciliation finds nothing", async () => {
    const port = portWithPricedVoo();
    port.postThrows = new Error("timeout");
    port.lookupThrows = true;

    await expect(makeAdapter(port, false).submitOrder(compliantOrder())).rejects.toThrow(
      /could not be reconciled/,
    );
    expect(port.posted).toHaveLength(1);
  });

  it("returns an UNCONFIRMED receipt rather than a false failure on an unparseable 2xx", async () => {
    const port = portWithPricedVoo();
    port.orderResponse = { unexpected: "shape" };
    port.lookupThrows = true;

    const receipt = await makeAdapter(port, false).submitOrder(compliantOrder());
    expect(receipt.status).toBe("ACCEPTED");
    expect(receipt.orderId).toContain("unconfirmed-");
    expect(port.posted).toHaveLength(1);
  });
});

describe("AlpacaPaperAdapter.liquidateAll (Kill Switch)", () => {
  it("cancels orders BEFORE closing positions and VERIFIES the result", async () => {
    const port = new FakeAlpacaPort();
    port.cancelResponse = [{ status: 200, id: "ord-1" }];
    port.closeResponse = [{ symbol: "VOO", status: 200 }];
    // Live liquidation verifies with ONE post-close snapshot: nothing remains.
    port.positionResponses = [[]];

    const result = await makeAdapter(port, false).liquidateAll();

    expect(result.status).toBe("COMPLETED");
    expect(result.cancelledOrders).toBe(1);
    expect(result.closedPositions).toBe(1);
    expect(result.remainingSymbols).toEqual([]);
    const cancelAt = port.calls.indexOf("cancelAllOrders");
    const closeAt = port.calls.findIndex((call) => call.startsWith("closeAllPositions"));
    expect(cancelAt).toBeGreaterThanOrEqual(0);
    expect(closeAt).toBeGreaterThan(cancelAt);
  });

  it("reports PARTIAL when positions remain after a bulk 2xx (no false success)", async () => {
    const port = new FakeAlpacaPort();
    port.closeResponse = [{ symbol: "VOO", status: 200 }];
    // The verification snapshot still shows VOO open despite the bulk 2xx.
    port.positionResponses = [[{ symbol: "VOO", qty: "0.01", marketValue: "1.50" }]];

    const result = await makeAdapter(port, false).liquidateAll();
    expect(result.status).toBe("PARTIAL");
    expect(result.remainingSymbols).toEqual(["VOO"]);
  });

  it("reports NO_POSITIONS when there is nothing to liquidate", async () => {
    const result = await makeAdapter(new FakeAlpacaPort(), false).liquidateAll();
    expect(result.status).toBe("NO_POSITIONS");
  });

  it("DRY RUN reads state but never touches a mutating endpoint", async () => {
    const port = new FakeAlpacaPort();
    port.positionResponses = [
      [{ symbol: "QQQ", qty: "0.005", marketValue: "1.00" }],
    ];

    const result = await makeAdapter(port, true).liquidateAll();
    expect(result.status).toBe("DRY_RUN");
    expect(result.remainingSymbols).toEqual(["QQQ"]);
    expect(port.calls).not.toContain("cancelAllOrders");
    expect(port.calls.some((call) => call.startsWith("closeAllPositions"))).toBe(false);
  });
});

describe("AlpacaPaperAdapter.isMarketOpen", () => {
  it("reads the clock and fails closed when it is unreachable or malformed", async () => {
    const down = new FakeAlpacaPort();
    down.clockThrows = true;
    expect(await makeAdapter(down, true).isMarketOpen()).toBe(false);

    const malformed = new FakeAlpacaPort();
    malformed.clockResponse = { isOpen: "yes" };
    expect(await makeAdapter(malformed, true).isMarketOpen()).toBe(false);

    const open = new FakeAlpacaPort();
    expect(await makeAdapter(open, true).isMarketOpen()).toBe(true);
  });
});

describe("paper-only host guard", () => {
  it("exposes the official paper host as the only allowed origin", () => {
    expect(OFFICIAL_ALPACA_PAPER_HOST).toBe("https://paper-api.alpaca.markets");
  });
});
