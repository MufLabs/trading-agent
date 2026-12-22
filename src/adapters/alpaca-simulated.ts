import { randomUUID } from "node:crypto";
import type { BrokerGateway, BrokerOrder, OrderReceipt } from "../lib/ports";

/**
 * STEP 1 EXECUTION STUB -- deliberately performs NO network I/O.
 *
 * It console.logs the exact payload that Step 3's real Alpaca paper adapter
 * will POST to /v2/orders. `notional` (dollar amount) rather than `qty` is
 * what enables FRACTIONAL shares for a $10 account: a $1.50 BUY of VOO buys a
 * fraction of one share.
 *
 * Step 3 will replace the body with the Alpaca SDK configured with
 * `paper: true`, plus idempotency via client_order_id. Credentials must remain
 * server-side (API routes / cron worker); they must never reach the browser.
 */
export class SimulatedAlpacaPaperBroker implements BrokerGateway {
  public async submitOrder(order: BrokerOrder): Promise<OrderReceipt> {
    const payload = {
      symbol: order.ticker,
      side: order.side.toLowerCase(),
      type: "market",
      time_in_force: "day",
      notional: order.notionalUsd.toFixed(2), // fractional shares
      extended_hours: false,
      client_order_id: `mvp-${order.cycleId}`,
    };

    console.log("\n[Alpaca PAPER | SIMULATED] POST /v2/orders");
    console.log(JSON.stringify(payload, null, 2));
    console.log(`[Alpaca PAPER | SIMULATED] rationale: ${order.rationale}`);
    console.log(
      `[Alpaca PAPER | SIMULATED] cycle cap was ${order.capUsdAtDecision.toFixed(2)} USD; ` +
        "no live order was placed.",
    );

    return {
      orderId: `sim-${randomUUID()}`,
      status: "SIMULATED",
      submittedAt: new Date().toISOString(),
    };
  }
}
