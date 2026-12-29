import { domainProviderRoles, domainProviderRoleSchema } from "@gooddealer/protocol/domain-providers";
import { z } from "zod";

import { launchPlatformKindSchema, launchPlatformNames } from "./launch-platforms";
import { copyPlainData, portfolioFreshnessSchema } from "../portfolio/view-models";
import { connectionLabelSchema } from "./connection-label";
import type { ConnectionSettingsItemViewModel, ConnectionSettingsViewModel, ProviderConnectionHealth } from "./index";

const connectionRoleSchema = domainProviderRoleSchema;

/** The four ADR-0027 roles settings lists, in display order; the Host's `ROLES` is pinned to it. */
export const settingsConnectionRoles = domainProviderRoles;

const settingsConnectionRoleSchema = z.object({
  role: connectionRoleSchema,
  // No capability is qualified (ADR-0027) yet, so the Host can only report it as unavailable.
  availability: z.literal("unavailable"),
  unavailableReason: z.literal("qualification_pending"),
}).strict();

const settingsConnectionSchema = z.object({
  providerKind: launchPlatformKindSchema,
  connectionLabel: connectionLabelSchema,
  lifecycleStatus: z.enum(["active", "invalid", "revoked"]),
  validationStatus: z.enum(["unknown", "valid", "invalid", "insufficient_scope", "unreachable"]),
  credentialUseState: z.enum(["inactive", "active", "transition_pending", "revocation_pending", "remediation_required", "revoked"]),
  lastValidatedAt: z.iso.datetime().nullable(),
  roles: z.array(settingsConnectionRoleSchema).max(4).readonly(),
}).strict().superRefine((connection, context) => {
  const roles = connection.roles.map((item) => item.role);
  if (new Set(roles).size !== roles.length) {
    context.addIssue({ code: "custom", path: ["roles"], message: "connection roles must be unique" });
  }
});

const rowCountSchema = z.number().int().nonnegative().max(0xffff_ffff);

/**
 * Stored rows that other Host reads reject, by the read they affect. Integrity triggers keep new
 * writes valid, but older rows stay until repaired, and each affected read fails closed on them; the
 * counts let settings say why instead of the read failing silently.
 */
const storageIntegritySchema = z.object({
  malformedExpiries: rowCountSchema,
  invalidRegistrarObservations: rowCountSchema,
  rejectedDnsRows: rowCountSchema,
  rejectedListings: rowCountSchema,
  malformedOutboxRows: rowCountSchema,
}).strict();

/** Host settings read: redacted Provider connections, their role availability and storage integrity. */
export const settingsReadSchema = z.object({
  schemaVersion: z.literal(2),
  kind: z.literal("settings"),
  readGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  freshness: portfolioFreshnessSchema,
  connections: z.array(settingsConnectionSchema).max(64).readonly(),
  storageIntegrity: storageIntegritySchema,
}).strict();

export type SettingsRead = z.infer<typeof settingsReadSchema>;
export type SettingsConnection = z.infer<typeof settingsConnectionSchema>;
export type SettingsStorageIntegrity = z.infer<typeof storageIntegritySchema>;
export type SettingsConnectionRole = SettingsConnection["roles"][number]["role"];

export function parseSettingsRead(input: unknown): SettingsRead {
  return settingsReadSchema.parse(copyPlainData(input));
}

/** The integrity counts a storage repair clears, named as the settings read names them (ADR-0019). */
export const storageRepairKindSchema = z.enum([
  "malformedExpiries",
  "invalidRegistrarObservations",
  "rejectedDnsRows",
  "rejectedListings",
  "malformedOutboxRows",
]);

/** The repair request carries only the category and the read generation its count was shown at. */
export const storageRepairRequestSchema = z.object({
  schemaVersion: z.literal(1),
  expectedReadGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  repairKind: storageRepairKindSchema,
}).strict();

export const storageRepairReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  repairKind: storageRepairKindSchema,
  repairedRows: z.number().int().nonnegative().max(4_294_967_295),
}).strict();

export type StorageRepairKind = z.infer<typeof storageRepairKindSchema>;
export type StorageRepairRequest = z.infer<typeof storageRepairRequestSchema>;
export type StorageRepairReceipt = z.infer<typeof storageRepairReceiptSchema>;

/** Parses a Host repair receipt, which must answer the category that was requested. */
export function parseStorageRepairReceipt(input: unknown, requested: StorageRepairKind): StorageRepairReceipt {
  const receipt = storageRepairReceiptSchema.parse(copyPlainData(input));
  if (receipt.repairKind !== requested) throw new TypeError("storage repair receipt names another category");
  return receipt;
}

export interface SettingsReadPort {
  loadSettings(): Promise<SettingsRead>;
  /** Present only where the Host can repair stored rows; absent, the panel offers no repair. */
  repairStoredRows?(request: StorageRepairRequest): Promise<StorageRepairReceipt>;
}

/** Closed mapping from Host credential facts to the settings badge; revocation always wins. */
export function settingsConnectionHealth(connection: SettingsConnection): ProviderConnectionHealth {
  if (connection.lifecycleStatus === "revoked" || connection.credentialUseState === "revoked") return "revoked";
  if (connection.credentialUseState === "revocation_pending" || connection.credentialUseState === "remediation_required") return "action_required";
  if (connection.lifecycleStatus === "invalid" || connection.validationStatus === "invalid") return "invalid";
  if (connection.validationStatus === "insufficient_scope") return "action_required";
  if (connection.credentialUseState === "inactive") return "unconfigured";
  if (connection.credentialUseState === "transition_pending") return "verifying";
  return connection.validationStatus === "valid" ? "healthy" : "retained_unverified";
}

const officialApiPlatforms: ReadonlySet<SettingsConnection["providerKind"]> = new Set([
  "cloudflare",
  "afternic",
  "spaceship",
  "aliyun",
  "godaddy",
  "namecheap",
  "porkbun",
  "atom",
  "sedo",
]);

/** Authentication methods displayed in the grouped settings read. */
function providerMethod(kind: SettingsConnection["providerKind"]): "api" | null {
  return officialApiPlatforms.has(kind) ? "api" : null;
}

/**
 * Projects the Host read into the settings connection groups. A connection appears once per
 * declared role, and a connection that declares none appears once in a trailing `undeclared` group
 * instead of being hidden. Its key is a presentation key scoped to this read, not a Provider
 * identifier, and no connection offers an action: connect, reauthorize and manage need Host
 * capabilities that are not composed yet. `summary` supplies the localized unavailable-capability
 * line for the role the row is listed under, or `null` for the undeclared group.
 */
export function projectConnectionSettings(
  read: SettingsRead,
  summary: (connection: SettingsConnection, role: SettingsConnectionRole | null) => string,
): ConnectionSettingsViewModel {
  const item = (connection: SettingsConnection, index: number, category: SettingsConnectionRole | null): ConnectionSettingsItemViewModel => ({
    view: "active",
    providerConnectionId: `${category ?? "undeclared"}-${index}`,
    provider: launchPlatformNames[connection.providerKind],
    accountAlias: connection.connectionLabel,
    remoteAccountId: null,
    category: category ?? "undeclared",
    method: providerMethod(connection.providerKind),
    summary: summary(connection, category),
    credentialHealth: settingsConnectionHealth(connection),
    quotaSummary: null,
    lastCheckedAt: connection.lastValidatedAt,
    admission: { actionAvailability: "unavailable" },
  });
  const groups = settingsConnectionRoles.map((category) => ({
    category,
    connections: read.connections.flatMap((connection, index) =>
      connection.roles.some((role) => role.role === category) ? [item(connection, index, category)] : []),
  }));
  const undeclared = read.connections.flatMap((connection, index) => connection.roles.length === 0 ? [item(connection, index, null)] : []);
  return {
    schemaVersion: 1,
    surface: "active",
    groups: undeclared.length === 0 ? groups : [...groups, { category: "undeclared" as const, connections: undeclared }],
  };
}
