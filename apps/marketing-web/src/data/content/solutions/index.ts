import type { Source } from "../../localize";
import type { SolutionSlug } from "../../routes";
import type { FaqItem, IconCopy, LinkTarget, PageMeta, ProcedureStep, ProductShotName, SectionCopy } from "../../types";
import { bulkListing } from "./bulk-listing";
import { deviceContinuity } from "./device-continuity";
import { dnsMigration } from "./dns-migration";
import { portfolioConsolidation } from "./portfolio-consolidation";

export interface SolutionContent {
  meta: PageMeta;
  title: string;
  lead: string;
  shot: { name: ProductShotName; alt: string };
  steps: SectionCopy & { items: ProcedureStep[] };
  /** What to know before starting: limits, and how such a job usually goes wrong. */
  notes: SectionCopy & { items: IconCopy[] };
  faq: { title: string; items: FaqItem[] };
  next: LinkTarget;
}

export const solutions: Record<SolutionSlug, Source<SolutionContent>> = {
  "bulk-listing": bulkListing,
  "portfolio-consolidation": portfolioConsolidation,
  "dns-migration": dnsMigration,
  "device-continuity": deviceContinuity,
};
