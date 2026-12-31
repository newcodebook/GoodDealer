import { Fragment } from "react";
import "./kbd.css";

export interface KbdProps {
  /** Keys pressed one after another ("G", "D") or a single cap ("⌘K"). */
  keys: string | readonly string[];
}

/** Key caps for a shortcut. A sequence reads left to right, one cap per press. */
export function Kbd({ keys }: KbdProps) {
  const caps = typeof keys === "string" ? [keys] : keys;
  return (
    <span className="gd-kbd-group">
      {caps.map((cap, index) => (
        <Fragment key={`${cap}-${index}`}>
          {index > 0 ? " " : null}
          <kbd className="gd-kbd">{cap}</kbd>
        </Fragment>
      ))}
    </span>
  );
}
