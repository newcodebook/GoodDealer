import { z } from "zod";
import { connectionLabelSchema } from "../connections/connection-label";
import { canonicalDomainNameSchema } from "../portfolio/domain-name";

const locale = z.enum(["zh-CN", "en-US"]);
const viewId = z.string().regex(/^portable-[a-f0-9]{32}$/u);
const planId = z.string().regex(/^portable-import-[a-f0-9]{32}$/u);
const platformKind = z.enum([
  "22cn",
  "afternic",
  "aliyun",
  "atom",
  "cloudflare",
  "ename",
  "godaddy",
  "namecheap",
  "porkbun",
  "sedo",
  "spaceship",
]);
const providerRole = z.enum(["acquisition", "dns", "marketplace", "registrar"]);

export const portableBackupIntentSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open"), locale }),
  z.strictObject({ action: z.literal("create"), locale, includeProviderCredentials: z.boolean().optional() }),
  z.strictObject({ action: z.literal("page"), viewId, after: canonicalDomainNameSchema }),
  z.strictObject({ action: z.literal("export"), viewId, locale }),
  z.strictObject({
    action: z.literal("preview_import"),
    viewId,
    fillMissingFields: z.boolean().optional(),
    restoreProviderCredentials: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("import_page"), planId, after: canonicalDomainNameSchema }),
  z.strictObject({ action: z.literal("apply_import"), planId }),
  z.strictObject({ action: z.literal("cancel_import"), planId }),
  z.strictObject({ action: z.literal("close"), viewId }),
]);
export type PortableBackupIntent = z.infer<typeof portableBackupIntentSchema>;

const asset = z.strictObject({
  entityId: canonicalDomainNameSchema,
  note: z.string().max(20_000).nullable(),
  portfolioId: z.string().max(200).nullable(),
  tags: z.array(z.string().max(128)).max(128),
  targetPrice: z.strictObject({
    currency: z.string().regex(/^[A-Z]{3}$/u),
    amount: z.string().regex(/^[0-9]+(?:\.[0-9]+)?$/u).max(40),
  }).nullable(),
});

const portableConnectionSchema = z.strictObject({
  platform: platformKind,
  displayLabel: connectionLabelSchema,
  roles: z.array(providerRole).max(8),
  hasCredential: z.boolean(),
});

const providerRestoreFailureSchema = z.strictObject({
  platform: platformKind,
  displayLabel: connectionLabelSchema,
  reason: z.string().min(1).max(128),
});

const importCount = z.number().int().min(0).max(100_000);

const providerRestoreSummarySchema = z.strictObject({
  restored: importCount,
  alreadyConnected: importCount,
  failed: z.array(providerRestoreFailureSchema).max(64),
});

const opened = z.strictObject({
  state: z.literal("opened"),
  viewId,
  createdAt: z.iso.datetime(),
  rows: z.array(asset).max(50),
  next: canonicalDomainNameSchema.nullable(),
  connections: z.array(portableConnectionSchema).max(64).default([]),
}).refine(({ rows, next }) => (
  rows.every((row, index) => index === 0 || rows[index - 1]!.entityId < row.entityId) &&
  (next === null || (rows.length === 50 && rows.at(-1)?.entityId === next))
));
const previewRow = z.union([
  z.strictObject({
    entityId: canonicalDomainNameSchema,
    disposition: z.enum(["add", "unchanged", "preserve_existing", "blocked_by_asset_history", "missing_portfolio"]),
  }),
  z.strictObject({
    entityId: canonicalDomainNameSchema,
    disposition: z.literal("fill_missing_fields"),
    fill: asset,
  }).refine(({ entityId, fill }) => entityId === fill.entityId && (
    fill.note !== null || fill.portfolioId !== null || fill.tags.length > 0 || fill.targetPrice !== null
  )),
]);
const importPreview = z.strictObject({
  state: z.literal("import_preview"),
  planId,
  additions: importCount,
  filled: importCount.default(0),
  restorableCredentials: importCount.default(0),
  total: importCount,
  next: canonicalDomainNameSchema.nullable(),
  rows: z.array(previewRow).max(50),
}).refine(({ additions, filled, total, next, rows }) => (
  additions + filled <= total && rows.length <= total &&
  rows.filter((row) => row.disposition === "add").length <= additions &&
  rows.filter((row) => row.disposition === "fill_missing_fields").length <= filled &&
  rows.every((row, index) => index === 0 || rows[index - 1]!.entityId < row.entityId) &&
  (next === null || (rows.length === 50 && rows.length < total && rows.at(-1)?.entityId === next))
));
const portableBackupResultSchema = z.union([
  opened,
  importPreview,
  z.strictObject({
    state: z.literal("import_applied"),
    additions: importCount,
    filled: importCount.default(0),
    providerRestore: providerRestoreSummarySchema.optional(),
  }).refine(({ additions, filled, providerRestore }) => (
    (additions + filled >= 1 && additions + filled <= 100_000) ||
    providerRestore !== undefined
  )),
  z.strictObject({
    state: z.enum(["cancelled", "closed", "backup_saved", "material_saved", "export_saved", "publication_unknown", "import_cancelled"]),
  }),
]);
export type PortableBackupResult = z.infer<typeof portableBackupResultSchema>;
export type PortableBackupPage = z.infer<typeof opened>;
export type PortableBackupImportPreview = z.infer<typeof importPreview>;
export type PortableBackupConnectionSummary = z.infer<typeof portableConnectionSchema>;
export type PortableBackupProviderRestoreSummary = z.infer<typeof providerRestoreSummarySchema>;

export function parsePortableBackupResult(input: unknown): PortableBackupResult {
  return portableBackupResultSchema.parse(input);
}
