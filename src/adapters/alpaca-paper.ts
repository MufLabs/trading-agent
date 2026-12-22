import { z } from "zod";
import { withTimeout } from "../lib/async";
import { isWhitelistedTicker } from "../lib/config";
import { safeErrorMessage } from "../lib/errors";
import { centsToUsd, notionalToCents } from "../lib/money";
import type {
  AccountSnapshot,
  AccountStateProvider,
  BrokerGateway,
  BrokerOrder,
  LiquidationGateway,
  LiquidationResult,
  LiquidationStatus,
  MarketClock,
  OrderReceipt,
  PositionSnapshot,
} from "../lib/ports";
import { evaluateRisk } from "../lib/risk-middleware";

/**
 * ===========================================================================
 * STEP 2, DELIVERABLE #2 -- REAL ALPACA PAPER TRADING ADAPTER
 * ===========================================================================
 *
 * Implements FOUR ports from lib/ports.ts:
 *   - BrokerGateway        : submit fractional, notional market orders
 *   - AccountStateProvider : trusted account snapshot (never from the LLM)
 *   - LiquidationGateway   : cancel-all + close-all for the Kill Switch
 *   - MarketClock          : regular-hours guard for the cron route
 *
 * HARD SAFETY PROPERTIES (all enforced in code, none configurable at runtime):
 *  1. `paper: true` is HARDCODED in the SDK constructor. There is no env flag,
 *     DB row or LLM output that can turn this into a live-money client.
 *  2. `ALPACA_PAPER_BASE_URL` is additionally asserted to be the official
 *     paper origin at construction. A typo pointing at `api.alpaca.markets`
 *     crashes the boot instead of silently upgrading to real money.
 *  3. `retry: false`. The SDK's automatic retry/backoff must never re-POST a
 *     money-moving order. Idempotency is ours to own via `clientOrderId`.
 *  4. Every SDK response is parsed with Zod before any field is used. The
 *     broker is an EXTERNAL, UNTRUSTED boundary just like the LLM.
 *  5. Ambiguous submission (timeout / lost response) is RECONCILED read-only
 *     by client_order_id. We never blindly resubmit -- that is how a $2 paper
 *     order becomes a $4 paper order.
 *  6. Defense in depth: immediately before the POST, the adapter re-runs the
 *     SAME pure `evaluateRisk()` against a FRESH trusted snapshot. Even a
 *     caller that bypassed the worker's risk middleware cannot exceed the 20%
 *     buying-power cap or trade a non-whitelisted ticker.
 *  7. `AGENT_DRY_RUN=true` (default) logs the exact wire payload and returns a
 *     SIMULATED receipt; no mutating endpoint is touched.
 *
 * STRICT DECOUPLING: the SDK is hidden behind `AlpacaTradingPort` and lives in
 * a separate module (`alpaca-sdk.ts`). This file has NO SDK import at all, so a
 * fake port can be injected in tests with zero network access and zero CJS
 * interop. Credentials are read only by the composition root.
 */

/** The official PAPER trading origin. Anything else is a fatal boot error. */
export const OFFICIAL_ALPACA_PAPER_HOST = "https://paper-api.alpaca.markets";

/** Literal-typed wire payload: no `as any`, no stringly-typed order fields. */
export interface AlpacaCreateOrderRequest {
  readonly symbol: string;
  readonly side: "buy" | "sell";
  readonly type: "market";
  readonly timeInForce: "day";
  /** Dollar amount, NOT share quantity. This is what enables FRACTIONAL ETFs. */
  readonly notional: string;
  readonly extendedHours: boolean;
  /** <= 128 chars, unique per cycle => the idempotency key. */
  readonly clientOrderId: string;
}

/**
 * Narrow, SDK-agnostic view of the Alpaca trading API.
 *
 * Every result is `unknown` on purpose: the adapter MUST Zod-validate it. This
 * prevents SDK type declarations from ever becoming an implicit trust boundary.
 */
export interface AlpacaTradingPort {
  getAccount(): Promise<unknown>;
  getOpenPositions(): Promise<unknown>;
  postOrder(request: AlpacaCreateOrderRequest): Promise<unknown>;
  getOrderByClientOrderId(clientOrderId: string): Promise<unknown>;
  cancelAllOrders(): Promise<unknown>;
  closeAllPositions(cancelOrders: boolean): Promise<unknown>;
  getClock(): Promise<unknown>;
  /** Latest trade price from the broker's market-data feed, as raw unknown. */
  getLatestPrice(symbol: string): Promise<unknown>;
}

/**
 * The concrete SDK implementation lives in `alpaca-sdk.ts`, NOT here. Keeping
 * this module SDK-free means:
 *  - the domain adapter can be unit-tested with a fake port and zero CJS/SSR
 *    interop noise;
 *  - no Client Component can ever accidentally pull the broker SDK (and its
 *    credential handling) into a browser bundle;
 *  - swapping SDK versions changes exactly one file.
 */

// ---------------------------------------------------------------------------
// Zod schemas for the EXTERNAL broker boundary.
// Alpaca returns money as decimal STRINGS ("10.00"). Parsing with Number() on
// an unchecked string is how "NaN" / "Infinity" / "" leak into a risk check, so
// the string format is validated BEFORE the numeric conversion, then finiteness
// is asserted again. `.passthrough()` tolerates additive SDK/API fields without
// ever letting an unknown field become trusted data.
// ---------------------------------------------------------------------------

const DecimalStringSchema = z
  .string()
  .trim()
  .regex(/^-?\d+(?:\.\d+)?$/, "expected a decimal numeric string")
  .transform((value) => Number.parseFloat(value))
  .pipe(z.number().finite());

const NonNegativeDecimalSchema = DecimalStringSchema.refine(
  (value) => value >= 0,
  "must be non-negative",
);

const AlpacaAccountSchema = z
  .object({
    buyingPower: NonNegativeDecimalSchema,
    equity: NonNegativeDecimalSchema,
    // Fail closed on any non-USD account rather than silently mis-sizing risk.
    currency: z.literal("USD"),
    accountBlocked: z.boolean().optional(),
    tradingBlocked: z.boolean().optional(),
  })
  .passthrough();

const AlpacaPositionSchema = z
  .object({
    symbol: z.string().trim().min(1).max(12),
    qty: DecimalStringSchema,
    marketValue: DecimalStringSchema,
    // Alpaca reports the last traded price per position. Optional so an older
    // payload does not fail the whole snapshot, but R5 will refuse to trade a
    // ticker whose price cannot be established from any trusted source.
    currentPrice: DecimalStringSchema.optional(),
  })
  .passthrough();

const AlpacaPositionsSchema = z.array(AlpacaPositionSchema).max(500);

const AlpacaOrderSchema = z
  .object({
    id: z.string().min(1),
    clientOrderId: z.string().min(1).optional(),
    status: z.string().optional(),
  })
  .passthrough();

const AlpacaClockSchema = z.object({ isOpen: z.boolean() }).passthrough();

const CancelResponsesSchema = z
  .array(z.object({ status: z.number().int().optional() }).passthrough())
  .max(500);

const CloseResponsesSchema = z
  .array(
    z
      .object({ symbol: z.string(), status: z.number().int() })
      .passthrough(),
  )
  .max(500);

/** Validation errors carry field paths + messages only, never raw account data. */
function parseOrThrow<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
  label: string,
): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ")
      .slice(0, 400);
    throw new Error(`${label} response failed Zod validation: ${issues}`);
  }
  return parsed.data as z.infer<S>;
}

/** Alpaca client_order_id: <= 128 chars, stable per cycle, no injection chars. */
function buildClientOrderId(cycleId: string): string {
  const safe = cycleId.replace(/[^A-Za-z0-9_-]/g, "-");
  return `mvp-${safe}`.slice(0, 128);
}

/**
 * Last-line shape check. `BrokerOrder.ticker` is already a compile-time
 * `WhitelistedTicker`; this catches runtime callers that used `as` to bypass
 * the type system, and asserts cent-granular, positive notionals.
 */
function assertBrokerOrderShape(order: BrokerOrder): void {
  if (!isWhitelistedTicker(order.ticker)) {
    throw new Error(`Execution adapter refused non-whitelisted ticker "${order.ticker}".`);
  }
  if (order.side !== "BUY" && order.side !== "SELL") {
    throw new Error(`Execution adapter refused invalid side "${String(order.side)}".`);
  }
  if (!Number.isFinite(order.notionalUsd) || order.notionalUsd <= 0) {
    throw new Error("Execution adapter refused a non-positive / non-finite notional.");
  }
  if (centsToUsd(notionalToCents(order.notionalUsd)) !== order.notionalUsd) {
    throw new Error("Execution adapter refused a notional that is not cent-granular.");
  }
  if (order.cycleId.trim().length === 0) {
    throw new Error("Execution adapter refused an order without a cycle id (no idempotency key).");
  }
}

export interface AlpacaPaperAdapterOptions {
  readonly port: AlpacaTradingPort;
  readonly dryRun: boolean;
  readonly timeoutMs: number;
  /** Injectable clock for deterministic tests. */
  readonly now?: () => Date;
}

export class AlpacaPaperAdapter
  implements BrokerGateway, AccountStateProvider, LiquidationGateway, MarketClock
{
  private readonly port: AlpacaTradingPort;
  private readonly dryRun: boolean;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  public constructor(options: AlpacaPaperAdapterOptions) {
    this.port = options.port;
    this.dryRun = options.dryRun;
    this.timeoutMs = options.timeoutMs;
    this.now = options.now ?? (() => new Date());
  }

  /** SDK has its own per-request timeout; this wrapper also bounds our own wait. */
  private async timed(label: string, task: Promise<unknown>): Promise<unknown> {
    return withTimeout(label, this.timeoutMs + 2_000, task);
  }

  // -- AccountStateProvider -------------------------------------------------
  /**
   * TRUSTED state. Account + positions are fetched together so the risk layer
   * sees one coherent point in time. Any validation failure throws, and the
   * worker's readSnapshot() converts that into a CANCELLED cycle (fail closed).
   */
  public async getSnapshot(): Promise<AccountSnapshot> {
    const [accountRaw, positionsRaw] = await Promise.all([
      this.timed("alpaca.getAccount", this.port.getAccount()),
      this.timed("alpaca.getAllOpenPositions", this.port.getOpenPositions()),
    ]);

    const account = parseOrThrow(AlpacaAccountSchema, accountRaw, "Alpaca account");
    if (account.accountBlocked === true || account.tradingBlocked === true) {
      throw new Error("Alpaca account is blocked for trading; failing closed.");
    }

    const rawPositions = parseOrThrow(AlpacaPositionsSchema, positionsRaw, "Alpaca positions");
    const positions: PositionSnapshot[] = rawPositions.map((position) => ({
      ticker: position.symbol.toUpperCase(),
      quantity: position.qty,
      marketValueUsd: position.marketValue,
      ...(position.currentPrice !== undefined && position.currentPrice > 0
        ? { priceUsd: position.currentPrice }
        : {}),
    }));

    // R5 needs a trusted price for the ticker it is about to buy, and a first
    // entry has no position to read one from. Build the quote map from every
    // position Alpaca reported; a ticker absent from it stays unpriceable and
    // R5 rejects the order instead of guessing.
    const priceUsdByTicker: Record<string, number> = {};
    for (const position of positions) {
      if (position.priceUsd !== undefined) priceUsdByTicker[position.ticker] = position.priceUsd;
    }

    return {
      asOf: this.now().toISOString(),
      currency: "USD",
      buyingPowerUsd: account.buyingPower,
      equityUsd: account.equity,
      positions,
      priceUsdByTicker,
    };
  }

  /**
   * R5 price for a FIRST entry, when there is no position to read one from.
   *
   * The quote comes from the same broker as the account state, so it is trusted
   * in exactly the same sense as a position price. A missing, malformed or
   * timed-out quote returns `undefined`: R5 then rejects with "no trusted
   * price" rather than pricing the trade from a number we invented.
   */
  public async getTrustedPrice(ticker: string): Promise<number | undefined> {
    const symbol = ticker.toUpperCase();
    if (!isWhitelistedTicker(symbol)) return undefined;
    try {
      const raw = await this.timed(
        "alpaca.getLatestPrice",
        this.port.getLatestPrice(symbol),
      );
      const parsed = z.number().finite().positive().safeParse(raw);
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  // -- BrokerGateway --------------------------------------------------------
  public async submitOrder(order: BrokerOrder): Promise<OrderReceipt> {
    assertBrokerOrderShape(order);

    /**
     * DEFENSE IN DEPTH (not the primary risk gate). The worker already ran
     * evaluateRisk(), but between that verdict and this network call buying
     * power can change (a fill, a withdrawal, a market move). Re-running the
     * SAME pure guard on a FRESH trusted snapshot closes that final window --
     * and protects any future caller that reaches this adapter directly.
     */
    await this.assertFreshRiskBudget(order);

    const clientOrderId = buildClientOrderId(order.cycleId);
    const payload: AlpacaCreateOrderRequest = {
      symbol: order.ticker,
      side: order.side === "BUY" ? "buy" : "sell",
      type: "market",
      timeInForce: "day",
      // `notional` (dollars) instead of `qty` => fractional shares for $10.
      notional: order.notionalUsd.toFixed(2),
      extendedHours: false,
      clientOrderId,
    };

    if (this.dryRun) {
      console.log("\n[Alpaca PAPER | DRY RUN] POST /v2/orders (NOT SENT)");
      console.log(JSON.stringify(payload, null, 2));
      console.log(
        `[Alpaca PAPER | DRY RUN] cap=${order.capUsdAtDecision.toFixed(2)} USD | ` +
          `rationale: ${order.rationale}`,
      );
      return {
        orderId: `dryrun-${clientOrderId}`,
        status: "SIMULATED",
        submittedAt: this.now().toISOString(),
        clientOrderId,
        dryRun: true,
      };
    }

    let submitted: unknown;
    try {
      submitted = await this.timed("alpaca.postOrder", this.port.postOrder(payload));
    } catch (error: unknown) {
      /**
       * AMBIGUOUS FAILURE. The POST may have reached Alpaca even though the
       * response was lost (timeout / socket reset). NEVER resubmit. A read-only
       * lookup by client_order_id tells us whether the order exists; Alpaca
       * also deduplicates on that key, so even a later retry is bounded.
       */
      const reconciled = await this.reconcile(clientOrderId);
      if (reconciled !== undefined) return reconciled;
      throw new Error(
        `Alpaca order submission failed and could not be reconciled: ${safeErrorMessage(error)}`,
      );
    }

    const parsed = AlpacaOrderSchema.safeParse(submitted);
    if (!parsed.success) {
      // The POST resolved: reporting "failure" for a possibly-live order would
      // be a lie. Reconcile, and if that also fails return an explicitly
      // unconfirmed receipt so the audit trail shows the ambiguity.
      const reconciled = await this.reconcile(clientOrderId);
      if (reconciled !== undefined) return reconciled;
      console.warn(
        "[alpaca] order POST returned an unparseable body and reconciliation found no match; " +
          "recording an UNCONFIRMED receipt (no resubmission).",
      );
      return {
        orderId: `unconfirmed-${clientOrderId}`,
        status: "ACCEPTED",
        submittedAt: this.now().toISOString(),
        clientOrderId,
        dryRun: false,
      };
    }

    return {
      orderId: parsed.data.id,
      status: "ACCEPTED",
      submittedAt: this.now().toISOString(),
      clientOrderId,
      dryRun: false,
    };
  }

  /** Read-only idempotency check. A 404 / malformed body => "not found". */
  private async reconcile(clientOrderId: string): Promise<OrderReceipt | undefined> {
    try {
      const raw = await this.timed(
        "alpaca.getOrderByClientOrderId",
        this.port.getOrderByClientOrderId(clientOrderId),
      );
      const parsed = AlpacaOrderSchema.safeParse(raw);
      if (!parsed.success) return undefined;
      return {
        orderId: parsed.data.id,
        status: "ACCEPTED",
        submittedAt: this.now().toISOString(),
        clientOrderId,
        dryRun: false,
      };
    } catch {
      return undefined;
    }
  }

  private async assertFreshRiskBudget(order: BrokerOrder): Promise<void> {
    const fresh = await this.getSnapshot();
    // Same first-entry rule as the worker: a fresh quote closes the final
    // window for a ticker with no position. No quote => R5 rejects here too.
    let riskSnapshot = fresh;
    if (fresh.priceUsdByTicker?.[order.ticker] === undefined) {
      const price = await this.getTrustedPrice(order.ticker);
      if (price !== undefined) {
        riskSnapshot = {
          ...fresh,
          priceUsdByTicker: { ...fresh.priceUsdByTicker, [order.ticker]: price },
        };
      }
    }
    const verdict = evaluateRisk({
      decision: {
        action: order.side,
        ticker: order.ticker,
        amountUsd: order.notionalUsd,
        rationale: order.rationale,
      },
      account: riskSnapshot,
      // The halt flag belongs to the control plane and is checked by the
      // worker at Gate 0, Gate 4 and Gate 5. This adapter must not reach into
      // Supabase: doing so would couple execution back to the control plane.
      halted: false,
      cycleId: order.cycleId,
      decidedAt: order.decidedAt,
      // Re-verify the cost gate against the fresh snapshot rather than skip
      // it. If the price has moved far enough that the modelled round-trip
      // cost no longer clears the approved edge, this throws before the POST.
      expectedEdgePct: order.expectedEdgePct,
    });

    if (verdict.status !== "APPROVED") {
      const reason =
        verdict.status === "REJECTED" ? verdict.reasons.join("; ") : verdict.reason;
      throw new Error(`Execution-boundary risk re-check rejected the order: ${reason}`);
    }
  }

  // -- LiquidationGateway (Kill Switch) -------------------------------------
  /**
   * ORDER MATTERS:
   *   1. cancel all open orders FIRST, otherwise a pending BUY can re-open
   *      exposure seconds after we close positions;
   *   2. close all positions (best effort -- a partial close must NOT clear
   *      the persisted halt flag);
   *   3. RE-READ positions to VERIFY. A bulk 2xx is not proof of liquidation.
   *
   * The route handler persists `halted = true` BEFORE calling this method, so
   * even a total failure here leaves the agent stopped.
   */
  public async liquidateAll(): Promise<LiquidationResult> {
    const completedAt = this.now().toISOString();
    const failures: string[] = [];

    if (this.dryRun) {
      // Dry run still performs READS so the dashboard shows what WOULD be
      // liquidated, but never touches a mutating endpoint.
      const snapshot = await this.getSnapshot();
      console.log(
        `[Alpaca PAPER | DRY RUN] Kill Switch: would cancel all open orders and close ` +
          `${snapshot.positions.length} position(s). No mutation performed.`,
      );
      return {
        status: "DRY_RUN",
        dryRun: true,
        cancelledOrders: 0,
        closedPositions: 0,
        remainingSymbols: snapshot.positions.map((position) => position.ticker),
        failures: [],
        completedAt,
      };
    }

    let cancelledOrders = 0;
    try {
      const raw = await this.timed("alpaca.deleteAllOrders", this.port.cancelAllOrders());
      const parsed = CancelResponsesSchema.safeParse(raw ?? []);
      if (parsed.success) {
        cancelledOrders = parsed.data.length;
      } else {
        failures.push("Cancel-all response failed validation; continuing to close positions.");
      }
    } catch (error: unknown) {
      failures.push(`Cancel-all failed: ${safeErrorMessage(error)}`);
    }

    let closedPositions = 0;
    try {
      const raw = await this.timed("alpaca.closeAllPositions", this.port.closeAllPositions(true));
      const parsed = CloseResponsesSchema.safeParse(raw ?? []);
      if (parsed.success) {
        for (const row of parsed.data) {
          if (row.status >= 200 && row.status < 300) {
            closedPositions += 1;
          } else {
            failures.push(`Close ${row.symbol} returned HTTP ${row.status}.`);
          }
        }
      } else {
        failures.push("Close-all response failed validation; verification below is authoritative.");
      }
    } catch (error: unknown) {
      failures.push(`Close-all failed: ${safeErrorMessage(error)}`);
    }

    let remainingSymbols: string[] = [];
    let verificationFailed = false;
    try {
      const after = await this.getSnapshot();
      remainingSymbols = after.positions
        .filter((position) => Math.abs(position.quantity) > 1e-9)
        .map((position) => position.ticker);
    } catch (error: unknown) {
      verificationFailed = true;
      failures.push(
        `Post-liquidation verification unavailable: ${safeErrorMessage(error)}. State unknown.`,
      );
    }

    let status: LiquidationStatus;
    if (verificationFailed && closedPositions === 0) {
      status = "FAILED";
    } else if (verificationFailed || remainingSymbols.length > 0 || failures.length > 0) {
      status = "PARTIAL";
    } else if (closedPositions === 0 && cancelledOrders === 0) {
      status = "NO_POSITIONS";
    } else {
      status = "COMPLETED";
    }

    return {
      status,
      dryRun: false,
      cancelledOrders,
      closedPositions,
      remainingSymbols,
      failures,
      completedAt,
    };
  }

  // -- MarketClock ----------------------------------------------------------
  /** Unreachable / malformed clock => false (fail closed, no cycle ran). */
  public async isMarketOpen(): Promise<boolean> {
    try {
      const raw = await this.timed("alpaca.legacyClock", this.port.getClock());
      const parsed = AlpacaClockSchema.safeParse(raw);
      return parsed.success ? parsed.data.isOpen : false;
    } catch (error: unknown) {
      console.warn(
        "[alpaca] market clock unavailable; failing closed:",
        safeErrorMessage(error),
      );
      return false;
    }
  }
}

// ---------------------------------------------------------------------------
// Paper-only host guard (used by the composition root in alpaca-sdk.ts).
// ---------------------------------------------------------------------------

export function assertOfficialPaperHost(rawUrl: string): void {
  let origin: string;
  let expected: string;
  try {
    origin = new URL(rawUrl).origin.toLowerCase();
    expected = new URL(OFFICIAL_ALPACA_PAPER_HOST).origin.toLowerCase();
  } catch {
    throw new Error("FATAL: ALPACA_PAPER_BASE_URL is not a valid URL.");
  }
  if (origin !== expected) {
    throw new Error(
      `FATAL: ALPACA_PAPER_BASE_URL must be ${expected} (PAPER ONLY), received ${origin}. ` +
        "Refusing to construct the execution adapter.",
    );
  }
}

// The composition root (`createAlpacaPaperAdapter`) is intentionally in
// `alpaca-sdk.ts`: it is the only module that reads Alpaca credentials AND the
// only module that imports the SDK. Route handlers import it from there.
