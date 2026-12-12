import { canonicalUtcTimestamp } from "@gooddealer/protocol/wire";
import { z } from "zod";
import { copyPlainData } from "../portfolio/index";
import { connectionLabelSchema } from "./connection-label";

const connectionIdSchema = z.uuidv4().refine((value) => value === value.toLowerCase());
const version = z.literal(1);
const count = z.number().int().min(0).max(10_000);
const scanSchema = z.object({
  observed: count,
  imported: count,
  skipped: count,
  completedAt: canonicalUtcTimestamp,
}).strict().refine((scan) => scan.imported + scan.skipped <= scan.observed);

export const cloudflareRegistrarAccountIntentSchema = z.discriminatedUnion("action", [
  z.object({ schemaVersion: version, action: z.literal("connect"), displayLabel: connectionLabelSchema.optional() }).strict(),
  z.object({ schemaVersion: version, action: z.literal("refresh"), connectionId: connectionIdSchema }).strict(),
  z.object({ schemaVersion: version, action: z.literal("refresh-dns"), connectionId: connectionIdSchema }).strict(),
  z.object({ schemaVersion: version, action: z.literal("revoke"), connectionId: connectionIdSchema }).strict(),
]);

const statusSchema = z.object({
  schemaVersion: version,
  observeQualified: z.boolean(),
  observeEntitled: z.boolean(),
  dnsObserveQualified: z.boolean(),
  dnsObserveEntitled: z.boolean(),
  connectAvailable: z.boolean(),
  capturable: z.boolean(),
  laneState: z.enum(["recovering", "ready", "busy", "blocked"]),
  connections: z.array(z.object({
    connectionId: connectionIdSchema,
    displayLabel: connectionLabelSchema,
    state: z.enum(["prepared", "active", "revoked"]),
    hasRegistrar: z.boolean(),
    hasDns: z.boolean(),
    scanPending: z.boolean(),
    lastScan: scanSchema.nullable(),
    dnsScanPending: z.boolean(),
    lastDnsScan: scanSchema.nullable(),
  }).strict().refine((row) => {
    if (!row.hasRegistrar && !row.hasDns) return false;
    if (!row.hasRegistrar && (row.scanPending || row.lastScan !== null)) return false;
    if (!row.hasDns && (row.dnsScanPending || row.lastDnsScan !== null)) return false;
    if (row.state === "revoked") return !row.scanPending && !row.dnsScanPending;
    if (row.state === "prepared") return row.lastScan === null && row.lastDnsScan === null;
    return row.lastScan !== null || row.lastDnsScan !== null;
  })).max(64),
  lastOperation: z.object({
    kind: z.enum([
      "cloudflare_registrar_account_connect",
      "cloudflare_registrar_account_refresh",
      "cloudflare_registrar_account_refresh_dns",
      "cloudflare_registrar_account_revoke",
    ]),
    outcome: z.enum(["confirmed", "unqualified", "unreachable", "retry_later", "credential_rejected",
      "credential_store_unavailable", "local_operation_blocked", "provider_response_rejected", "capture_incomplete", "failed"]),
  }).strict().nullable(),
}).strict().refine(({ connections }) =>
  new Set(connections.map((row) => row.connectionId)).size === connections.length);

export type CloudflareRegistrarAccountIntent = z.infer<typeof cloudflareRegistrarAccountIntentSchema>;
export type CloudflareRegistrarAccountStatus = z.infer<typeof statusSchema>;

export interface CloudflareRegistrarAccountPort {
  status(): Promise<CloudflareRegistrarAccountStatus>;
  submit(intent: CloudflareRegistrarAccountIntent): Promise<void>;
}

export function parseCloudflareRegistrarAccountStatus(value: unknown): CloudflareRegistrarAccountStatus {
  const parsed = statusSchema.safeParse(copyPlainData(value));
  if (!parsed.success) throw new TypeError("invalid Cloudflare Registrar account projection");
  return parsed.data;
}
