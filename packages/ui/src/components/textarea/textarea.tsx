import type { CSSProperties, Ref, TextareaHTMLAttributes } from "react";

import "../shared/field.css";
import "./textarea.css";

/** Multi-line text field on an inset ink surface with blue focus ring. Use `mono` for domain/CSV lists. */
export interface TextareaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className" | "style"> {
  ref?: Ref<HTMLTextAreaElement>;
  /** Uppercase 11px caps label above the field. */
  label?: string;
  /** Monospace font for domain lists, CSV inputs, and records. */
  mono?: boolean;
  /** Error message; also colors the border and replaces `hint` when present. */
  error?: string;
  hint?: string;
  /** Applied to the outer wrapper when labeled/hinted, otherwise directly to the textarea. */
  style?: CSSProperties;
}

export function Textarea({ ref, label, mono, error, hint, style, ...rest }: TextareaProps) {
  const textareaClassName = [
    "gd-textarea",
    mono ? "gd-textarea--mono" : null,
    error ? "gd-textarea--error" : null,
  ]
    .filter(Boolean)
    .join(" ");
  const hintId = rest.id && (error || hint) ? `${rest.id}-hint` : undefined;
  const describedBy = [rest["aria-describedby"], hintId].filter(Boolean).join(" ") || undefined;
  const invalid = error ? true : rest["aria-invalid"];

  if (!label && !error && !hint) {
    return (
      <textarea
        ref={ref}
        className={textareaClassName}
        style={style}
        {...rest}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />
    );
  }

  const hintClassName = ["gd-field-hint", error ? "gd-field-hint--error" : null].filter(Boolean).join(" ");
  const Wrap = label ? "label" : "div";

  return (
    <Wrap className="gd-field" style={style}>
      {label && <span className="gd-field-label">{label}</span>}
      <textarea
        ref={ref}
        className={textareaClassName}
        {...rest}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />
      {(error || hint) && (
        <span id={hintId} className={hintClassName} role={error ? "alert" : undefined}>
          {error || hint}
        </span>
      )}
    </Wrap>
  );
}
