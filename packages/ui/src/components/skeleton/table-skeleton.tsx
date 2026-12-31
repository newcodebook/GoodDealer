import type { ReactNode } from "react";

import "../table/table.css";
import { Skeleton } from "./skeleton";

export interface TableSkeletonColumn { key: string; label?: ReactNode; numeric?: boolean; width?: number | string }
export interface TableSkeletonProps {
  /** The table's own columns: known headers show at once, so nothing moves when rows arrive. */
  columns: readonly TableSkeletonColumn[];
  rows?: number;
  density?: "compact" | "regular" | "spacious";
  /** What is loading, announced once. */
  label: string;
}

/** Uneven like real content; a fixed cycle keeps renders and screenshots stable. */
const barWidths = ["72%", "54%", "64%", "46%", "80%", "58%", "68%"] as const;

/** A table's silhouette while its first page is read. */
export function TableSkeleton({ columns, rows = 10, density = "regular", label }: TableSkeletonProps) {
  return (
    <div className="gd-table-skeleton" role="status" aria-busy="true" aria-label={label}>
      <table className={`gd-table gd-table--${density}`} aria-hidden="true">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} className={column.numeric ? "gd-cell--num" : undefined} style={column.width == null ? undefined : { width: column.width }}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, row) => (
            <tr key={row} style={{ opacity: 1 - (row / rows) * 0.75 }}>
              {columns.map((column, index) => (
                <td key={column.key} className={column.numeric ? "gd-cell--num" : undefined}>
                  <Skeleton width={barWidths[(row * 3 + index * 2) % barWidths.length] ?? "60%"} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
