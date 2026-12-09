import { z } from "zod";

import type { AccountSnapshot, AccountStateProvider } from "../lib/ports";
import { safeErrorMessage } from "../lib/errors";
import type { createAdminSupabaseClient } from "../lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminSupabaseClient>;

/**
 * ===========================================================================
 * PEAK EQUITY -- the missing half of a drawdown measurement
 * ===========================================================================
 *
 * R6 needs two numbers: where equity is now, and where it has been. The broker
 * supplies the first and has no opinion about the second. Rather than invent a
 * new table, this decorator reads the high-water mark from `portfolio_snapshots`
 * -- which the audit sink already writes every cycle -- so the peak maintains
 * itself as a side effect of normal operation.
 *
 * WHY ONLY REAL SNAPSHOTS COUNT
 * ===========================================================================
 * `portfolio_snapshots` also holds seeded demo rows (`source = 'simulated'`)
 * and possible operator corrections (`source = 'manual'`). Neither describes
 * the broker account the guard is protecting, so neither may define its
 * high-water mark. The query is filtered to `source = 'alpaca-paper'`, the same
 * value the audit sink writes on every real cycle. Without the filter, a demo
 * reset or a manually entered balance could make the live account look as if it
 * had already lost money it never had.
 *
 * WHY A DECORATOR AND NOT A FIELD ON THE ADAPTER
 * ===========================================================================
 * The Alpaca adapter's job is to report the broker's truth. Asking it to also
 * query our own database would couple execution to persistence, which is the
 * one direction this architecture is built to avoid. Wrapping it keeps both
 * sides honest: the adapter stays a broker client, the decorator owns the
 * history, and the worker sees a single `AccountSnapshot` either way.
 *
 * FAIL CLOSED ON A READ ERROR
 * ===========================================================================
 * If the peak cannot be read, this throws instead of falling back to the current
 * equity. The fallback would be the most dangerous possible bug: every snapshot
 * would report a zero drawdown, and the guard would approve trades through any
 * loss. A failed read must abort the cycle, which is what the worker already
 * does with an account-state error.
 */

/** `numeric(14,2)` arrives from PostgREST as a decimal string. */
const PeakRowSchema = z.object({ equity_usd: z.coerce.number().finite().nonnegative() });

export class PeakEquityAccountState implements AccountStateProvider {
  private readonly inner: AccountStateProvider;
  private readonly client: AdminClient;

  public constructor(inner: AccountStateProvider, client: AdminClient) {
    this.inner = inner;
    this.client = client;
  }

  public async getSnapshot(): Promise<AccountSnapshot> {
    const snapshot = await this.inner.getSnapshot();
    const peak = await this.readPeak(snapshot.equityUsd);
    return { ...snapshot, peakEquityUsd: peak };
  }

  /**
   * Forward the first-entry quote to the wrapped broker adapter.
   *
   * The decorator adds the high-water mark but must not hide any other
   * capability of the inner provider. Without this forward, R5 could never
   * price a ticker the account does not hold, even though Alpaca has a quote.
   */
  public async getTrustedPrice(ticker: string): Promise<number | undefined> {
    if (this.inner.getTrustedPrice === undefined) return undefined;
    return await this.inner.getTrustedPrice(ticker);
  }

  /**
   * Highest recorded broker equity, or current equity when there is no history.
   *
   * The first observation IS the high-water mark by definition, so a fresh
   * account starts at zero drawdown rather than being unable to trade.
   */
  private async readPeak(currentEquityUsd: number): Promise<number> {
    const { data, error } = await this.client
      .from("portfolio_snapshots")
      .select("equity_usd")
      // Demo and manual rows are not the broker account R6 protects.
      .eq("source", "alpaca-paper")
      .order("equity_usd", { ascending: false })
      .limit(1);

    if (error !== null) {
      throw new Error(
        `Peak equity read failed, drawdown cannot be measured -> fail closed: ${safeErrorMessage(
          error.message,
        )}`,
      );
    }

    const rows = Array.isArray(data) ? data : [];
    if (rows.length === 0) return currentEquityUsd;

    const parsed = PeakRowSchema.safeParse(rows[0]);
    if (!parsed.success) {
      throw new Error(
        "Peak equity row failed validation -> fail closed: drawdown cannot be measured.",
      );
    }

    // Equity can exceed the recorded peak between snapshot writes; take the
    // larger so the guard never reports a negative drawdown.
    return Math.max(parsed.data.equity_usd, currentEquityUsd);
  }
}
