import { t, v, type Source } from "../localize";
import type { PanelSpec } from "../types";

/**
 * Sample tables drawn beside a chapter in a guide. Names use the reserved `.example` TLD and all amounts
 * are illustrative; prices are user-set targets, never an appraisal.
 * Chinese copy stays pronoun-free per brand/README.md.
 */
export const samplePanels = {
  batch: {
    kind: "diff",
    title: t("Grouped by risk, highest first", "按风险分组，高风险在前"),
    rows: [
      { target: v("quaybook.example"), field: v("Nameserver"), before: v("ns1.spaceship"), after: v("ns.cloudflare"), risk: "high" },
      { target: v("harborlane.example"), field: v("TXT"), before: v("-"), after: v("spaceship-verify"), risk: "attention" },
      { target: v("northpier.example"), field: v("Afternic BIN"), before: v("$4,500"), after: v("$4,800"), risk: "routine" },
      { target: v("mintyard.example"), field: t("eName", "易名"), before: v("¥12,800"), after: v("¥14,800"), risk: "routine" },
    ],
  },
} as const satisfies Record<string, Source<PanelSpec>>;
