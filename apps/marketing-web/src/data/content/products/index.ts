import type { Source } from "../../localize";
import type { ProductSlug } from "../../routes";
import type { Cell, FactsCopy, FaqItem, IconCopy, InspectorPane, NodeDiagramCopy, OperationProof, PageMeta, ProductShotName, SectionCopy } from "../../types";
import { acquisition } from "./acquisition";
import { aftermarket } from "./aftermarket";
import { custody } from "./custody";
import { dns } from "./dns";
import { portfolio } from "./portfolio";
import { workflows } from "./workflows";

export interface ProductContent {
  meta: PageMeta;
  title: string;
  lead: string;
  /** The screen the page is about. A planned feature has none, and opens with where it stands instead. */
  shot?: { name: ProductShotName; alt: string; layout: "window" | "dialog" };
  facts?: FactsCopy;
  proofs?: SectionCopy & { items: OperationProof[] };
  /** What the feature does and does not do, one plain statement each. */
  rules: SectionCopy & { items: IconCopy[] };
  /** One of these carries the detail a careful reader looks for. */
  diagram?: SectionCopy & { nodes: NodeDiagramCopy };
  inspector?: SectionCopy & { panes: [InspectorPane, InspectorPane] };
  table?: SectionCopy & { columns: string[]; rows: Cell[][] };
  /** A second set of statements, for a page that has to answer "and if something goes wrong?". */
  recovery?: SectionCopy & { items: IconCopy[] };
  faq: { title: string; items: FaqItem[] };
}

export const products: Record<ProductSlug, Source<ProductContent>> = {
  portfolio,
  aftermarket,
  dns,
  workflows,
  acquisition,
  custody,
};
