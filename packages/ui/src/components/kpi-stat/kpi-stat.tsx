import type { CSSProperties, ReactNode } from "react";
import { Money, type MoneyTone } from "../money/money";
import "./kpi-stat.css";

export type KpiStatTone = "body" | "gold" | "success" | "danger" | "warning" | "muted";
export interface KpiStatProps {
  label: ReactNode;
  value: number | string;
  currency?: string;
  tone?: KpiStatTone;
  meta?: ReactNode;
  /** `false` sets a value made of words ("about 6 minutes") in the text face. @default true */
  mono?: boolean;
  style?: CSSProperties;
}

export function KpiStat({ label, value, currency, tone = "body", meta, mono = true, style }: KpiStatProps) {
  const moneyTone: MoneyTone = tone === "success" || tone === "danger" ? tone : "gold";
  const valueClass = `gd-t-metric gd-kpi-value gd-kpi-value--${tone}${mono ? "" : " gd-kpi-value--sans"}`;
  return (
    <div className="gd-kpi" style={style}>
      <span className="gd-t-label">{label}</span>
      {typeof value === "number" && currency
        ? <Money amount={value} currency={currency} showCurrency size={28} tone={moneyTone} />
        : <span className={valueClass}>{typeof value === "number" ? value.toLocaleString("en-US") : value}</span>}
      {meta ? <span className="gd-t-meta">{meta}</span> : null}
    </div>
  );
}
