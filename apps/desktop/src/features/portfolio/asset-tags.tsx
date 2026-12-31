import { Tag } from "@gooddealer/ui";

import "./asset-tags.css";

export interface AssetTagsProps {
  readonly tags: readonly string[];
  /** Keeps one line by showing this many tags and counting the rest; omit it to show all, wrapped. */
  readonly max?: number;
}

/** An asset's tags; portfolio tags carry the system blue marker everywhere. */
export function AssetTags({ tags, max }: AssetTagsProps) {
  const shown = max === undefined ? tags : tags.slice(0, max);
  const rest = tags.length - shown.length;
  return (
    <span className={max === undefined ? "asset-tags" : "asset-tags asset-tags--line"} {...(rest > 0 ? { title: tags.join(" · ") } : {})}>
      {shown.map((tag) => <Tag key={tag} {...(tag.startsWith("portfolio") ? { color: "var(--gd-blue)" } : {})}>{tag}</Tag>)}
      {rest > 0 ? <span className="asset-tags-rest">+{rest}</span> : null}
    </span>
  );
}
