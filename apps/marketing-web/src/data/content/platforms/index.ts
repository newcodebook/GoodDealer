import type { Source } from "../../localize";
import type { PlatformSlug } from "../../routes";
import type {
  AuditRow,
  Cell,
  EmblemKind,
  FaqItem,
  InspectorPane,
  NodeDiagramCopy,
  PageMeta,
  PlatformId,
  SectionCopy,
} from "../../types";
import { afternic } from "./afternic";
import { alibabaCloud } from "./alibaba-cloud";
import { atom } from "./atom";
import { cloudflare } from "./cloudflare";
import { dnsProviders } from "./dns-providers";
import { dynadot } from "./dynadot";
import { ename } from "./ename";
import { godaddy } from "./godaddy";
import { marketplaces } from "./marketplaces";
import { namecheap } from "./namecheap";
import { porkbun } from "./porkbun";
import { registrars } from "./registrars";
import { sedo } from "./sedo";
import { spaceship } from "./spaceship";
import { twoTwoCn } from "./22-cn";

export interface PlatformPageContent {
  meta: PageMeta;
  emblem: EmblemKind;
  title: string;
  lead: string;
  strip: { term: string; detail: string }[];
  tiles: SectionCopy & { ids: readonly PlatformId[]; columns: 2 | 3 | 4 };
  table: SectionCopy & { columns: string[]; rows: Cell[][] };
  inspector?: SectionCopy & { panes: [InspectorPane, InspectorPane] };
  diagram?: SectionCopy & { nodes: NodeDiagramCopy };
  gates: SectionCopy & { rows: AuditRow[] };
  faq: { title: string; items: FaqItem[] };
}

export const platformPages: Record<PlatformSlug, Source<PlatformPageContent>> = {
  registrars,
  marketplaces,
  "dns-providers": dnsProviders,
  spaceship,
  cloudflare,
  afternic,
  atom,
  namecheap,
  godaddy,
  sedo,
  "alibaba-cloud": alibabaCloud,
  porkbun,
  ename,
  "22-cn": twoTwoCn,
  dynadot,
};

export { platformHub } from "./hub";
export type { PlatformHubContent } from "./hub";
export {
  platformById,
  platformHref,
  platformRoles,
  platforms,
  topPlatforms,
  type Channel,
  type Platform,
  type PlatformRole,
  type RoleState,
} from "./matrix";
