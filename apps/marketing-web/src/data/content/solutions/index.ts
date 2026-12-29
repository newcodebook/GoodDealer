import type { Source } from "../../localize";
import type { SolutionSlug } from "../../routes";
import type {
  BentoCard,
  EmblemKind,
  FaqItem,
  IconName,
  LinkTarget,
  NodeDiagramCopy,
  PageMeta,
  PanelSpec,
  SectionCopy,
} from "../../types";
import { bulkListing } from "./bulk-listing";
import { deviceContinuity } from "./device-continuity";
import { dnsMigration } from "./dns-migration";
import { portfolioConsolidation } from "./portfolio-consolidation";

export interface SolutionContent {
  meta: PageMeta;
  emblem: EmblemKind;
  title: string;
  lead: string;
  strip: { term: string; detail: string }[];
  steps: SectionCopy & { items: { icon: IconName; title: string; body: string; panel: PanelSpec }[] };
  diagram: SectionCopy & { nodes: NodeDiagramCopy };
  cards: SectionCopy & { items: BentoCard[] };
  faq: { title: string; items: FaqItem[] };
  next: LinkTarget;
}

export const solutions: Record<SolutionSlug, Source<SolutionContent>> = {
  "bulk-listing": bulkListing,
  "portfolio-consolidation": portfolioConsolidation,
  "dns-migration": dnsMigration,
  "device-continuity": deviceContinuity,
};
