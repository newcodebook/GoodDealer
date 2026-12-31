import type { ReactNode } from "react";
import "./cell-stack.css";

export interface CellStackProps {
  children: ReactNode;
  /** The quieter second line: when, how much, or why. Omit it and the cell keeps a single line. */
  detail?: ReactNode;
  align?: "left" | "right";
}

/** Two related facts in one table cell. The table gives a row holding one room for both lines. */
export function CellStack({ children, detail, align = "left" }: CellStackProps) {
  return (
    <span className={`gd-cell-stack${align === "right" ? " gd-cell-stack--right" : ""}`}>
      <span className="gd-cell-stack-main">{children}</span>
      {detail == null ? null : <span className="gd-cell-stack-detail">{detail}</span>}
    </span>
  );
}
