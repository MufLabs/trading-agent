/** Presentation helpers shared by dashboard components. Pure, no framework deps. */

/** Alpaca paper accounts are USD; the MVP starts from $10 USD. */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `$${value.toFixed(2)}`;
}

export function formatQuantity(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  // Fractional ETF shares need precision; avoid scientific notation.
  return value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().slice(11, 19);
}

/** Spanish month abbreviations. Shared so the feed and the chart cannot drift. */
export const SHORT_MONTHS = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sep", "oct", "nov", "dic",
] as const;

/**
 * `2026-12-01T21:48:33Z` -> `01 dic 21:48`.
 *
 * Why not just the time: the console mixes cycles from several days, so a bare
 * `HH:MM:SS` makes a correctly sorted feed look shuffled (02:48, then 18:55,
 * then 02:55...). Sliced from the ISO string rather than localised through
 * `Date`, so server and client render identical text and hydration cannot
 * mismatch.
 */
export function formatStamp(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const isoUtc = date.toISOString();
  const month = Number(isoUtc.slice(5, 7));
  const day = isoUtc.slice(8, 10);
  const time = isoUtc.slice(11, 16);
  return `${day} ${SHORT_MONTHS[month - 1] ?? "?"} ${time}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 19)} UTC`;
}

export type BadgeTone = "neutral" | "success" | "danger" | "warning" | "info";

/** Maps a trade row status to a colour tone for the console feed / badges. */
export function statusTone(status: string): BadgeTone {
  switch (status) {
    case "SUBMITTED":
    case "FILLED":
    case "APPROVED":
    case "LIQUIDATED":
      return "success";
    case "REJECTED":
    case "FAILED":
    case "CANCELLED":
      return "danger";
    case "NO_OP":
    case "STARTED":
      return "neutral";
    default:
      return "info";
  }
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
