/**
 * Pure, dependency-free parameters for the zero-credential demo.
 *
 * Kept separate from `demo-data.ts` so a Client Component can validate the
 * input without pulling the whole demo fixture (and Zod) into the browser
 * bundle. These bounds are presentation-only: they never reach the risk
 * kernel, the broker or the database.
 */

/** Matches the static fixture, so the default demo is unchanged. */
export const DEFAULT_DEMO_CAPITAL_USD = 10.12;

/**
 * The smallest capital whose sample orders still clear the $1 dust floor.
 * Below this the scaled demo would show an "approved" $0.99 buy, which would
 * contradict R3 on the same screen.
 */
export const MIN_DEMO_CAPITAL_USD = 10.12;

/** Generous ceiling: keeps formatting and audit text readable. */
export const MAX_DEMO_CAPITAL_USD = 1_000_000;

/**
 * Accepts the `?capital=` query value and returns a safe, cent-rounded equity.
 * Invalid or out-of-range input falls back to the canonical demo instead of
 * throwing: a bad URL must never blank the dashboard.
 */
export function parseDemoCapital(
  raw: string | string[] | undefined,
): number {
  if (typeof raw !== "string" || raw.trim() === "") {
    return DEFAULT_DEMO_CAPITAL_USD;
  }
  const value = Number(raw);
  if (
    !Number.isFinite(value) ||
    value < MIN_DEMO_CAPITAL_USD ||
    value > MAX_DEMO_CAPITAL_USD
  ) {
    return DEFAULT_DEMO_CAPITAL_USD;
  }
  return Math.round(value * 100) / 100;
}
