import { useEffect, useRef, useState, type CSSProperties, type Key, type KeyboardEvent, type ReactNode } from "react";
import { Checkbox } from "../checkbox/checkbox";
import "./table.css";

export type TableColumnPriority = "essential" | "secondary" | "supplementary";
export interface TableColumn<Row = Record<string, unknown>> {
  key: string;
  label?: ReactNode;
  numeric?: boolean;
  align?: "left" | "right" | "center";
  width?: number | string;
  muted?: boolean;
  sortable?: boolean;
  priority?: TableColumnPriority;
  /**
   * Names the row (a domain, an account). It is exposed as the row header and stays in view while a
   * table wider than its region scrolls sideways. Only the first column can be pinned.
   */
  pinned?: boolean;
  render?: (row: Row, index: number) => ReactNode;
}
export interface TableVirtualWindow { startIndex: number; endIndex: number; beforeHeight?: number; afterHeight?: number }
export interface TableProps<Row = Record<string, unknown>> {
  columns: readonly TableColumn<Row>[];
  rows: readonly Row[];
  rowKey?: keyof Row | ((row: Row, index: number) => Key);
  density?: "compact" | "regular" | "spacious";
  selectable?: boolean;
  selected?: readonly Key[];
  activeRowKey?: Key | null;
  onSelectionChange?: (keys: Key[]) => void;
  sortKey?: string;
  sortDir?: "asc" | "desc";
  onSort?: (key: string, dir: "asc" | "desc") => void;
  onRowClick?: (row: Row) => void;
  onRowDoubleClick?: (row: Row) => void;
  hover?: boolean;
  maxHeight?: number | string;
  footer?: ReactNode;
  /** For a table that fills a region or a flush `Panel`, whose own edge frames it. */
  borderless?: boolean;
  emptyText?: ReactNode;
  responsive?: boolean;
  forceWidth?: number | null;
  bpSecondary?: number;
  bpSupplementary?: number;
  virtualWindow?: TableVirtualWindow;
  style?: CSSProperties;
  hiddenColumnsLabel?: (count: number) => ReactNode;
  selectAllLabel?: string;
  selectRowLabel?: string | ((row: Row) => string);
  label?: string;
}

export function getVisibleColumns<Row>(columns: readonly TableColumn<Row>[], width: number | null, bpSecondary = 640, bpSupplementary = 900) {
  if (width == null) return columns;
  return columns.filter((column) => column.priority !== "secondary" ? column.priority !== "supplementary" || width >= bpSupplementary : width >= bpSecondary);
}

function SortGlyph({ dir }: { dir: "asc" | "desc" }) {
  return (
    <svg aria-hidden="true" width="8" height="10" viewBox="0 0 8 10" fill="none">
      <path d={dir === "desc" ? "M1 4L4 8L7 4" : "M1 6L4 2L7 6"} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Rows are their own tab stops; arrows, Home and End move between them without leaving the table. */
function focusSiblingRow(event: KeyboardEvent<HTMLTableRowElement>): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const rows = [...(event.currentTarget.parentElement?.querySelectorAll<HTMLTableRowElement>(":scope > tr[tabindex]") ?? [])];
  const current = rows.indexOf(event.currentTarget);
  const target = event.key === "ArrowDown" ? current + 1
    : event.key === "ArrowUp" ? current - 1
      : event.key === "Home" ? 0
        : event.key === "End" ? rows.length - 1 : null;
  if (target === null) return false;
  const row = rows[Math.min(Math.max(target, 0), rows.length - 1)];
  row?.focus();
  return true;
}

export function Table<Row>({
  columns, rows, rowKey = "id" as keyof Row, density = "regular", selectable = false, selected = [], activeRowKey = null,
  onSelectionChange, sortKey, sortDir = "asc", onSort, onRowClick, onRowDoubleClick, hover = true, maxHeight, footer, borderless = false,
  emptyText = "No matching items", responsive = true, forceWidth = null, bpSecondary = 640, bpSupplementary = 900, virtualWindow,
  style, hiddenColumnsLabel = (count) => `${count} columns hidden`, selectAllLabel = "Select all rows", selectRowLabel = "Select row", label,
}: TableProps<Row>) {
  const shellRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    if (!responsive || forceWidth != null || typeof ResizeObserver === "undefined") return;
    const element = shellRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width != null) setMeasuredWidth(width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [forceWidth, responsive]);

  // The region becomes a named, focusable scroller only while columns really are cut off, so a table
  // that fits adds no extra tab stop.
  useEffect(() => {
    const scroller = scrollRef.current;
    const table = tableRef.current;
    if (!scroller || !table || typeof ResizeObserver === "undefined") return;
    const measure = () => setOverflowing(scroller.scrollWidth > scroller.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);

  const effectiveWidth = responsive ? forceWidth ?? measuredWidth : null;
  const shownColumns = getVisibleColumns(columns, effectiveWidth, bpSecondary, bpSupplementary);
  const hiddenCount = columns.length - shownColumns.length;
  const selection = new Set(selected);
  const keyOf = (row: Row, index: number): Key => typeof rowKey === "function" ? rowKey(row, index) : ((row[rowKey] as Key | undefined) ?? index);
  const allKeys = rows.map(keyOf);
  const allSelected = rows.length > 0 && allKeys.every((key) => selection.has(key));
  const someSelected = allKeys.some((key) => selection.has(key));
  const displayedRows = virtualWindow ? rows.slice(Math.max(0, virtualWindow.startIndex), Math.min(rows.length, virtualWindow.endIndex)) : rows;
  const sourceIndex = (index: number) => virtualWindow ? virtualWindow.startIndex + index : index;
  const pinnedKey = shownColumns[0]?.pinned ? shownColumns[0].key : null;
  const cellClass = (column: TableColumn<Row>) => `${column.numeric || column.align === "right" ? " gd-cell--num" : ""}${column.align === "center" ? " gd-cell--center" : ""}${column.muted ? " gd-cell--muted" : ""}${column.key === pinnedKey ? " gd-cell--pinned" : ""}`;
  const cellStyle = (column: TableColumn<Row>) => column.width != null ? { width: column.width } : undefined;
  const toggleAll = () => onSelectionChange?.(allSelected ? [] : allKeys);
  const toggleOne = (key: Key) => {
    const next = new Set(selection);
    if (next.has(key)) next.delete(key); else next.add(key);
    onSelectionChange?.([...next]);
  };
  const columnSpan = shownColumns.length + (selectable ? 1 : 0);
  const rowSelectAria = (row: Row) => typeof selectRowLabel === "function" ? selectRowLabel(row) : selectRowLabel;
  const spacer = (height: number | undefined) => height
    ? <tr aria-hidden="true"><td colSpan={columnSpan} style={{ height, padding: 0, border: 0 }} /></tr>
    : null;
  const tableClass = ["gd-table", `gd-table--${density}`, hover ? "gd-table--hover" : null, selectable ? "gd-table--selectable" : null].filter(Boolean).join(" ");

  return (
    <div className={borderless ? "gd-table-shell gd-table-shell--borderless" : "gd-table-shell"} ref={shellRef} style={style}>
      <div
        ref={scrollRef}
        className={`gd-table-scroll${overflowing ? " gd-table-scroll--overflowing" : ""}`}
        style={maxHeight != null ? { maxHeight } : undefined}
        {...(overflowing && label ? { role: "region", tabIndex: 0, "aria-label": label } : {})}
      >
        <table ref={tableRef} className={tableClass} aria-label={label}>
          <thead>
            <tr>
              {selectable ? (
                <th scope="col" className="gd-cell--check">
                  <Checkbox ariaLabel={selectAllLabel} checked={allSelected} indeterminate={someSelected && !allSelected} onChange={toggleAll} />
                </th>
              ) : null}
              {shownColumns.map((column) => (
                <th
                  scope="col"
                  key={column.key}
                  className={cellClass(column)}
                  style={cellStyle(column)}
                  aria-sort={sortKey === column.key ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      className={`gd-th-sort${sortKey === column.key ? " gd-th-sort--active" : ""}`}
                      onClick={() => onSort?.(column.key, sortKey === column.key && sortDir === "asc" ? "desc" : "asc")}
                    >
                      {column.label}
                      <SortGlyph dir={sortKey === column.key ? sortDir : "asc"} />
                    </button>
                  ) : column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spacer(virtualWindow?.beforeHeight)}
            {displayedRows.map((row, visibleIndex) => {
              const index = sourceIndex(visibleIndex);
              const key = keyOf(row, index);
              const isSelected = selection.has(key);
              const isActive = activeRowKey != null && key === activeRowKey;
              const rowClasses = [isSelected ? "gd-row--selected" : "", isActive ? "gd-row--active" : "", onRowClick ? "gd-row--clickable" : ""].filter(Boolean).join(" ");
              return (
                <tr
                  key={key}
                  aria-selected={selectable ? isSelected : undefined}
                  data-active={isActive ? "true" : undefined}
                  className={rowClasses || undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(row) : undefined}
                  onKeyDown={onRowClick ? (event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onRowClick(row); return; }
                    if (focusSiblingRow(event)) event.preventDefault();
                  } : undefined}
                >
                  {selectable ? (
                    <td className="gd-cell--check">
                      <Checkbox ariaLabel={rowSelectAria(row)} stop checked={isSelected} onChange={() => toggleOne(key)} />
                    </td>
                  ) : null}
                  {shownColumns.map((column) => (
                    <td key={column.key} role={column.key === pinnedKey ? "rowheader" : undefined} className={cellClass(column)} style={cellStyle(column)}>
                      {column.render ? column.render(row, index) : (row as Record<string, ReactNode>)[column.key]}
                    </td>
                  ))}
                </tr>
              );
            })}
            {spacer(virtualWindow?.afterHeight)}
          </tbody>
        </table>
        {rows.length === 0 ? <div className="gd-table-empty">{emptyText}</div> : null}
      </div>
      {footer || hiddenCount > 0 ? (
        <div className="gd-table-foot">
          {footer}
          {hiddenCount > 0 ? <span className="gd-table-hidden">{hiddenColumnsLabel(hiddenCount)}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
