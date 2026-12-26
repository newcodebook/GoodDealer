import {
  domainProviderRoleSchema,
  launchPlatformKindSchema,
  type DomainProviderRole,
  type LaunchPlatformKind,
} from "@gooddealer/protocol/domain-providers";
import {
  canonicalUtcTimestamp,
  safePositiveInteger,
  safeUnsignedInteger,
} from "@gooddealer/protocol/wire";
import { z } from "zod";

import { canonicalDomainNameSchema, copyPlainData } from "../portfolio/index";
import { connectionLabelSchema } from "./connection-label";

const uuidV4Schema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const credentialProofSchema = z.string().regex(/^[A-Za-z0-9_-]{32,160}$/u);

/** Platforms currently backed by live capability adapters in `secure-host-core`. */
export const implementedProviderPlatforms = [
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
] as const;

export const implementedProviderPlatformSchema = z.enum(implementedProviderPlatforms);
export type ImplementedProviderPlatform = z.infer<typeof implementedProviderPlatformSchema>;

/** Closed wire capability grant strings produced by Host probing and `CapabilityResolver`. */
export const providerCapabilityGrantSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._:-]{1,79}$/u);

export const providerCredentialUseStateSchema = z.enum([
  "inactive",
  "pending",
  "active",
  "rotating",
  "revoking",
  "revoked",
]);

export const providerLifecycleStatusSchema = z.enum([
  "active",
  "invalid",
  "revoked",
  "deleted",
]);

export const providerValidationStatusSchema = z.enum([
  "unknown",
  "valid",
  "invalid",
  "insufficient_scope",
  "unreachable",
]);

export const providerLaneStateSchema = z.enum(["recovering", "ready", "busy", "blocked"]);

export const providerLastOperationKindSchema = z.enum([
  "connect",
  "rotate",
  "refresh",
  "revoke",
  "observe_domain",
  "manual_task_recheck",
]);

export const providerRuntimeErrorCodes = [
  "authority_stale",
  "input_rejected",
  "PROVIDER_INPUT_REJECTED",
  "capture_cancelled",
  "credential_store_unavailable",
  "credential_account_mismatch",
  "credential_rejected",
  "insufficient_scope",
  "unqualified",
  "not_found",
  "retry_later",
  "unreachable",
  "provider_response_rejected",
  "provider_rejected",
  "outcome_unknown",
  "official_api_absent",
  "local_operation_blocked",
  "PROVIDER_STATUS_UNAVAILABLE",
  "WORKFLOW_STATUS_UNAVAILABLE",
] as const;

export const providerRuntimeErrorCodeSchema = z.enum(providerRuntimeErrorCodes);
export type ProviderRuntimeErrorCode = z.infer<typeof providerRuntimeErrorCodeSchema>;

export const providerLastOperationOutcomeSchema = z.union([
  z.enum(["confirmed", "unconfirmed"]),
  providerRuntimeErrorCodeSchema,
]);

/** Redacted Host record for a unified Provider connection (ADR-0036). Never carries secrets. */
export const providerConnectionRecordSchema = z
  .object({
    connectionId: uuidV4Schema,
    connectionIncarnationId: uuidV4Schema,
    platform: launchPlatformKindSchema,
    displayLabel: connectionLabelSchema,
    roles: z.array(domainProviderRoleSchema).min(1).max(4).readonly(),
    grantedCapabilities: z.array(providerCapabilityGrantSchema).max(64).readonly(),
    credentialGeneration: safePositiveInteger,
    credentialUseState: providerCredentialUseStateSchema,
    lifecycleStatus: providerLifecycleStatusSchema,
    validationStatus: providerValidationStatusSchema,
    accountFingerprint: sha256HexSchema.nullable(),
    credentialProof: credentialProofSchema.nullable(),
    lastValidatedAt: canonicalUtcTimestamp.nullable(),
    activeCredentialChangedAt: canonicalUtcTimestamp,
    purgedAt: canonicalUtcTimestamp.nullable(),
  })
  .strict()
  .superRefine((record, ctx) => {
    if (new Set(record.roles).size !== record.roles.length) {
      ctx.addIssue({ code: "custom", path: ["roles"], message: "roles must be unique" });
    }
    if (new Set(record.grantedCapabilities).size !== record.grantedCapabilities.length) {
      ctx.addIssue({
        code: "custom",
        path: ["grantedCapabilities"],
        message: "grantedCapabilities must be unique",
      });
    }
  });

export type ProviderConnectionRecord = z.infer<typeof providerConnectionRecordSchema>;

export const providerConnectionConnectRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    platform: implementedProviderPlatformSchema,
    displayLabel: connectionLabelSchema.optional(),
  })
  .strict();

export const providerConnectionRotateRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    connectionId: uuidV4Schema,
    displayLabel: connectionLabelSchema.optional(),
  })
  .strict();

export const providerConnectionRefreshRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    connectionId: uuidV4Schema.optional(),
    platform: implementedProviderPlatformSchema.optional(),
  })
  .strict();

export const providerConnectionRevokeRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    connectionId: uuidV4Schema,
    purgeSecret: z.boolean(),
  })
  .strict();

export const providerDomainObserveRequestSchema = z
  .object({
    schemaVersion: z.literal(2),
    entityId: canonicalDomainNameSchema,
    platform: implementedProviderPlatformSchema.optional(),
  })
  .strict();

export const providerConnectionMutationResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    connection: providerConnectionRecordSchema,
  })
  .strict();

export const providerConnectionRefreshResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    refreshedCount: safeUnsignedInteger,
  })
  .strict();

export const providerConnectionStatusResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    laneState: providerLaneStateSchema,
    connections: z.array(providerConnectionRecordSchema).max(200).readonly(),
    lastOperation: z
      .object({
        kind: providerLastOperationKindSchema,
        outcome: providerLastOperationOutcomeSchema,
      })
      .strict()
      .nullable(),
    captureSupported: z.boolean(),
    readGeneration: safeUnsignedInteger,
  })
  .strict()
  .superRefine((status, ctx) => {
    const ids = status.connections.map((entry) => entry.connectionId);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: "custom",
        path: ["connections"],
        message: "connectionId entries must be unique",
      });
    }
  });

export const providerDomainObserveResponseSchema = z
  .object({
    schemaVersion: z.literal(2),
    observed: z.literal(true),
  })
  .strict();

export type ProviderConnectionConnectRequest = z.infer<typeof providerConnectionConnectRequestSchema>;
export type ProviderConnectionRotateRequest = z.infer<typeof providerConnectionRotateRequestSchema>;
export type ProviderConnectionRefreshRequest = z.infer<typeof providerConnectionRefreshRequestSchema>;
export type ProviderConnectionRevokeRequest = z.infer<typeof providerConnectionRevokeRequestSchema>;
export type ProviderDomainObserveRequest = z.infer<typeof providerDomainObserveRequestSchema>;
export type ProviderConnectionMutationResponse = z.infer<typeof providerConnectionMutationResponseSchema>;
export type ProviderConnectionRefreshResponse = z.infer<typeof providerConnectionRefreshResponseSchema>;
export type ProviderConnectionStatusResponse = z.infer<typeof providerConnectionStatusResponseSchema>;
export type ProviderDomainObserveResponse = z.infer<typeof providerDomainObserveResponseSchema>;
export type ProviderLaneState = ProviderConnectionStatusResponse["laneState"];
export type ProviderLastOperation = NonNullable<ProviderConnectionStatusResponse["lastOperation"]>;

/** Narrow V2 Provider connection & single-domain observation port (ADR-0036). */
export interface ProviderConnectionsPort {
  status(): Promise<ProviderConnectionStatusResponse>;
  connect(request: Omit<ProviderConnectionConnectRequest, "schemaVersion">): Promise<ProviderConnectionRecord>;
  rotate(request: Omit<ProviderConnectionRotateRequest, "schemaVersion">): Promise<ProviderConnectionRecord>;
  refresh(request?: Omit<ProviderConnectionRefreshRequest, "schemaVersion">): Promise<number>;
  revoke(request: Omit<ProviderConnectionRevokeRequest, "schemaVersion">): Promise<ProviderConnectionRecord>;
  observeDomain(request: Omit<ProviderDomainObserveRequest, "schemaVersion">): Promise<boolean>;
}

const errorCodeSet: ReadonlySet<string> = new Set(providerRuntimeErrorCodes);

/** Maps unknown rejected IPC payloads to closed Provider runtime error codes without echoing raw input. */
export function normalizeProviderRuntimeErrorCode(error: unknown): ProviderRuntimeErrorCode | null {
  if (typeof error === "string" && errorCodeSet.has(error)) {
    return error as ProviderRuntimeErrorCode;
  }
  if (error instanceof Error && errorCodeSet.has(error.message)) {
    return error.message as ProviderRuntimeErrorCode;
  }
  return null;
}

/** Fail-closed parser for `provider_connection_status` Host responses. */
export function parseProviderConnectionStatusResponse(wire: unknown): ProviderConnectionStatusResponse {
  const parsed = providerConnectionStatusResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid provider connection status response");
  return parsed.data;
}

/** Fail-closed parser for `provider_connection_{connect,rotate,revoke}` Host responses. */
export function parseProviderConnectionMutationResponse(wire: unknown): ProviderConnectionMutationResponse {
  const parsed = providerConnectionMutationResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid provider connection mutation response");
  return parsed.data;
}

/** Fail-closed parser for `provider_connection_refresh` Host responses. */
export function parseProviderConnectionRefreshResponse(wire: unknown): ProviderConnectionRefreshResponse {
  const parsed = providerConnectionRefreshResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid provider connection refresh response");
  return parsed.data;
}

/** Fail-closed parser for `provider_domain_observe` Host responses. */
export function parseProviderDomainObserveResponse(wire: unknown): ProviderDomainObserveResponse {
  const parsed = providerDomainObserveResponseSchema.safeParse(copyPlainData(wire));
  if (!parsed.success) throw new TypeError("invalid provider domain observe response");
  return parsed.data;
}

/** Helper to check whether a Provider connection advertises a given capability role. */
export function connectionHasRole(
  connection: Pick<ProviderConnectionRecord, "roles">,
  role: DomainProviderRole,
): boolean {
  return connection.roles.includes(role);
}

export type ProviderPlatformNameLookup = Readonly<Record<LaunchPlatformKind, string>>;
