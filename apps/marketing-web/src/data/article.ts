import type { Cell, PanelSpec } from "./types";

/** Long-form content shared by the guides and the legal pages. */
export type ArticleBlock =
  | { kind: "text"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "steps"; items: { title: string; body: string }[] }
  | { kind: "table"; caption: string; columns: string[]; rows: Cell[][]; minWidth?: number }
  | { kind: "note"; text: string }
  | { kind: "panel"; panel: PanelSpec };

export interface ArticleSection {
  /** Anchor. Avoid ids made only of hex digits: the brand check would read `#id` as a color. */
  id: string;
  title: string;
  blocks: ArticleBlock[];
}
