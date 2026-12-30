import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";

import "../shared/field.css";
import "./input.css";

export type InputSize = "sm" | "md" | "lg";

/** Text input on an inset ink surface with a blue focus ring. Use `mono` for prices, records, domains. */
export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style" | "prefix" | "size"> {
  /** Uppercase 11px caps label above the field. */
  label?: string;
  /** @default "md" */
  size?: InputSize;
  /** Monospace + tabular-nums (prices, TXT records). */
  mono?: boolean;
  prefix?: ReactNode;
  suffix?: ReactNode;
  /** Trailing interactive control (for example, a password visibility toggle). Requires `id`. */
  endAction?: ReactNode;
  /** Error message; also colors the border and replaces `hint` when present. */
  error?: string;
  hint?: string;
  /** Applied to the outer field wrapper, not the native input. */
  style?: CSSProperties;
}

export function Input({ label, size = "md", mono, prefix, suffix, endAction, error, hint, style, ...rest }: InputProps) {
  const wrapClassName = ["gd-input-wrap", `gd-input-wrap--${size}`, error ? "gd-input-wrap--error" : null]
    .filter(Boolean)
    .join(" ");
  const inputClassName = ["gd-input", mono ? "gd-input--mono" : null].filter(Boolean).join(" ");
  const hintClassName = ["gd-field-hint", error ? "gd-field-hint--error" : null].filter(Boolean).join(" ");
  const hintId = rest.id && (error || hint) ? `${rest.id}-hint` : undefined;
  const describedBy = [rest["aria-describedby"], hintId].filter(Boolean).join(" ") || undefined;
  const invalid = error ? true : rest["aria-invalid"];
  const fieldWrap = (
    <span className={wrapClassName}>
      {prefix && <span className="gd-input-affix">{prefix}</span>}
      <input className={inputClassName} {...rest} aria-invalid={invalid} aria-describedby={describedBy} />
      {suffix && <span className="gd-input-affix">{suffix}</span>}
      {endAction && <span className="gd-input-action">{endAction}</span>}
    </span>
  );
  const feedback = (error || hint) && (
    <span id={hintId} className={hintClassName} role={error ? "alert" : undefined}>
      {error || hint}
    </span>
  );

  // Interactive endAction buttons cannot legally sit inside a wrapping <label>, so associate via htmlFor.
  if (endAction !== undefined && label && rest.id) {
    return (
      <div className="gd-field" style={style}>
        <label className="gd-field-label" htmlFor={rest.id}>{label}</label>
        {fieldWrap}
        {feedback}
      </div>
    );
  }

  const Wrap = label ? "label" : "div";

  return (
    <Wrap className="gd-field" style={style}>
      {label && <span className="gd-field-label">{label}</span>}
      {fieldWrap}
      {feedback}
    </Wrap>
  );
}
