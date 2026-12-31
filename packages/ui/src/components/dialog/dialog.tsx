import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from "react";

import { XIcon } from "../icon/icon";
import "./dialog.css";

export interface DialogProps { open: boolean; onClose?: (() => void) | undefined; title?: ReactNode; footer?: ReactNode; width?: number; placement?: "center" | "right"; danger?: boolean; children?: ReactNode; closeLabel?: string; initialFocusRef?: { readonly current: HTMLElement | null }; style?: CSSProperties }

const focusableSelector = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** A dialog that asks for text starts in its field; the close button is only the fallback. */
const firstFieldSelector = '.gd-dialog-body :is(input:not([type="checkbox"],[type="radio"],[type="file"]),textarea):not([disabled],[readonly])';

export function trapDialogKey(event: KeyboardEvent, dialog: HTMLElement, onClose?: () => void) {
  if (event.key === "Escape") { event.preventDefault(); onClose?.(); return; }
  if (event.key !== "Tab") return;
  const focusables = [...dialog.querySelectorAll<HTMLElement>(focusableSelector)].filter((node) => !node.hidden);
  if (focusables.length === 0) { event.preventDefault(); dialog.focus(); return; }
  const first = focusables[0]; const last = focusables.at(-1);
  const active = document.activeElement;
  if (!dialog.contains(active) || active === dialog) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); return; }
  if (event.shiftKey && active === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && active === last) { event.preventDefault(); first?.focus(); }
}

export function Dialog({ open, onClose, title, children, footer, width = 440, placement = "center", danger, closeLabel = "Close", initialFocusRef, style }: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null); const restoreFocusRef = useRef<HTMLElement | null>(null); const titleId = useId();
  // Callers pass a fresh `onClose` every render; the focus effect must run only when the dialog
  // opens, or each keystroke in a field would re-run it and move focus back to the first control.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current; const target = initialFocusRef?.current ?? dialog?.querySelector<HTMLElement>(firstFieldSelector) ?? dialog?.querySelector<HTMLElement>(focusableSelector) ?? dialog;
    target?.focus();
    const onKeyDown = (event: KeyboardEvent) => { if (dialog) trapDialogKey(event, dialog, onCloseRef.current); };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); restoreFocusRef.current?.focus(); };
  }, [initialFocusRef, open]);
  if (!open) return null;
  const isRight = placement === "right";
  const scrimClass = isRight ? "gd-dialog-scrim gd-dialog-scrim--right" : "gd-dialog-scrim";
  const dialogClass = ["gd-dialog", isRight ? "gd-dialog--sheet" : null, danger ? "gd-dialog--danger" : null].filter(Boolean).join(" ");
  return <div className={scrimClass} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}><div ref={dialogRef} className={dialogClass} style={{ width, ...style }} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} tabIndex={-1}><div className="gd-dialog-head"><span className="gd-dialog-title" id={title ? titleId : undefined}>{title}</span>{onClose ? <button type="button" className="gd-dialog-x" onClick={onClose} aria-label={closeLabel}><XIcon size={15} /></button> : null}</div><div className="gd-dialog-body">{children}</div>{footer ? <div className="gd-dialog-foot">{footer}</div> : null}</div></div>;
}
