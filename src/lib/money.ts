/**
 * Money is compared in INTEGER CENTS, never in floating-point dollars.
 *
 * Why: `0.1 + 0.2 !== 0.3`. A cap of "20% of $10" is $2.00, but a naive
 * `$10 * 0.20` float comparison can let a $2.0000000000000004 order through,
 * or reject a legitimate $2.00 order. Guardrails must be deterministic.
 */

/** Trusted account values (buying power, equity, position market value). */
export function usdToCents(usd: number): number {
  if (!Number.isFinite(usd) || usd < 0) return 0;
  return Math.round(usd * 100);
}

/**
 * UNTRUSTED order notional coming from the LLM. Always rounds DOWN to the
 * cent, so the model can never "round up" past the hard cap by a fraction.
 */
export function notionalToCents(usd: number): number {
  if (!Number.isFinite(usd) || usd < 0) return 0;
  // Epsilon compensates for e.g. 1.9999999999999998 coming from JSON numbers.
  return Math.floor(usd * 100 + 1e-9);
}

export function centsToUsd(cents: number): number {
  return cents / 100;
}

/** Integer-only cap: floor(buyingPowerCents * pct) => always conservative. */
export function allocationCapCents(buyingPowerUsd: number, pct: number): number {
  return Math.floor(usdToCents(buyingPowerUsd) * pct);
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}
