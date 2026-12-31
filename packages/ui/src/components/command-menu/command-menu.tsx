import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { trapDialogKey } from "../dialog/dialog";
import { SearchIcon } from "../icon/icon";
import { Kbd } from "../kbd/kbd";
import "./command-menu.css";

export interface CommandMenuItem { key: string; label: ReactNode; textValue: string; icon?: ReactNode; meta?: ReactNode; /** Keys that run the command without the menu. */ shortcut?: readonly string[]; group?: string; disabled?: boolean }
export interface CommandMenuHint { keys: string | readonly string[]; label: string }
export interface CommandMenuProps { open: boolean; onClose?: () => void; items: readonly CommandMenuItem[]; onSelect?: (item: CommandMenuItem) => void; query?: string; onQueryChange?: (query: string) => void; placeholder?: string; emptyText?: ReactNode; escapeLabel?: string; groupLabels?: Readonly<Record<string, ReactNode>>; filter?: (item: CommandMenuItem, query: string) => boolean; label?: string; /** Key legend under the results. */ hints?: readonly CommandMenuHint[] }

function nextEnabledIndex(items: readonly CommandMenuItem[], current: number, step: 1 | -1): number {
  for (let index = current + step; index >= 0 && index < items.length; index += step) {
    if (!items[index]?.disabled) return index;
  }
  return current;
}

export function CommandMenu({ open, onClose, items, onSelect, query, onQueryChange, placeholder = "Search or enter a command…", emptyText = "No matching commands", escapeLabel = "ESC", groupLabels, filter = (item, text) => item.textValue.toLowerCase().includes(text.toLowerCase()), label = "Command menu", hints = [] }: CommandMenuProps) {
  const [internalQuery, setInternalQuery] = useState(""); const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null); const commandRef = useRef<HTMLDivElement>(null); const restoreFocusRef = useRef<HTMLElement | null>(null);
  const listboxId = useId();
  const value = query ?? internalQuery; const visible = value.trim() ? items.filter((item) => filter(item, value.trim())) : [...items];
  const groups = visible.reduce<Array<[string, CommandMenuItem[]]>>((result, item) => { const key = item.group ?? ""; const existing = result.find(([group]) => group === key); if (existing) existing[1].push(item); else result.push([key, [item]]); return result; }, []);
  const orderedItems = groups.flatMap(([, groupItems]) => groupItems);
  const orderedRef = useRef(orderedItems);
  orderedRef.current = orderedItems;
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { restoreFocusRef.current?.focus(); restoreFocusRef.current = null; };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const firstEnabled = orderedRef.current.findIndex((item) => !item.disabled);
    setSelected(firstEnabled >= 0 ? firstEnabled : 0);
    if (query == null) setInternalQuery("");
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, query]);
  useEffect(() => { if (selected >= orderedItems.length) setSelected(Math.max(0, orderedItems.length - 1)); }, [selected, orderedItems.length]);
  useEffect(() => {
    if (!open) return;
    const active = orderedRef.current[selected];
    if (!active) return;
    const el = document.getElementById(`${listboxId}-opt-${active.key}`);
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [open, selected, listboxId]);
  if (!open) return null;
  const choose = (item: CommandMenuItem | undefined) => { if (!item || item.disabled) return; onSelect?.(item); };
  let flatIndex = 0;
  return (
    <div className="gd-command-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div
        ref={commandRef}
        className="gd-command"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => { if (commandRef.current && (event.key === "Tab" || event.key === "Escape")) trapDialogKey(event.nativeEvent, commandRef.current, onClose); }}
      >
        <div className="gd-command-search">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            role="combobox"
            aria-label={label}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={orderedItems[selected] ? `${listboxId}-opt-${orderedItems[selected].key}` : undefined}
            value={value}
            onChange={(event) => {
              const next = event.target.value;
              if (query == null) setInternalQuery(next);
              onQueryChange?.(next);
              const nextVisible = next.trim() ? items.filter((item) => filter(item, next.trim())) : [...items];
              const nextOrdered = nextVisible.reduce<Array<[string, CommandMenuItem[]]>>((result, item) => { const key = item.group ?? ""; const existing = result.find(([group]) => group === key); if (existing) existing[1].push(item); else result.push([key, [item]]); return result; }, []).flatMap(([, groupItems]) => groupItems);
              const firstEnabled = nextOrdered.findIndex((item) => !item.disabled);
              setSelected(firstEnabled >= 0 ? firstEnabled : 0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setSelected((index) => nextEnabledIndex(orderedItems, index, 1)); }
              else if (event.key === "ArrowUp") { event.preventDefault(); setSelected((index) => nextEnabledIndex(orderedItems, index, -1)); }
              else if (event.key === "Enter") { event.preventDefault(); choose(orderedItems[selected]); }
            }}
            placeholder={placeholder}
          />
          {/* The legend below already explains how to close. */}
          {hints.length > 0 ? null : <Kbd keys={escapeLabel} />}
        </div>
        <div className="gd-command-results" id={listboxId} role="listbox" aria-label={label}>
          {orderedItems.length === 0 ? <div className="gd-command-empty">{emptyText}</div> : null}
          {groups.map(([group, groupItems], groupIndex) => (
            <div key={group || "default"} className="gd-command-group" {...(group ? { role: "group", "aria-labelledby": `${listboxId}-grp-${groupIndex}` } : {})}>
              {group ? <div id={`${listboxId}-grp-${groupIndex}`} className="gd-command-group-label">{groupLabels?.[group] ?? group}</div> : null}
              {groupItems.map((item) => {
                const index = flatIndex;
                flatIndex += 1;
                return (
                  <button
                    type="button"
                    id={`${listboxId}-opt-${item.key}`}
                    key={item.key}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === selected}
                    disabled={item.disabled}
                    className={`gd-command-row${index === selected ? " gd-command-row--selected" : ""}`}
                    onMouseMove={() => setSelected(index)}
                    onClick={() => choose(item)}
                  >
                    {item.icon ? <span className="gd-command-icon">{item.icon}</span> : null}
                    <span className="gd-command-label">{item.label}</span>
                    {item.meta ? <span className="gd-command-meta">{item.meta}</span> : null}
                    {item.shortcut ? <Kbd keys={item.shortcut} /> : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        {hints.length === 0 ? null : (
          <div className="gd-command-hints">
            {hints.map((hint) => <span key={hint.label}><Kbd keys={hint.keys} />{hint.label}</span>)}
          </div>
        )}
      </div>
    </div>
  );
}
