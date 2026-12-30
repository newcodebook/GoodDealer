import type { RouteKey } from "./routes";

export const iconNames = [
  "archive",
  "arrow-right",
  "arrow-up-right",
  "book",
  "building",
  "check",
  "chevron-down",
  "chevron-right",
  "clock",
  "close",
  "cloud",
  "copy",
  "diff",
  "doc",
  "download",
  "gavel",
  "globe",
  "grid",
  "history",
  "info",
  "key",
  "laptops",
  "layers",
  "ledger",
  "letters",
  "link",
  "lock",
  "menu",
  "merge",
  "minus",
  "refund",
  "rocket",
  "route",
  "scale",
  "seal",
  "search",
  "shield",
  "sliders",
  "stack",
  "store",
  "tag",
  "user",
  "vault",
  "warning",
  "workflow",
] as const;

export type IconName = (typeof iconNames)[number];

export type EmblemKind = "ledger" | "venues" | "zones" | "batch" | "bid" | "vault" | "platforms";

export const platformIds = [
  "cloudflare",
  "spaceship",
  "afternic",
  "atom",
  "namecheap",
  "godaddy",
  "sedo",
  "alibaba-cloud",
  "porkbun",
  "ename",
  "22-cn",
  "dynadot",
] as const;

export type PlatformId = (typeof platformIds)[number];

export const glossaryTermIds = [
  "active-lease",
  "aftermarket-listing",
  "authoritative-nameserver",
  "batch-diff",
  "buy-it-now",
  "commercial-read-only",
  "conflict",
  "connection",
  "delist-checklist",
  "dmarc",
  "dns-zone",
  "dnssec",
  "doh",
  "drain-handoff",
  "epp-auth-code",
  "escrow",
  "floor-price",
  "forced-takeover",
  "gdbk",
  "credential-rotation",
  "lease-epoch",
  "least-privilege",
  "manual-task-recheck",
  "minimum-offer",
  "outbox",
  "ownership-challenge",
  "per-bid-quote-confirmation",
  "pkce",
  "portable-backup",
  "read-back",
  "registrar",
  "registrar-lock",
  "risk-level",
  "sanitized-cloud-replica",
  "security-lock",
  "spf-dkim-dmarc",
  "sqlcipher",
  "standby-device",
  "switch-dns-provider",
  "txt-ownership-challenge",
  "txt-record",
] as const;

export type GlossaryTermId = (typeof glossaryTermIds)[number];

export interface GlossaryTerm {
  id: GlossaryTermId;
  /** English headword; also decides the A-Z letter group. */
  term: string;
  /** Local-language name, when the page is not in English. */
  local?: string;
  definition: string;
  related: GlossaryTermId[];
}

export const changelogEntryIds = [
  "encrypted-credential-vault-backup",
  "namecheap-ename-22cn",
  "unified-execution-engine",
  "dns-zone-succession",
  "connections-hub",
  "gdbk-v2-portable-backup",
  "device-lease-handoff",
] as const;

export type ChangelogEntryId = (typeof changelogEntryIds)[number];

/** One hue, one meaning: value = money and ownership, system = interactive and sync, the rest are results. */
export type Tone = "plain" | "muted" | "value" | "system" | "success" | "warning" | "danger";
export type LeaseRole = "active" | "standby";

export type Cell =
  | string
  | {
      t: string;
      tone?: Tone;
      /** Rendered as a mono status pill. */
      pill?: boolean;
      dot?: LeaseRole;
    };

export interface PanelColumn {
  label: string;
  align?: "end";
  /** Dropped first when the panel is narrow. */
  optional?: boolean;
}

/** Sample desktop screens. Content is illustrative and always uses reserved `.example` names. */
export type PanelSpec =
  | { kind: "table"; title: string; columns: PanelColumn[]; rows: Cell[][]; foot?: string }
  | { kind: "diff"; title: string; rows: DiffRow[]; foot?: string }
  | { kind: "facts"; title: string; rows: { k: string; v: Cell }[]; foot?: string }
  | { kind: "steps"; title: string; rows: StepRow[]; foot?: string }
  | { kind: "bars"; title: string; rows: { label: string; value: string; share: number; tone: "value" | "system" }[]; foot?: string };

export interface DiffRow {
  target: string;
  field: string;
  before: string;
  after: string;
  risk: "routine" | "attention" | "high";
}

export interface StepRow {
  label: string;
  meta: string;
  state: "done" | "active" | "waiting" | "manual";
}

export interface Kpi {
  label: string;
  value: string;
  note?: string;
  tone?: "value" | "system" | "warning" | "danger";
}

export type AppNav = "domains" | "renewals" | "sales" | "platforms" | "dns" | "batch" | "conflicts" | "tasks" | "history" | "settings";

export interface AppScreen {
  title: string;
  nav: AppNav;
  kpis: Kpi[];
  panel: PanelSpec;
  aside?: PanelSpec;
  /** The one main action of the screen; hidden wherever the device cannot execute. */
  action?: string;
}

export interface LinkTarget {
  label: string;
  route: RouteKey;
  hash?: string;
}

export interface PageMeta {
  title: string;
  description: string;
}

export interface SectionCopy {
  eyebrow?: string;
  title: string;
  lead?: string;
}

export interface FaqItem {
  q: string;
  /** Inline markup: `code`, **label**, and [label](route-key). */
  a: string;
}

export interface IconCopy {
  icon: IconName;
  title: string;
  body: string;
}

/** What a governance or qualification row may claim. */
export type AuditStatus = "enforced" | "local" | "pending" | "excluded";

export interface AuditRow {
  control: string;
  status: AuditStatus;
  detail: string;
  evidence: string;
}

export type CompareCell = { state: "yes" | "no" | "partial" | "text"; t: string };

export interface CompareGroup {
  title: string;
  rows: { label: string; hint?: string; cells: CompareCell[] }[];
}

export interface CompareColumn {
  label: string;
  sub?: string;
  highlight?: boolean;
}

export type BentoVisualKind =
  | "aggregate"
  | "venues"
  | "spf"
  | "switch"
  | "sync"
  | "delist"
  | "risk"
  | "bid"
  | "keyhole"
  | "replica"
  | "backup"
  | "lease";

export interface BentoCard {
  title: string;
  body: string;
  link?: LinkTarget;
  visual?: BentoVisualKind;
  panel?: PanelSpec;
  icon?: IconName;
}

export interface NodeCard {
  title: string;
  caption: string;
  rows: { k: string; v: Cell }[];
}

export interface NodeDiagramCopy {
  left: NodeCard;
  center: { title: string; caption: string };
  right: NodeCard;
  forward: string;
  back: string;
}

export interface InspectorPane {
  title: string;
  file: string;
  lines: { k: string; v?: string; note?: string }[];
}

export type OgFamily = "home" | "products" | "platforms" | "pricing" | "security" | "guides";
