import {
  deviceAuditIngestRequestSchema,
  encodeDeviceAuditEventHashInput,
  encodeDeviceAuditEventSignatureTranscript,
  encodeDrainStreamEnvelope,
  encodeWorkspaceDeviceAuditChainDomain,
  executionEvidenceIngestResponseSchema,
  executionEvidenceReceiptsRequestSchema,
  executionEvidenceReceiptsResponseSchema,
  expectedRoleForProviderAction,
  providerActionApprovalAuditPayloadSchema,
  providerActionAuditPayloadSchema,
  providerActionClaimPayloadSchema,
  type DeviceAuditEvent,
  type ExecutionEvidenceIngestResponse,
  type ExecutionEvidenceQuarantineReason,
  type ExecutionEvidenceReceiptsResponse,
} from "@gooddealer/protocol/execution-events";
import type { DesktopCommercialCapability } from "@gooddealer/protocol/devices";
import { createHash, verify } from "node:crypto";

import type { AccountTransaction } from "../../db/index";
import type { PublicPrincipal } from "../../entrypoints/ports/public-session";
import type {
  ExecutionEvidenceAuthorityPort,
  ExecutionEvidenceSource,
  HistoricalExecutionContextPort,
} from "../devices/index";
import type { ExecutionFactEvidenceReadPort } from "../execution-ledger/index";

type WorkspaceAudit = DeviceAuditEvent & { scopeKind: "workspace" };

export interface DeviceAuditEvidenceReadPort {
  itemRefused(
    transaction: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
  ): Promise<boolean>;
  itemSatisfied(
    transaction: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
  ): Promise<boolean>;
  itemClaimed(
    transaction: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
  ): Promise<boolean>;
  approval(
    transaction: AccountTransaction,
    source: { workspaceId: string; sourceDeviceId: string; activeLeaseEpoch: number },
    approvedOperationId: string,
  ): Promise<WorkspaceAudit | null>;
  event(
    transaction: AccountTransaction,
    source: { workspaceId: string; sourceDeviceId: string; activeLeaseEpoch: number },
    eventId: string,
  ): Promise<WorkspaceAudit | null>;
}

/** Only accepted immutable records are visible through this owning-module port. */
export class PostgresDeviceAuditEvidenceReader implements DeviceAuditEvidenceReadPort {
  async itemRefused(
    tx: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
  ): Promise<boolean> {
    return this.itemStage(tx, source, operationId, operationItemId, "preflight_refused");
  }

  async itemSatisfied(
    tx: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
  ): Promise<boolean> {
    return this.itemStage(tx, source, operationId, operationItemId, "preflight_satisfied");
  }

  async itemClaimed(
    tx: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
  ): Promise<boolean> {
    return this.itemStage(tx, source, operationId, operationItemId, "dispatch_claimed");
  }

  private async itemStage(
    tx: AccountTransaction,
    source: { workspaceId: string },
    operationId: string,
    operationItemId: string,
    stage: "preflight_satisfied" | "dispatch_claimed" | "preflight_refused",
  ): Promise<boolean> {
    const result = await tx.query<{ present: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM workspace_device_audit_drain_records WHERE account_id=$1 AND workspace_id=$2
       AND quarantine_reason IS NULL AND signed_event->'payloadRedacted'->>'operationId'=$3
       AND signed_event->'payloadRedacted'->>'operationItemId'=$4 AND signed_event->'payloadRedacted'->>'stage'=$5) AS present`,
      [tx.accountId, source.workspaceId, operationId, operationItemId, stage],
    );
    return result.rows[0]?.present === true;
  }

  async approval(
    tx: AccountTransaction,
    source: { workspaceId: string; sourceDeviceId: string; activeLeaseEpoch: number },
    approvedOperationId: string,
  ) {
    const rows = await tx.query(
      `SELECT signed_event FROM workspace_device_audit_drain_records WHERE account_id=$1 AND workspace_id=$2 AND source_device_id=$3 AND active_lease_epoch=$4 AND signed_event->'payloadRedacted'->>'stage'='approved' AND signed_event->'payloadRedacted'->>'approvedOperationId'=$5 AND quarantine_reason IS NULL`,
      [tx.accountId, source.workspaceId, source.sourceDeviceId, source.activeLeaseEpoch, approvedOperationId],
    );
    return readEvent(rows.rows);
  }

  async event(
    tx: AccountTransaction,
    source: { workspaceId: string; sourceDeviceId: string; activeLeaseEpoch: number },
    eventId: string,
  ) {
    const rows = await tx.query(
      `SELECT signed_event FROM workspace_device_audit_drain_records WHERE account_id=$1 AND workspace_id=$2 AND source_device_id=$3 AND active_lease_epoch=$4 AND event_id=$5 AND quarantine_reason IS NULL`,
      [tx.accountId, source.workspaceId, source.sourceDeviceId, source.activeLeaseEpoch, eventId],
    );
    return readEvent(rows.rows);
  }
}

function readEvent(rows: readonly unknown[]): WorkspaceAudit | null {
  if (rows.length !== 1 || typeof rows[0] !== "object" || rows[0] === null || !("signed_event" in rows[0])) {
    return null;
  }
  const parsed = deviceAuditIngestRequestSchema.safeParse({ schemaVersion: 1, event: rows[0].signed_event });
  return parsed.success && parsed.data.event.scopeKind === "workspace" ? parsed.data.event : null;
}

export class PostgresDeviceAuditEvidenceService {
  private readonly audits = new PostgresDeviceAuditEvidenceReader();
  constructor(
    private readonly authority: ExecutionEvidenceAuthorityPort,
    private readonly contexts: HistoricalExecutionContextPort,
    private readonly facts: ExecutionFactEvidenceReadPort,
  ) {}

  async ingest(value: unknown, principal: PublicPrincipal): Promise<ExecutionEvidenceIngestResponse | null> {
    const { event } = deviceAuditIngestRequestSchema.parse(value);
    if (event.scopeKind !== "workspace") return null;
    return this.authority.withActiveSource(principal, async (source) => {
      if (
        event.accountId !== source.transaction.accountId ||
        event.workspaceId !== source.workspaceId ||
        event.sourceDeviceId !== source.sourceDeviceId
      ) {
        return null;
      }
      const result = await this.adjudicate(source, event);
      const row = await source.transaction.query<{ response: unknown }>(
        "SELECT public.audit_execution_evidence_append($1::jsonb,$2::bytea,$3::text,$4::boolean,$5::text) AS response",
        [
          event,
          Buffer.from(encodeDrainStreamEnvelope("device_audit", event)),
          result.reason,
          result.signatureVerified,
          result.pending,
        ],
      );
      return executionEvidenceIngestResponseSchema.parse(row.rows[0]?.response);
    });
  }

  async receipts(
    value: unknown,
    principal: PublicPrincipal,
  ): Promise<ExecutionEvidenceReceiptsResponse | null> {
    const request = executionEvidenceReceiptsRequestSchema.parse(value);
    return this.authority.withActiveSource(principal, async (source) => {
      const results = [];
      for (const query of request.entries) {
        const rows = await source.transaction.query<{ receipt: unknown }>(
          "SELECT public.audit_execution_evidence_receipt($1,$2,$3,$4) AS receipt",
          [
            query.activeLeaseEpoch,
            query.sequence,
            query.eventId,
            Buffer.from(query.envelopeDigest, "base64url"),
          ],
        );
        results.push({ query, receipt: rows.rows[0]?.receipt ?? null });
      }
      return executionEvidenceReceiptsResponseSchema.parse({ schemaVersion: 1, results });
    });
  }

  private async adjudicate(
    source: ExecutionEvidenceSource,
    event: WorkspaceAudit,
  ): Promise<{
    reason: ExecutionEvidenceQuarantineReason | null;
    signatureVerified: boolean;
    pending: string | null;
  }> {
    const payload = providerActionAuditPayloadSchema.parse(event.payloadRedacted);
    const requiredCapabilities: readonly DesktopCommercialCapability[] =
      payload.stage === "approved" ? payload.requiredCapabilities : [payload.capability];

    let verifiedKey: ReturnType<typeof Object> | null = null;
    let firstAuthFailure: ExecutionEvidenceQuarantineReason | null = null;

    for (const requiredCapability of requiredCapabilities) {
      const context = await this.contexts.read(source.transaction, {
        requiredCapability,
        workspaceId: event.workspaceId,
        sourceDeviceId: event.sourceDeviceId,
        activeLeaseEpoch: event.activeLeaseEpoch,
        credentialEpoch: event.credentialEpoch,
        signingKeyId: event.signingKeyId,
        signingKeyVersion: event.signingKeyVersion,
        trustedTimeAnchorId: event.trustedTimeAnchorId,
        authorizationHash: event.authorizationContextHash,
        monotonicDeltaMs: event.monotonicDeltaMs,
        occurredAt: event.occurredAt,
      });
      if (!context.found) {
        const key = await this.contexts.readSourceSigningKeyForQuarantine(source.transaction, event);
        const signatureVerified =
          key !== null &&
          verify(
            null,
            encodeDeviceAuditEventSignatureTranscript(event),
            key,
            Buffer.from(event.deviceSignature, "base64url"),
          );
        return {
          reason: key !== null && !signatureVerified ? "signature" : context.reason,
          signatureVerified,
          pending: null,
        };
      }
      verifiedKey = context.devicePublicKey;
      if (firstAuthFailure === null && context.authorizationFailure !== null) {
        firstAuthFailure = context.authorizationFailure;
      }
    }

    const signed =
      verifiedKey !== null &&
      verify(
        null,
        encodeDeviceAuditEventSignatureTranscript(event),
        verifiedKey as Parameters<typeof verify>[2],
        Buffer.from(event.deviceSignature, "base64url"),
      );
    const verdict = (reason: ExecutionEvidenceQuarantineReason | null, pending: string | null = null) => ({
      reason,
      signatureVerified: signed,
      pending,
    });
    if (!signed) return verdict("signature");
    if (firstAuthFailure !== null) return verdict(firstAuthFailure);
    if (
      hash(encodeDeviceAuditEventHashInput(event)) !== event.eventHash ||
      hash(
        encodeWorkspaceDeviceAuditChainDomain({
          workspaceId: event.workspaceId,
          sourceDeviceId: event.sourceDeviceId,
          activeLeaseEpoch: event.activeLeaseEpoch,
        }),
      ) !== event.chainId
    ) {
      return verdict("audit_chain");
    }

    if (payload.stage === "approved") {
      return verdict(
        event.actorKind === "user" &&
          event.eventType === "approved_operation_execution" &&
          event.targetType === "provider_action_approval" &&
          event.targetRef === payload.approvedOperationId
          ? null
          : "authorization",
      );
    }

    if (
      event.actorKind !== "device_service" ||
      event.targetType !== "provider_action_attempt" ||
      event.targetRef !== payload.attemptId ||
      event.eventType !== (payload.stage === "dispatch_claimed" ? "approved_operation_execution" : "runtime_security_lifecycle")
    ) {
      return verdict("authorization");
    }

    if (payload.stage === "reconciled") {
      if (payload.originalActiveLeaseEpoch > event.activeLeaseEpoch) return verdict("authorization");
      const prior = await this.facts.event(
        source.transaction,
        {
          workspaceId: event.workspaceId,
          sourceDeviceId: payload.originalSourceDeviceId,
          activeLeaseEpoch: payload.originalActiveLeaseEpoch,
        },
        payload.originalExecutionFactId,
      );
      if (prior === null) return verdict(null, "ORIGINAL_FACT_MISSING");
      const priorClaim = providerActionClaimPayloadSchema.safeParse(prior.payloadRedacted);
      const expectedClaimCap = `${payload.platform}:${expectedRoleForProviderAction(payload.actionKind)}:write`;
      return verdict(
        priorClaim.success &&
          prior.workspaceId === event.workspaceId &&
          prior.sourceDeviceId === payload.originalSourceDeviceId &&
          prior.activeLeaseEpoch === payload.originalActiveLeaseEpoch &&
          prior.executionFactId === payload.originalExecutionFactId &&
          prior.eventType === "provider_action_dispatch_claimed" &&
          prior.operationId === payload.operationId &&
          prior.operationItemId === payload.operationItemId &&
          prior.attemptId === payload.attemptId &&
          prior.occurredAt <= event.occurredAt &&
          priorClaim.data.platform === payload.platform &&
          priorClaim.data.actionKind === payload.actionKind &&
          priorClaim.data.capability === expectedClaimCap &&
          hash(encodeDrainStreamEnvelope("execution_fact", prior)) === payload.originalExecutionFactDigest
          ? null
          : "authorization",
      );
    }

    const approved = await this.audits.approval(source.transaction, event, payload.approvedOperationId);
    if (approved === null) return verdict(null, "APPROVAL_AUDIT_MISSING");
    const batch = providerActionApprovalAuditPayloadSchema.safeParse(approved.payloadRedacted);
    if (
      !batch.success ||
      !batch.data.requiredCapabilities.includes(payload.capability) ||
      batch.data.operationId !== payload.operationId ||
      batch.data.planHash !== payload.planHash ||
      approved.occurredAt > event.occurredAt ||
      approved.credentialEpoch !== event.credentialEpoch ||
      approved.signingKeyId !== event.signingKeyId ||
      approved.signingKeyVersion !== event.signingKeyVersion
    ) {
      return verdict("authorization");
    }

    const conflict =
      (await this.audits.itemClaimed(source.transaction, event, payload.operationId, payload.operationItemId)) ||
      (await this.audits.itemRefused(source.transaction, event, payload.operationId, payload.operationItemId)) ||
      (await this.audits.itemSatisfied(source.transaction, event, payload.operationId, payload.operationItemId)) ||
      (await this.facts.itemClaimed(source.transaction, event, payload.operationId, payload.operationItemId));

    return verdict(conflict ? "authorization" : null);
  }
}

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("base64url");
}
