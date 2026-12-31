import type { KeyboardEvent, ReactNode } from "react";

import "./tabs.css";

export interface TabItem {
  key: string;
  label: ReactNode;
  /** Mono count pill. */
  count?: number;
}

export interface TabsProps {
  items: TabItem[];
  active: string;
  onChange?: (key: string) => void;
  /** For tabs inside a toolbar or bar that already draws the line beneath them. */
  borderless?: boolean;
}

export function Tabs({ items = [], active, onChange, borderless = false }: TabsProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (items.length === 0) return;
    const nextIndex = event.key === "ArrowRight" ? (index + 1) % items.length
      : event.key === "ArrowLeft" ? (index - 1 + items.length) % items.length
      : event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : -1;
    if (nextIndex === -1) return;
    event.preventDefault();
    const nextItem = items[nextIndex];
    if (nextItem === undefined) return;
    onChange?.(nextItem.key);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
  };

  return (
    <div className={borderless ? "gd-tabs gd-tabs--borderless" : "gd-tabs"} role="tablist">
      {items.map((item, index) => (
        <button
          type="button"
          key={item.key}
          role="tab"
          aria-selected={active === item.key}
          tabIndex={active === item.key ? 0 : -1}
          className={active === item.key ? "gd-tab gd-tab--active" : "gd-tab"}
          onClick={() => onChange && onChange(item.key)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {item.label}
          {item.count != null && <span className="gd-tab-count">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}
