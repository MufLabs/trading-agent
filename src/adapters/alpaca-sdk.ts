import "server-only";

import { Alpaca } from "@alpacahq/alpaca-trade-api";
import { requireEnv } from "../lib/env";
import type { Env } from "../lib/env";
import {
  AlpacaPaperAdapter,
  assertOfficialPaperHost,
} from "./alpaca-paper";
import type {
  AlpacaCreateOrderRequest,
  AlpacaTradingPort,
} from "./alpaca-paper";

/**
 * ===========================================================================
 * ALPACA COMPOSITION ROOT (server-only)
 * ===========================================================================
 *
 * The ONLY module that (a) imports the Alpaca SDK and (b) reads Alpaca
 * credentials. `import "server-only"` makes it a BUILD ERROR for any Client
 * Component to import this file, which is a hard guarantee that the broker SDK
 * and its secret-bearing headers can never be bundled into the browser.
 *
 * Everything else in the app depends on the domain adapter / ports in
 * `alpaca-paper.ts`, which is SDK-free and therefore trivially testable.
 */

export interface AlpacaSdkOptions {
  readonly keyId: string;
  readonly secretKey: string;
  readonly timeoutMs: number;
}

/**
 * The installed v5 package does NOT expose the `getLatestPrice()` workflow
 * helper at runtime, despite the source tree mentioning it. The real path is
 * `marketData.stocks.stockLatestTradeSingle`. Isolate that shape here so the
 * rest of the app keeps its narrow port, and let the domain adapter validate
 * the numeric field before risk can use it.
 */
interface LatestPriceCapable {
  marketData: {
    stocks: {
      stockLatestTradeSingle(request: { symbol: string }): Promise<{
        trade?: { p?: unknown } | null;
      }>;
    };
  };
}

/** Thin translation layer: our port vocabulary -> the concrete v5 SDK. */
export class AlpacaSdkTradingPort implements AlpacaTradingPort {
  private readonly client: Alpaca;

  public constructor(options: AlpacaSdkOptions) {
    this.client = new Alpaca({
      keyId: options.keyId,
      secret: options.secretKey,
      // HARDCODED. Do NOT replace with an env var. There is no runtime path
      // (env, DB row, LLM output) that can produce a live-money client.
      paper: true,
      timeoutMs: options.timeoutMs,
      // A retried POST /v2/orders is a duplicate order. Idempotency is handled
      // explicitly with client_order_id + read-only reconciliation in the
      // domain adapter; the SDK must never retry a money-moving request.
      retry: false,
      // Alpaca never redirects. Following an off-host 3xx would forward the
      // APCA-API-KEY-ID / APCA-API-SECRET-KEY headers to a third party.
      redirect: "error",
    });

    // Belt-and-braces: if a future SDK version changes the meaning of the flag,
    // refuse to construct rather than discovering it after an order is filled.
    if (this.client.paper !== true) {
      throw new Error(
        "FATAL: Alpaca SDK client is not in paper mode. Refusing to construct the execution adapter.",
      );
    }
  }

  public async getAccount(): Promise<unknown> {
    return (await this.client.trading.account.getAccount()) as unknown;
  }

  public async getOpenPositions(): Promise<unknown> {
    return (await this.client.trading.positions.getAllOpenPositions()) as unknown;
  }

  public async postOrder(request: AlpacaCreateOrderRequest): Promise<unknown> {
    return (await this.client.trading.orders.postOrder({ createOrderRequest: request })) as unknown;
  }

  public async getOrderByClientOrderId(clientOrderId: string): Promise<unknown> {
    return (await this.client.trading.orders.getOrderByClientOrderId({ clientOrderId })) as unknown;
  }

  public async cancelAllOrders(): Promise<unknown> {
    return (await this.client.trading.orders.deleteAllOrders()) as unknown;
  }

  public async closeAllPositions(cancelOrders: boolean): Promise<unknown> {
    return (await this.client.trading.closeAllPositions({ cancelOrders })) as unknown;
  }

  public async getClock(): Promise<unknown> {
    return (await this.client.trading.clock.legacyClock()) as unknown;
  }

  public async getLatestPrice(symbol: string): Promise<unknown> {
    // Actual market-data path in the installed SDK. Still returns unknown:
    // the domain adapter validates the number before risk can use it.
    const client = this.client as unknown as LatestPriceCapable;
    const response = await client.marketData.stocks.stockLatestTradeSingle({ symbol });
    return response.trade?.p;
  }
}

/**
 * Lazy by construction: called INSIDE a Route Handler / cron invocation, never
 * at module import time, so `next build` does not require live credentials.
 */
export function createAlpacaPaperAdapter(env: Env): AlpacaPaperAdapter {
  const keyId = requireEnv(env.ALPACA_API_KEY_ID, "ALPACA_API_KEY_ID");
  const secretKey = requireEnv(env.ALPACA_SECRET_KEY, "ALPACA_SECRET_KEY");
  assertOfficialPaperHost(env.ALPACA_PAPER_BASE_URL);

  return new AlpacaPaperAdapter({
    port: new AlpacaSdkTradingPort({
      keyId,
      secretKey,
      timeoutMs: env.ALPACA_TIMEOUT_MS,
    }),
    dryRun: env.AGENT_DRY_RUN === "true",
    timeoutMs: env.ALPACA_TIMEOUT_MS,
  });
}
