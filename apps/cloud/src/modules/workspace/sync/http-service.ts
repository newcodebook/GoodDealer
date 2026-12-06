import {
  WORKSPACE_MUTATION_RECEIPT_READ_SCHEMA_VERSION,
  WORKSPACE_SYNC_SCHEMA_VERSION,
  workspaceCheckpointReadRequestSchema,
  workspaceMutationReceiptReadRequestSchema,
  workspaceMutationReceiptReadResponseSchema,
  type WorkspaceMutationReceiptReadResponse,
  workspaceRebootstrapRequestSchema,
  workspaceRebootstrapReopenRejectionCodeSchema,
  workspaceRebootstrapReopenRequestSchema,
  workspaceRebootstrapReopenResponseSchema,
  type WorkspaceRebootstrapReopenResponse,
  workspaceMutationPullRequestSchema,
  workspaceMutationPushRequestSchema,
  type WorkspaceMutationPullResponse,
  type WorkspaceMutationPushRejectionCode,
  type WorkspaceMutationPushResponse,
} from "@gooddealer/protocol/workspace";
import { randomUUID } from "node:crypto";

import type { PublicPrincipal } from "../../../entrypoints/ports/public-session";
import type { DesktopSyncAuthorityPort } from "../../devices/index";
import type { WorkspaceCheckpointReaderPort } from "../checkpoints/postgres-reader";
import type { DefaultWorkspaceTenantResolverPort } from "../default-workspace/index";
import type { MutationIngestRejectionCode } from "../mutations/index";
import { PostgresWorkspaceMutationIngest } from "../mutations/postgres-ingest-service";
import type { PostgresWorkspaceMutationReceiptReader } from "../mutations/postgres-receipt-reader";
import { PostgresReaderCursorService } from "../cursors/postgres-reader-cursor-service";
import type { WorkspaceTenantScope } from "../tenant-scope";

export interface WorkspaceSyncApplicationPort {
  push(value: unknown, principal: PublicPrincipal): Promise<WorkspaceMutationPushResponse>;
  pull(value: unknown, principal: PublicPrincipal): Promise<WorkspaceMutationPullResponse>;
  checkpoint(value: unknown, principal: PublicPrincipal): Promise<unknown>;
  rebootstrap?(value: unknown, principal: PublicPrincipal): Promise<unknown>;
  rebootstrapReopen?(value: unknown, principal: PublicPrincipal): Promise<WorkspaceRebootstrapReopenResponse>;
  /** Null when the session has no active device in a resolved workspace; the route then refuses. */
  receipts?(value: unknown, principal: PublicPrincipal): Promise<WorkspaceMutationReceiptReadResponse | null>;
}

/** Authenticated desktop data-plane adapter. All workspace and device selectors are server-derived. */
export class PostgresWorkspaceSyncApplication implements WorkspaceSyncApplicationPort {
  constructor(private readonly dependencies: {
    readonly authority: DesktopSyncAuthorityPort;
    readonly workspaces: DefaultWorkspaceTenantResolverPort;
    readonly mutations: Pick<PostgresWorkspaceMutationIngest, "ingest">;
    readonly readers: Pick<PostgresReaderCursorService, "open" | "pullV2">
      & Partial<Pick<PostgresReaderCursorService, "reopenRetiredForDevice">>;
    readonly checkpoints: WorkspaceCheckpointReaderPort;
    readonly receipts?: Pick<PostgresWorkspaceMutationReceiptReader, "readOwn">;
  }) {}

  async push(value: unknown, principal: PublicPrincipal): Promise<WorkspaceMutationPushResponse> {
    if (principal.clientKind !== "desktop") return rejectedPush("SYNC_AUTHORIZATION_REJECTED");
    const request = workspaceMutationPushRequestSchema.safeParse(value);
    if (!request.success) return rejectedPush("SYNC_INPUT_REJECTED");
    const context = await this.context(principal, "active");
    if (context === null || request.data.mutations.some((mutation) => mutation.sourceDeviceId !== context.deviceId)) {
      return rejectedPush("SYNC_AUTHORIZATION_REJECTED");
    }
    const result = await this.dependencies.mutations.ingest(context.scope, request.data);
    if (!result.accepted) return rejectedPush(mapPushCode(result.code));
    return {
      schemaVersion: 3,
      accepted: true,
      acknowledgements: result.assignments.map((assignment) => ({ ...assignment })),
      headServerRevision: result.headRevision,
    };
  }

  async pull(value: unknown, principal: PublicPrincipal): Promise<WorkspaceMutationPullResponse> {
    if (principal.clientKind !== "desktop") return rejectedPull("SYNC_AUTHORIZATION_REJECTED");
    const request = workspaceMutationPullRequestSchema.safeParse(value);
    if (!request.success) return rejectedPull("SYNC_INPUT_REJECTED");
    const context = await this.context(principal, "active_or_standby");
    if (context === null) return rejectedPull("SYNC_AUTHORIZATION_REJECTED");
    let result = await this.dependencies.readers.pullV2(context.scope, context.deviceId, request.data);
    if (!result.accepted && result.code === "READER_CURSOR_UNKNOWN") {
      if (request.data.cursor !== null || request.data.confirm !== null) {
        return rejectedPull("SYNC_CURSOR_CONFLICT");
      }
      const opened = await this.dependencies.readers.open(context.scope, {
        deviceId: context.deviceId,
        atRevision: request.data.afterServerRevision,
      });
      if (!opened.accepted) return this.pullRejection(context.scope, mapPullCode(opened.code));
      result = await this.dependencies.readers.pullV2(context.scope, context.deviceId, request.data);
    }
    if (!result.accepted) return this.pullRejection(context.scope, mapPullCode(result.code));
    return {
      schemaVersion: 3,
      accepted: true,
      page: result.page,
      confirmedThrough: result.confirmedThrough,
      pendingDelivery: result.pendingDelivery,
      confirmToken: result.confirmToken,
    };
  }

  async checkpoint(value: unknown, principal: PublicPrincipal): Promise<unknown> {
    if (principal.clientKind !== "desktop") return { schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION, checkpoint: null };
    workspaceCheckpointReadRequestSchema.parse(value);
    const context = await this.context(principal, "active_or_standby");
    if (context === null) return { schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION, checkpoint: null };
    return { schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION, checkpoint: await this.dependencies.checkpoints.readLatestAvailable(context.scope) };
  }

  async rebootstrap(value: unknown, principal: PublicPrincipal): Promise<unknown> {
    if (principal.clientKind !== "desktop") return null;
    workspaceRebootstrapRequestSchema.parse(value);
    const context = await this.context(principal, "active_or_standby");
    if (context === null) return null;
    return this.dependencies.checkpoints.readRebootstrapPlan?.(context.scope, { consumerId: context.deviceId }) ?? null;
  }

  async rebootstrapReopen(value: unknown, principal: PublicPrincipal): Promise<WorkspaceRebootstrapReopenResponse> {
    if (principal.clientKind !== "desktop") return rejectedRebootstrapReopen("SYNC_AUTHORIZATION_REJECTED");
    const request = workspaceRebootstrapReopenRequestSchema.safeParse(value);
    if (!request.success) return rejectedRebootstrapReopen("SYNC_INPUT_REJECTED");
    const context = await this.context(principal, "active_or_standby");
    if (context === null || this.dependencies.readers.reopenRetiredForDevice === undefined) {
      return rejectedRebootstrapReopen("SYNC_AUTHORIZATION_REJECTED");
    }
    if (this.dependencies.checkpoints.verifyAvailableCheckpoint !== undefined) {
      const verified = await this.dependencies.checkpoints.verifyAvailableCheckpoint(context.scope, {
        checkpointId: request.data.checkpointId,
        checkpointDigest: request.data.checkpointDigest,
        baselineServerRevision: request.data.baselineServerRevision,
      });
      if (!verified.valid) {
        return rejectedRebootstrapReopen(
          verified.reason === "tenant_unresolved" ? "SYNC_TENANT_UNRESOLVED" : "SYNC_REBOOTSTRAP_REQUIRED",
        );
      }
    }
    const reopened = await this.dependencies.readers.reopenRetiredForDevice(context.scope, {
      deviceId: context.deviceId,
      baselineServerRevision: request.data.baselineServerRevision,
    });
    if (!reopened.accepted) {
      return rejectedRebootstrapReopen(mapPullCode(reopened.code));
    }
    await this.dependencies.checkpoints.releaseRecoveryPin?.(context.scope, context.deviceId);
    return workspaceRebootstrapReopenResponseSchema.parse({
      schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION,
      accepted: true,
      baselineServerRevision: request.data.baselineServerRevision,
      cursorGeneration: reopened.cursor.generation,
    });
  }

  /**
   * ADR-0032 receipt verification. The device is the session's active device, so a device can read only its
   * own receipts; a request naming another device's mutation ids simply finds none of them.
   */
  async receipts(value: unknown, principal: PublicPrincipal): Promise<WorkspaceMutationReceiptReadResponse | null> {
    if (principal.clientKind !== "desktop" || this.dependencies.receipts === undefined) return null;
    const request = workspaceMutationReceiptReadRequestSchema.parse(value);
    const context = await this.context(principal, "active");
    if (context === null) return null;
    const receipts = await this.dependencies.receipts.readOwn(context.scope, context.deviceId, request.mutationIds);
    return workspaceMutationReceiptReadResponseSchema.parse({
      schemaVersion: WORKSPACE_MUTATION_RECEIPT_READ_SCHEMA_VERSION,
      receipts,
    });
  }

  private async context(principal: PublicPrincipal, role: "active" | "active_or_standby"): Promise<{ scope: WorkspaceTenantScope; deviceId: string } | null> {
    const scope = await this.dependencies.workspaces.resolve(principal);
    if (scope === null) return null;
    const device = await this.dependencies.authority.resolveSessionDevice(principal, scope.workspaceId);
    const deviceId = device !== null && (role === "active_or_standby" || device.role === "active") ? device.deviceId : null;
    return deviceId === null ? null : { scope, deviceId };
  }

  private async pullRejection(
    scope: WorkspaceTenantScope,
    code: Parameters<typeof rejectedPull>[0],
  ): Promise<WorkspaceMutationPullResponse> {
    const checkpoint = code === "SYNC_REBOOTSTRAP_REQUIRED"
      ? await this.dependencies.checkpoints.readLatestAvailable(scope)
      : null;
    return rejectedPull(code, checkpoint);
  }
}

function rejectedPush(code: WorkspaceMutationPushRejectionCode): WorkspaceMutationPushResponse {
  return { schemaVersion: 3, accepted: false, code, correlationId: `sync-${randomUUID()}` };
}

function rejectedPull(
  code: "SYNC_SCHEMA_UNSUPPORTED" | "SYNC_INPUT_REJECTED" | "SYNC_AUTHORIZATION_REJECTED" | "SYNC_TENANT_UNRESOLVED" | "SYNC_CURSOR_CONFLICT" | "SYNC_REBOOTSTRAP_REQUIRED" | "SYNC_STORAGE_REJECTED",
  checkpoint: Extract<WorkspaceMutationPullResponse, { accepted: false }>["checkpoint"] = null,
): WorkspaceMutationPullResponse {
  return { schemaVersion: 3, accepted: false, code, checkpoint, correlationId: `sync-${randomUUID()}` };
}

function rejectedRebootstrapReopen(
  code: Parameters<typeof rejectedPull>[0],
): WorkspaceRebootstrapReopenResponse {
  return workspaceRebootstrapReopenResponseSchema.parse({
    schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION,
    accepted: false,
    code: workspaceRebootstrapReopenRejectionCodeSchema.parse(code),
    correlationId: `sync-${randomUUID()}`,
  });
}

/**
 * Maps every ingest rejection exactly. Desktop retries only `SYNC_STORAGE_REJECTED`, so a code
 * belongs there only when a later identical push can succeed: a drain seal lifts, and a base ahead
 * of head or a workspace mismatch means Cloud state regressed or was mis-resolved, which must hold
 * the Outbox rather than end the user's edits. Conflicts with Cloud state never resolve by retry.
 */
function mapPushCode(code: MutationIngestRejectionCode): WorkspaceMutationPushRejectionCode {
  switch (code) {
    case "MUTATION_SCHEMA_VERSION_UNSUPPORTED":
      return "SYNC_SCHEMA_UNSUPPORTED";
    case "WORKSPACE_TENANT_UNRESOLVED":
      return "SYNC_TENANT_UNRESOLVED";
    case "MUTATION_ID_CONFLICT":
    case "MUTATION_SEQUENCE_CONFLICT":
      return "SYNC_IDEMPOTENCY_CONFLICT";
    case "MUTATION_MALFORMED":
    case "MUTATION_BATCH_UNORDERED":
      return "SYNC_INPUT_REJECTED";
    case "MUTATION_DEVICE_NOT_ACTIVE":
    case "MUTATION_EPOCH_STALE":
      return "SYNC_AUTHORIZATION_REJECTED";
    case "MUTATION_FIELD_STALE":
    case "MUTATION_ENTITY_UNKNOWN":
    case "MUTATION_GENERATION_MISMATCH":
      return "SYNC_MUTATION_CONFLICT";
    case "MUTATION_DRAIN_SEALED":
    case "MUTATION_BASE_REVISION_AHEAD":
    case "MUTATION_WORKSPACE_MISMATCH":
      return "SYNC_STORAGE_REJECTED";
    default: {
      const unreachable: never = code;
      return unreachable;
    }
  }
}

function mapPullCode(code: string): Parameters<typeof rejectedPull>[0] {
  if (code.includes("DEVICE_REMOVED")) return "SYNC_AUTHORIZATION_REJECTED";
  if (code.includes("COMPACTION") || code.includes("TTL") || code.includes("RETIRED")) return "SYNC_REBOOTSTRAP_REQUIRED";
  if (code.includes("CURSOR")) return "SYNC_CURSOR_CONFLICT";
  if (code.includes("TENANT")) return "SYNC_TENANT_UNRESOLVED";
  return "SYNC_STORAGE_REJECTED";
}
