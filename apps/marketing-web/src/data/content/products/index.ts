import type { Source } from "../../localize";
import type { ProductSlug } from "../../routes";
import type {
  AppScreen,
  BentoCard,
  EmblemKind,
  FaqItem,
  IconName,
  InspectorPane,
  NodeDiagramCopy,
  PageMeta,
  PanelSpec,
  SectionCopy,
} from "../../types";
import { acquisition } from "./acquisition";
import { aftermarket } from "./aftermarket";
import { custody } from "./custody";
import { dns } from "./dns";
import { portfolio } from "./portfolio";
import { workflows } from "./workflows";

export interface ProductContent {
  meta: PageMeta;
  emblem: EmblemKind;
  title: string;
  lead: string;
  strip: { term: string; detail: string }[];
  tour: SectionCopy & { items: { icon: IconName; title: string; body: string; panel: PanelSpec }[] };
  /** Exactly one of these fills the workbench band. */
  workbench?: SectionCopy & { tabs: { icon: IconName; title: string; body: string; screen: AppScreen }[] };
  mosaic?: SectionCopy & { cards: BentoCard[]; pair?: [BentoCard, BentoCard] };
  /** One or both fill the details band. */
  diagram?: SectionCopy & { nodes: NodeDiagramCopy };
  inspector?: SectionCopy & { panes: [InspectorPane, InspectorPane] };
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
