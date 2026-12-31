import type { Source } from "../../localize";
import type { PlatformSlug } from "../../routes";
import type { Cell, FactsCopy, FaqItem, IconCopy, InspectorPane, PageMeta, PlatformId, ProductShotName, SectionCopy } from "../../types";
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
  title: string;
  lead: string;
  /** The window that asks for the connection. */
  shot?: { name: ProductShotName; alt: string };
  /** Opens the page where there is no such window to show. */
  facts?: FactsCopy;
  /** Falls back to an explanation of what "In testing" means. */
  table: SectionCopy & { columns: string[]; rows: Cell[][] };
  inspector?: SectionCopy & { panes: [InspectorPane, InspectorPane] };
  notes: SectionCopy & { items: IconCopy[] };
  related?: readonly PlatformId[];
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
  type Platform,
  type PlatformRole,
  type RoleState,
} from "./matrix";
