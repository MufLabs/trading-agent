import type { ReactNode } from "react";
import { formatQuantity, formatUsd } from "../../lib/format";
import type { StoredPosition } from "../../lib/supabase/schema";

export interface PositionsTableProps {
  readonly positions: readonly StoredPosition[];
}

export function PositionsTable({ positions }: PositionsTableProps): ReactNode {
  if (positions.length === 0) {
    return (
      <p className="rounded border border-dashed border-terminal-border px-3 py-6 text-center font-mono text-xs text-terminal-muted">
        No open positions. A fresh paper account starts flat.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left font-mono text-xs">
        <thead>
          <tr className="border-b border-terminal-border text-[10px] uppercase tracking-wider text-terminal-muted">
            <th className="py-2 pr-3 font-medium">Ticker</th>
            <th className="py-2 pr-3 text-right font-medium">Qty (fractional)</th>
            <th className="py-2 text-right font-medium">Market value</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((position, index) => (
            <tr
              key={`${position.ticker}-${index}`}
              className="border-b border-terminal-border/60 last:border-0"
            >
              <td className="py-2 pr-3 font-semibold text-terminal-text">
                {position.ticker}
              </td>
              <td className="py-2 pr-3 text-right text-terminal-muted">
                {formatQuantity(position.quantity)}
              </td>
              <td className="py-2 text-right text-terminal-text">
                {formatUsd(position.marketValueUsd)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
