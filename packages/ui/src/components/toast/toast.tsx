import type { ReactNode } from "react";

import { AlertTriangleIcon, CheckIcon, InfoIcon, ShieldAlertIcon, XIcon } from "../icon/icon";
import { IconButton } from "../icon-button/icon-button";
import "./toast.css";

export type ToastTone = "success" | "info" | "warning" | "danger";

export interface ToastItem {
  readonly id: string;
  readonly tone?: ToastTone;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly dismissLabel?: string;
}

export interface ToastRegionProps {
  readonly items: readonly ToastItem[];
  readonly onDismiss?: (id: string) => void;
  readonly label: string;
  readonly dismissLabel?: string;
}

function renderToastIcon(tone: ToastTone): ReactNode {
  if (tone === "success") {
    return <CheckIcon size={14} />;
  }
  if (tone === "warning") {
    return <AlertTriangleIcon size={14} />;
  }
  if (tone === "danger") {
    return <ShieldAlertIcon size={14} />;
  }
  return <InfoIcon size={14} />;
}

/**
 * Pure stateless toast notification stack anchored above the window status bar.
 * Hook-free so host state (or SSR checks) owns timers and queue eviction.
 */
export function ToastRegion({ items, onDismiss, label, dismissLabel }: ToastRegionProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="gd-toast-region" role="region" aria-label={label}>
      {items.map((item) => {
        const tone: ToastTone = item.tone ?? "info";
        const closeLabel = item.dismissLabel ?? dismissLabel;
        return (
          <div
            key={item.id}
            className={`gd-toast gd-toast--${tone}`}
            role={tone === "danger" ? "alert" : "status"}
            aria-live={tone === "danger" ? "assertive" : "polite"}
          >
            <span className="gd-toast-icon" aria-hidden="true">
              {renderToastIcon(tone)}
            </span>
            <div className="gd-toast-copy">
              <div className="gd-toast-title">{item.title}</div>
              {item.detail ? <div className="gd-toast-detail">{item.detail}</div> : null}
            </div>
            {onDismiss && closeLabel ? (
              <IconButton size="sm" label={closeLabel} onClick={() => onDismiss(item.id)}>
                <XIcon size={12} />
              </IconButton>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
