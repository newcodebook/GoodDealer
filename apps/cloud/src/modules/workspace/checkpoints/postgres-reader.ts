import { createHash, randomUUID } from "node:crypto";
import {
  MAX_MUTATIONS_PER_PAGE,
  WORKSPACE_SYNC_MUTATION_SCHEMA_VERSION,
  WORKSPACE_SYNC_SCHEMA_VERSION,
  checkpointDescriptorSchema,
  computeWorkspaceCheckpointEntityDigests,
  encodeCheckpointEntityDigestsInput,
  encodeMutationPageDigestInput,
  encodeRebootstrapPlanDigestInput,
  rebootstrapPlanSchema,
  type CheckpointDescriptor,
  type RebootstrapPlan,
} from "@gooddealer/protocol/workspace";

import { TenantTransactionRunner } from "../../../db/index";
import type { WorkspaceTenantScope } from "../tenant-scope";
import type { CheckpointPortfolioSnapshotPort } from "./postgres-ports";
import { PostgresCheckpointRepository, type PersistentCheckpoint } from "./postgres-repository";
import { PostgresWorkspaceMutationRepository } from "../mutations/postgres-repository";
import { PostgresWorkspaceRevisionRepository } from "../revisions/postgres-repository";

export interface WorkspaceCheckpointReaderPort {
  readLatestAvailable(scope: WorkspaceTenantScope): Promise<CheckpointDescriptor | null>;
  readRebootstrapPlan?(
    scope: WorkspaceTenantScope,
    options?: { readonly consumerId?: string },
  ): Promise<RebootstrapPlan | null>;
  verifyAvailableCheckpoint?(
    scope: WorkspaceTenantScope,
    input: {
      readonly checkpointId: string;
      readonly checkpointDigest: string;
      readonly baselineServerRevision: number;
    },
  ): Promise<{ readonly valid: true } | { readonly valid: false; readonly reason: "tenant_unresolved" | "rebootstrap_required" }>;
  releaseRecoveryPin?(scope: WorkspaceTenantScope, consumerId: string): Promise<void>;
}

/** Checkpoint-owned, tenant-scoped read boundary for sync recovery hints. */
export class PostgresWorkspaceCheckpointReader implements WorkspaceCheckpointReaderPort {
  constructor(
    private readonly transactions: TenantTransactionRunner,
    private readonly checkpoints = new PostgresCheckpointRepository(),
    private readonly mutations = new PostgresWorkspaceMutationRepository(),
    private readonly revisions = new PostgresWorkspaceRevisionRepository(),
    private readonly portfolio?: CheckpointPortfolioSnapshotPort,
  ) {}

  async readLatestAvailable(scope: WorkspaceTenantScope): Promise<CheckpointDescriptor | null> {
    return this.transactions.withTenant(scope, async (transaction) =>
      (await this.checkpoints.readLatestAvailable(transaction))?.descriptor ?? null,
      { readOnly: true },
    );
  }

  async readRebootstrapPlan(
    scope: WorkspaceTenantScope,
    options?: { readonly consumerId?: string },
  ): Promise<RebootstrapPlan | null> {
    return this.transactions.withTenant(scope, async (transaction) => {
      let head = await this.revisions.read(transaction);
      if (head === null) return null;
      let checkpoint = await this.findUsableCheckpoint(transaction, head.workspaceSchemaVersion, head.serverRevision);
      if (checkpoint === null) {
        if (this.portfolio === undefined) return null;
        head = await this.revisions.lock(transaction);
        if (head === null) return null;
        checkpoint = await this.findUsableCheckpoint(transaction, head.workspaceSchemaVersion, head.serverRevision);
        if (checkpoint === null) {
          const state = await this.portfolio.captureCheckpointState(transaction);
          if (state.tombstones.some((row) => row.deletedServerRevision > head!.serverRevision)) {
            throw new TypeError("rebootstrap checkpoint capture exceeds head");
          }
          const manifest = await computeWorkspaceCheckpointEntityDigests(state, sha256Bytes);
          const descriptor = checkpointDescriptorSchema.parse({
            schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION,
            checkpointId: `rebootstrap-${randomUUID()}`,
            workspaceId: scope.workspaceId,
            workspaceSchemaVersion: head.workspaceSchemaVersion,
            throughServerRevision: head.serverRevision,
            checkpointDigest: digest(encodeCheckpointEntityDigestsInput(manifest)),
          });
          let building = await this.checkpoints.createBuilding(transaction, descriptor, state, manifest);
          const persistedState = await this.checkpoints.readState(transaction, building.descriptor.checkpointId);
          const persistedDigests = await this.checkpoints.readEntityDigests(transaction, building.descriptor.checkpointId);
          const recomputed = await computeWorkspaceCheckpointEntityDigests(persistedState, sha256Bytes);
          if (
            JSON.stringify(persistedDigests) !== JSON.stringify(recomputed) ||
            digest(encodeCheckpointEntityDigestsInput(recomputed)) !== building.descriptor.checkpointDigest
          ) {
            throw new TypeError("persisted rebootstrap checkpoint verification failed");
          }
          if (building.status === "building") building = await this.checkpoints.markVerified(transaction, building);
          if (building.status === "verified") building = await this.checkpoints.publish(transaction, building);
          if (building.status !== "available") throw new TypeError("rebootstrap checkpoint is not available");
          checkpoint = building;
        }
      }
      if (options?.consumerId !== undefined) {
        const prefix = recoveryPinPrefix(options.consumerId);
        await this.checkpoints.releaseRecoveryPinsByPrefix(transaction, prefix);
        const expiresAtResult = await transaction.query<{ expires_at: Date }>(
          "SELECT transaction_timestamp() + interval '10 minutes' AS expires_at",
        );
        const expiresAt = expiresAtResult.rows[0]?.expires_at;
        if (!(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime())) {
          throw new TypeError("recovery checkpoint pin expiry is invalid");
        }
        await this.checkpoints.pin(transaction, {
          checkpointId: checkpoint.descriptor.checkpointId,
          throughServerRevision: checkpoint.descriptor.throughServerRevision,
          checkpointDigest: checkpoint.descriptor.checkpointDigest,
          consumerKind: "recovery",
          consumerId: `${prefix}${randomUUID()}`,
          expiresAt: expiresAt.toISOString().replace(/\.\d{3}Z$/u, "Z"),
        });
      }
      const from = checkpoint.descriptor.throughServerRevision;
      const through = head.serverRevision;
      const snapshot = await this.checkpoints.readState(transaction, checkpoint.descriptor.checkpointId);
      const mutations = await this.mutations.readRange(transaction, from, through);
      if (mutations.length !== through - from) throw new TypeError("rebootstrap mutation range is incomplete");
      const pages = [];
      for (let offset = 0; offset < mutations.length; offset += MAX_MUTATIONS_PER_PAGE) {
        const pageMutations = mutations.slice(offset, offset + MAX_MUTATIONS_PER_PAGE);
        const pageFrom = from + offset;
        const returnedThrough = pageFrom + pageMutations.length;
        const draft = {
          schemaVersion: WORKSPACE_SYNC_MUTATION_SCHEMA_VERSION,
          workspaceId: scope.workspaceId,
          fromServerRevisionExclusive: pageFrom,
          throughServerRevisionInclusive: through,
          mutations: pageMutations,
          returnedThroughServerRevision: returnedThrough,
          nextCursor: returnedThrough === through ? null : `rebootstrap_${returnedThrough}`,
          pageDigest: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        };
        pages.push({ ...draft, pageDigest: digest(encodeMutationPageDigestInput(draft)) });
      }
      const unsigned = {
        schemaVersion: WORKSPACE_SYNC_SCHEMA_VERSION,
        checkpoint: checkpoint.descriptor,
        snapshot,
        requiredMutationRange: { fromServerRevisionExclusive: from, throughServerRevisionInclusive: through },
        mutations: pages,
        pinnedHeadRevision: through,
        pinnedHeadDigest: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      };
      return rebootstrapPlanSchema.parse({
        ...unsigned,
        pinnedHeadDigest: digest(encodeRebootstrapPlanDigestInput(unsigned)),
      });
    }, options?.consumerId === undefined && this.portfolio === undefined
      ? { readOnly: true, repeatableRead: true }
      : undefined);
  }

  async verifyAvailableCheckpoint(
    scope: WorkspaceTenantScope,
    input: {
      readonly checkpointId: string;
      readonly checkpointDigest: string;
      readonly baselineServerRevision: number;
    },
  ): Promise<{ readonly valid: true } | { readonly valid: false; readonly reason: "tenant_unresolved" | "rebootstrap_required" }> {
    return this.transactions.withTenant(scope, async (transaction) => {
      const head = await this.revisions.read(transaction);
      if (head === null) return { valid: false, reason: "tenant_unresolved" } as const;
      const checkpoint = await this.checkpoints.read(transaction, input.checkpointId);
      if (
        checkpoint === null ||
        checkpoint.status !== "available" ||
        checkpoint.descriptor.checkpointDigest !== input.checkpointDigest ||
        checkpoint.descriptor.workspaceSchemaVersion !== head.workspaceSchemaVersion ||
        checkpoint.descriptor.throughServerRevision > input.baselineServerRevision ||
        input.baselineServerRevision > head.serverRevision ||
        input.baselineServerRevision < head.compactedThroughServerRevision ||
        !(await this.mutations.hasCompleteRange(
          transaction,
          checkpoint.descriptor.throughServerRevision,
          input.baselineServerRevision,
        ))
      ) {
        return { valid: false, reason: "rebootstrap_required" } as const;
      }
      return { valid: true } as const;
    }, { readOnly: true });
  }

  async releaseRecoveryPin(scope: WorkspaceTenantScope, consumerId: string): Promise<void> {
    await this.transactions.withTenant(scope, async (transaction) => {
      await this.checkpoints.releaseRecoveryPinsByPrefix(transaction, recoveryPinPrefix(consumerId));
    });
  }

  async #hasUsableRange(
    transaction: Parameters<PostgresWorkspaceMutationRepository["hasCompleteRange"]>[0],
    checkpoint: PersistentCheckpoint | null,
    workspaceSchemaVersion: number,
    serverRevision: number,
  ): Promise<PersistentCheckpoint | null> {
    if (
      checkpoint === null ||
      checkpoint.descriptor.workspaceSchemaVersion !== workspaceSchemaVersion ||
      checkpoint.descriptor.throughServerRevision > serverRevision
    ) {
      return null;
    }
    const complete = await this.mutations.hasCompleteRange(
      transaction,
      checkpoint.descriptor.throughServerRevision,
      serverRevision,
    );
    return complete ? checkpoint : null;
  }

  private async findUsableCheckpoint(
    transaction: Parameters<PostgresWorkspaceMutationRepository["hasCompleteRange"]>[0],
    workspaceSchemaVersion: number,
    serverRevision: number,
  ): Promise<PersistentCheckpoint | null> {
    const checkpoint = await this.checkpoints.readLatestAvailable(transaction);
    return this.#hasUsableRange(transaction, checkpoint, workspaceSchemaVersion, serverRevision);
  }
}

function recoveryPinPrefix(deviceId: string): string {
  const hash = createHash("sha256").update(deviceId, "utf8").digest("hex").slice(0, 32);
  return `recovery:${hash}:`;
}

async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  return createHash("sha256").update(bytes).digest();
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("base64url");
}
