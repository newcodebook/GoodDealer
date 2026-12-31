import type { ReactNode } from "react";
import "./empty-state.css";

export type EmptyStateTone = "neutral" | "success" | "warning" | "danger";
export interface EmptyStateProps {
  /** One glyph from the icon set; it sits in a framed tile, so pass it at 18px. */
  icon?: ReactNode;
  title: ReactNode;
  /** Why there is nothing here, or what will bring content in. */
  description?: ReactNode;
  /** The way out of the state. At most one primary button. */
  actions?: ReactNode;
  tone?: EmptyStateTone;
  /** For a panel or a table body inside a page that has other content. */
  compact?: boolean;
  /** Announces a state that replaces content after an action, such as a failed read. */
  role?: "status" | "alert";
}

/** What a view shows instead of content: nothing yet, nothing matching, or nothing readable. */
export function EmptyState({ icon, title, description, actions, tone = "neutral", compact = false, role }: EmptyStateProps) {
  return (
    <div className={`gd-empty gd-empty--${tone}${compact ? " gd-empty--compact" : ""}`} role={role}>
      {icon == null ? null : <span className="gd-empty-icon" aria-hidden="true">{icon}</span>}
      <p className={`${compact ? "gd-t-panel" : "gd-t-section"} gd-empty-title`}>{title}</p>
      {description == null ? null : <p className="gd-t-body-2 gd-empty-description">{description}</p>}
      {actions == null ? null : <div className="gd-empty-actions">{actions}</div>}
    </div>
  );
}
