import "./domain-name.css";

export interface DomainNameProps {
  /** A registrable domain in the form people read ("goldrail.com", "例子.中国"). */
  domain: string;
  /** `inherit` keeps the surrounding text size, `lg` heads a detail view. @default "inherit" */
  size?: "inherit" | "lg";
}

/**
 * The kit's domain signature: the name carries the emphasis and the extension steps back, so a long
 * column of domains scans by name. The text stays one unbroken run for search and copy, and the full
 * domain is the tooltip when a narrow cell cuts it off.
 */
export function DomainName({ domain, size = "inherit" }: DomainNameProps) {
  const dot = domain.indexOf(".");
  const name = dot > 0 ? domain.slice(0, dot) : domain;
  const extension = dot > 0 ? domain.slice(dot) : "";
  return (
    <span className={`gd-domain${size === "lg" ? " gd-domain--lg" : ""}`} title={domain} translate="no">
      {name}
      {extension === "" ? null : <span className="gd-domain-ext">{extension}</span>}
    </span>
  );
}
