import { describe, expect, it } from "vitest";

import type { AccountStateProvider } from "../lib/ports";
import type { createAdminSupabaseClient } from "../lib/supabase/admin";
import { PeakEquityAccountState } from "./peak-equity";

type AdminClient = ReturnType<typeof createAdminSupabaseClient>;

interface PeakRow {
  readonly equity_usd: string | number;
  readonly source: string;
}

/**
 * A deliberately small PostgREST double. It applies the `source` filter it is
 * given, so removing `.eq("source", "alpaca-paper")` from the adapter makes the
 * first test fail instead of silently passing.
 */
function fakeAdmin(
  rows: readonly PeakRow[],
  error: { message: string } | null = null,
): { client: AdminClient; filters: Array<[string, unknown]> } {
  const filters: Array<[string, unknown]> = [];

  const result = (): Promise<{ data: PeakRow[]; error: { message: string } | null }> => {
    const source = filters.find(([key]) => key === "source")?.[1];
    const matched = source === undefined ? rows : rows.filter((row) => row.source === source);
    const ordered = [...matched]
      .sort((a, b) => Number(b.equity_usd) - Number(a.equity_usd))
      .slice(0, 1);
    return Promise.resolve({ data: ordered, error });
  };

  // The Supabase builder is thenable; matching that is all this decorator uses.
  const query: any = {
    select() {
      return query;
    },
    eq(key: string, value: unknown) {
      filters.push([key, value]);
      return query;
    },
    order() {
      return query;
    },
    limit() {
      return query;
    },
    then(onFulfilled: any, onRejected: any) {
      return result().then(onFulfilled, onRejected);
    },
  };
  const client: any = {
    from(table: string) {
      filters.push(["from", table]);
      return query;
    },
  };

  return { client: client as AdminClient, filters };
}

function provider(equityUsd: number): AccountStateProvider {
  return {
    getSnapshot: async () => ({
      asOf: "2026-12-09T18:00:00.000Z",
      currency: "USD",
      buyingPowerUsd: 10,
      equityUsd,
      positions: [],
    }),
  };
}

describe("PeakEquityAccountState", () => {
  it("uses only real broker snapshots for the high-water mark", async () => {
    const { client, filters } = fakeAdmin([
      { equity_usd: "9999.00", source: "simulated" },
      { equity_usd: "10.05", source: "alpaca-paper" },
    ]);

    const snapshot = await new PeakEquityAccountState(provider(10), client).getSnapshot();

    expect(snapshot.peakEquityUsd).toBe(10.05);
    expect(filters).toContainEqual(["source", "alpaca-paper"]);
  });

  it("treats the first observation as the peak when there is no broker history", async () => {
    const { client } = fakeAdmin([]);

    const snapshot = await new PeakEquityAccountState(provider(12.34), client).getSnapshot();

    expect(snapshot.peakEquityUsd).toBe(12.34);
  });

  it("fails closed when the peak read fails", async () => {
    const { client } = fakeAdmin([], { message: "database down" });

    await expect(
      new PeakEquityAccountState(provider(10), client).getSnapshot(),
    ).rejects.toThrow(/Peak equity read failed/);
  });

  it("fails closed when the peak row is malformed", async () => {
    const { client } = fakeAdmin([{ equity_usd: "not-a-number", source: "alpaca-paper" }]);

    await expect(
      new PeakEquityAccountState(provider(10), client).getSnapshot(),
    ).rejects.toThrow(/Peak equity row failed validation/);
  });

  it("forwards a trusted first-entry quote from the wrapped provider", async () => {
    const { client } = fakeAdmin([]);
    const seen: string[] = [];
    const withQuote: AccountStateProvider = {
      ...provider(10),
      getTrustedPrice: async (ticker) => {
        seen.push(ticker);
        return 666.11;
      },
    };

    const adapter = new PeakEquityAccountState(withQuote, client);

    await expect(adapter.getTrustedPrice("VOO")).resolves.toBe(666.11);
    expect(seen).toEqual(["VOO"]);
  });

  it("returns undefined when the inner provider has no quote method", async () => {
    const { client } = fakeAdmin([]);
    const adapter = new PeakEquityAccountState(provider(10), client);

    await expect(adapter.getTrustedPrice("VOO")).resolves.toBeUndefined();
  });
});
