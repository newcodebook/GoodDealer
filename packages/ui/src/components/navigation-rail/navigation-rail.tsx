import type { ReactNode } from "react";
import { Kbd } from "../kbd/kbd";
import { Tooltip } from "../tooltip/tooltip";
import "./navigation-rail.css";

export type NavigationRailTone = "sync" | "gold" | "success" | "warning" | "danger";
export interface NavigationRailItem {
  key: string;
  label: ReactNode;
  textLabel: string;
  icon: ReactNode;
  count?: number;
  tone?: NavigationRailTone;
  disabled?: boolean;
  /** Keys that open the destination; shown on hover, and in the tooltip of a collapsed rail. */
  shortcut?: readonly string[];
}
/** `placement: "end"` pins a section to the bottom of the rail (settings, account). */
export interface NavigationRailSection { key: string; label?: ReactNode; items: readonly NavigationRailItem[]; placement?: "start" | "end" }
export interface NavigationRailProps { sections: readonly NavigationRailSection[]; activeKey?: string; onSelect?: (key: string) => void; collapsed?: boolean; footer?: ReactNode; label?: string }

export function NavigationRail({ sections, activeKey, onSelect, collapsed, footer, label = "Navigation" }: NavigationRailProps) {
  const renderItem = (item: NavigationRailItem) => {
    const active = activeKey === item.key;
    const tone = `gd-navrail-tone--${item.tone ?? "sync"}`;
    const button = (
      <button
        type="button"
        className={`gd-navrail-item${active ? " gd-navrail-item--active" : ""}`}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed ? item.textLabel : undefined}
        disabled={item.disabled}
        onClick={() => onSelect?.(item.key)}
      >
        <span className="gd-navrail-activebar" />
        <span className="gd-navrail-icon">{item.icon}</span>
        {collapsed ? null : <span className="gd-navrail-label">{item.label}</span>}
        {item.count == null ? null : <span className={`${collapsed ? "gd-navrail-dot" : "gd-navrail-count"} ${tone}`}>{collapsed ? null : item.count}</span>}
      </button>
    );
    if (!collapsed) {
      // The hint lies over the row, outside the button: as button text it would join the destination's name.
      return (
        <span key={item.key} className="gd-navrail-row">
          {button}
          {item.count != null || !item.shortcut ? null : <span className="gd-navrail-keys" aria-hidden="true"><Kbd keys={item.shortcut} /></span>}
        </span>
      );
    }
    return (
      <Tooltip
        key={item.key}
        placement="right"
        label={<span className="gd-navrail-tip">{item.label}{item.count != null ? ` · ${item.count}` : ""}{item.shortcut ? <Kbd keys={item.shortcut} /> : null}</span>}
      >
        {button}
      </Tooltip>
    );
  };
  return (
    <nav className={`gd-navrail${collapsed ? " gd-navrail--collapsed" : ""}`} aria-label={label}>
      {sections.map((section, index) => (
        <div className={`gd-navrail-section${section.placement === "end" ? " gd-navrail-section--end" : ""}`} key={section.key}>
          {!section.label ? null : collapsed ? (index ? <div className="gd-navrail-divider" /> : null) : <div className="gd-navrail-heading">{section.label}</div>}
          {section.items.map(renderItem)}
        </div>
      ))}
      {footer ? <div className="gd-navrail-footer">{footer}</div> : null}
    </nav>
  );
}
