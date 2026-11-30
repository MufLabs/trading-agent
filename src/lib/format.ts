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
