import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  DEVICE_AUDIT_CHAIN_GENESIS_DIGEST,
  deviceAuditEventSchema,
  encodeDeviceAuditEventHashInput,
  encodeDeviceAuditEventSignatureTranscript,
  encodeDrainStreamEnvelope,
  encodeExecutionFactSignatureTranscript,
  encodeProviderActionItemApprovalEnvelope,
  encodeProviderActionItemApprovalJson,
  encodeProviderActionItemApprovalSignatureTranscript,
  encodeProviderActionLocalDispatchKeyDigestInput,
  encodeProviderActionTargetSetDigestInput,
  encodeWorkspaceDeviceAuditChainDomain,
  executionFactSchema,
  providerActionApprovalAuditPayloadSchema,
  providerActionClaimAuditPayloadSchema,
  providerActionClaimPayloadSchema,
  providerActionItemApprovalSchema,
  providerActionPreflightRefusedAuditPayloadSchema,
  providerActionPreflightSatisfiedAuditPayloadSchema,
  providerActionReconciledAuditPayloadSchema,
  providerActionTargetSetSchema,
} from "../src/execution-events/index.ts";

const contextVector = JSON.parse(readFileSync(resolve("test-vectors/execution-context/valid.json"), "utf8"));
const c = contextVector.response.context;
const privateKey = createPrivateKey({
  format: "der",
  type: "pkcs8",
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 85)]),
});
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64url");
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const boundary = (delta: number) =>
  new Date(Math.ceil((Date.parse(c.serverObservedAt) + 1000 + delta) / 1000) * 1000)
    .toISOString()
    .replace(".000Z", "Z");
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const contextFields = {
  accountId: c.accountId,
  workspaceId: c.workspaceId,
  sourceDeviceId: c.deviceId,
  activeLeaseEpoch: c.activeLeaseEpoch,
  credentialEpoch: c.credentialEpoch,
  signingKeyId: c.signingKeyId,
  signingKeyVersion: c.signingKeyVersion,
  trustedTimeAnchorId: contextVector.trustedTimeAnchorId,
};

const commonAudit = {
  schemaVersion: 1,
  auditEventKind: "device",
  eventType: "approved_operation_execution",
  authorizationSource: "approved_operation",
  scopeKind: "workspace",
  ...contextFields,
  chainId: hash(
    encodeWorkspaceDeviceAuditChainDomain({
      workspaceId: c.workspaceId,
      sourceDeviceId: c.deviceId,
      activeLeaseEpoch: c.activeLeaseEpoch,
    }),
  ),
  signingKeyPurpose: "device_identity_audit",
  authorizationContextHash: c.authorizationGrantDigest,
  signatureTranscriptVersion: 1,
};

function signAudit(fields: Record<string, unknown>) {
  let event = deviceAuditEventSchema.parse({
    ...commonAudit,
    ...fields,
    eventHash: Buffer.alloc(32).toString("base64url"),
    deviceSignature: Buffer.alloc(64).toString("base64url"),
  });
  event = { ...event, eventHash: hash(encodeDeviceAuditEventHashInput(event)) };
  return {
    ...event,
    deviceSignature: sign(null, encodeDeviceAuditEventSignatureTranscript(event), privateKey).toString("base64url"),
  };
}

// 1. Primary marketplace reprice fixture
const connectionDigest = hash(Buffer.from("fixture-afternic-connection-1"));
const targetDigest = hash(Buffer.from("fixture-afternic-target-example.com"));
const termsDigest = hash(Buffer.from("fixture-afternic-reprice-2500-usd"));
const preflightObservationDigest = hash(Buffer.from("fixture-preflight-observation-1"));

const targetSet = providerActionTargetSetSchema.parse({
  schemaVersion: 2,
  planId: id(3),
  intentKind: "reprice_listings",
  items: [
    {
      operationItemId: id(4),
      platform: "afternic",
      capability: "afternic:marketplace:write",
      actionKind: "reprice_listing",
      connectionDigest,
      targetDigest,
      termsDigest,
      parentItemId: null,
      parentTermsDigest: null,
    },
  ],
});
const targetSetDigest = hash(encodeProviderActionTargetSetDigestInput(targetSet));
const planHash = hash(Buffer.from("fixture-frozen-plan-v2"));
const batch = {
  approvedOperationId: id(7),
  operationId: id(2),
  planId: id(3),
  planHash,
  targetCount: 1,
  targetSetDigest,
};

let approval = providerActionItemApprovalSchema.parse({
  schemaVersion: 2,
  typ: "gd.provider-action-approval.v2",
  aud: "gooddealer-cloud/execution-evidence",
  ...batch,
  operationItemId: id(4),
  platform: "afternic",
  capability: "afternic:marketplace:write",
  actionKind: "reprice_listing",
  connectionDigest,
  targetDigest,
  termsDigest,
  parentItemId: null,
  parentTermsDigest: null,
  ...contextFields,
  authorizationHash: c.authorizationGrantDigest,
  monotonicDeltaMs: 1000,
  approvedAt: boundary(1000),
  signatureTranscriptVersion: 1,
  deviceSignature: Buffer.alloc(64).toString("base64url"),
});
approval = {
  ...approval,
  deviceSignature: sign(
    null,
    encodeProviderActionItemApprovalSignatureTranscript(approval),
    privateKey,
  ).toString("base64url"),
};
const approvalDigest = hash(encodeProviderActionItemApprovalEnvelope(approval));

const approvalAudit = signAudit({
  auditEventId: id(8),
  actorKind: "user",
  targetType: "provider_action_approval",
  targetRef: batch.approvedOperationId,
  auditSequence: 1,
  previousHash: DEVICE_AUDIT_CHAIN_GENESIS_DIGEST,
  occurredAt: boundary(1000),
  monotonicDeltaMs: 1000,
  payloadRedacted: providerActionApprovalAuditPayloadSchema.parse({
    schemaVersion: 2,
    stage: "approved",
    intentKind: "reprice_listings",
    primaryPlatform: "afternic",
    requiredCapabilities: ["afternic:marketplace:write"],
    ...batch,
  }),
});

const claimAudit = signAudit({
  auditEventId: id(10),
  actorKind: "device_service",
  targetType: "provider_action_attempt",
  targetRef: id(5),
  auditSequence: 2,
  previousHash: approvalAudit.eventHash,
  occurredAt: boundary(2000),
  monotonicDeltaMs: 2000,
  payloadRedacted: providerActionClaimAuditPayloadSchema.parse({
    schemaVersion: 2,
    stage: "dispatch_claimed",
    platform: "afternic",
    capability: "afternic:marketplace:write",
    actionKind: "reprice_listing",
    approvedOperationId: id(7),
    operationId: id(2),
    operationItemId: id(4),
    attemptId: id(5),
    attemptNo: 1,
    planHash,
    connectionDigest,
    targetDigest,
    termsDigest,
    approvalEnvelopeDigest: approvalDigest,
    preflightObservationDigest,
  }),
});

const dispatchKey = {
  schemaVersion: 2 as const,
  operationId: id(2),
  operationItemId: id(4),
  attemptNo: 1 as const,
  localOperationKey: id(3),
};

let fact = executionFactSchema.parse({
  schemaVersion: 1,
  executionFactId: id(9),
  operationId: id(2),
  operationItemId: id(4),
  workflowNodeId: id(6),
  attemptId: id(5),
  attemptNo: 1,
  approvedOperationId: id(7),
  planHash,
  idempotencyKeyHash: hash(encodeProviderActionLocalDispatchKeyDigestInput(dispatchKey)),
  sourceDeviceId: c.deviceId,
  workspaceId: c.workspaceId,
  activeLeaseEpoch: c.activeLeaseEpoch,
  executionFactSequence: 1,
  eventType: "provider_action_dispatch_claimed",
  evidenceLevel: "durable_local_claim",
  occurredAt: boundary(2000),
  signingKeyId: c.signingKeyId,
  signingKeyVersion: c.signingKeyVersion,
  credentialEpoch: c.credentialEpoch,
  trustedTimeAnchorId: contextVector.trustedTimeAnchorId,
  monotonicDeltaMs: 2000,
  requestStartBoundary: boundary(2000),
  authorizationHash: c.authorizationGrantDigest,
  executionAuthorizationEvidence: {
    approvedOperationDigest: approvalDigest,
    approvedOperationEnvelope: Buffer.from(encodeProviderActionItemApprovalJson(approval)).toString("base64url"),
    signingKeyId: c.signingKeyId,
    signingKeyVersion: c.signingKeyVersion,
    credentialEpoch: c.credentialEpoch,
    signatureTranscriptVersion: 1,
  },
  signatureTranscriptVersion: 1,
  payloadRedacted: providerActionClaimPayloadSchema.parse({
    schemaVersion: 2,
    stage: "dispatch_claimed",
    platform: "afternic",
    capability: "afternic:marketplace:write",
    actionKind: "reprice_listing",
    dispatchSemantics: "local_claim_only",
    deduplicationScope: "local_only",
    connectionDigest,
    targetDigest,
    termsDigest,
    approvalEnvelopeDigest: approvalDigest,
    preflightObservationDigest,
  }),
  auditEventRef: claimAudit.auditEventId,
  auditEventHash: claimAudit.eventHash,
  deviceSignature: Buffer.alloc(64).toString("base64url"),
});
fact = {
  ...fact,
  deviceSignature: sign(null, encodeExecutionFactSignatureTranscript(fact), privateKey).toString("base64url"),
};

const preflightRefusedAudit = signAudit({
  auditEventId: id(11),
  eventType: "runtime_security_lifecycle",
  authorizationSource: "runtime_security_context",
  actorKind: "device_service",
  targetType: "provider_action_attempt",
  targetRef: id(12),
  auditSequence: 3,
  previousHash: claimAudit.eventHash,
  occurredAt: boundary(3000),
  monotonicDeltaMs: 3000,
  payloadRedacted: providerActionPreflightRefusedAuditPayloadSchema.parse({
    schemaVersion: 2,
    stage: "preflight_refused",
    platform: "afternic",
    capability: "afternic:marketplace:write",
    actionKind: "reprice_listing",
    approvedOperationId: id(7),
    operationId: id(2),
    operationItemId: id(13),
    attemptId: id(12),
    planHash,
    connectionDigest,
    targetDigest,
    termsDigest,
    approvalEnvelopeDigest: approvalDigest,
    reason: "precondition_changed",
  }),
});

const preflightSatisfiedAudit = signAudit({
  auditEventId: id(15),
  eventType: "runtime_security_lifecycle",
  authorizationSource: "runtime_security_context",
  actorKind: "device_service",
  targetType: "provider_action_attempt",
  targetRef: id(16),
  auditSequence: 4,
  previousHash: preflightRefusedAudit.eventHash,
  occurredAt: boundary(3500),
  monotonicDeltaMs: 3500,
  payloadRedacted: providerActionPreflightSatisfiedAuditPayloadSchema.parse({
    schemaVersion: 2,
    stage: "preflight_satisfied",
    platform: "afternic",
    capability: "afternic:marketplace:write",
    actionKind: "reprice_listing",
    approvedOperationId: id(7),
    operationId: id(2),
    operationItemId: id(17),
    attemptId: id(16),
    planHash,
    connectionDigest,
    targetDigest,
    termsDigest,
    approvalEnvelopeDigest: approvalDigest,
  }),
});

const reconciledAudit = signAudit({
  auditEventId: id(14),
  eventType: "runtime_security_lifecycle",
  authorizationSource: "runtime_security_context",
  actorKind: "device_service",
  targetType: "provider_action_attempt",
  targetRef: id(5),
  auditSequence: 5,
  previousHash: preflightSatisfiedAudit.eventHash,
  occurredAt: boundary(4000),
  monotonicDeltaMs: 4000,
  payloadRedacted: providerActionReconciledAuditPayloadSchema.parse({
    schemaVersion: 2,
    stage: "reconciled",
    platform: "afternic",
    capability: "afternic:marketplace:observe",
    actionKind: "reprice_listing",
    operationId: id(2),
    operationItemId: id(4),
    attemptId: id(5),
    originalExecutionFactId: fact.executionFactId,
    originalExecutionFactDigest: hash(encodeDrainStreamEnvelope("execution_fact", fact)),
    originalSourceDeviceId: c.deviceId,
    originalActiveLeaseEpoch: c.activeLeaseEpoch,
    outcome: "matched",
    reason: null,
  }),
});

// 2. Heterogeneous composite DNS switch fixture (Cloudflare zone provision -> Spaceship registrar NS update)
const cfConnDigest = hash(Buffer.from("fixture-cloudflare-conn"));
const cfTargetDigest = hash(Buffer.from("fixture-cloudflare-target-biteyou.com"));
const cfTermsDigest = hash(Buffer.from("fixture-cloudflare-zone-provision"));
const ssConnDigest = hash(Buffer.from("fixture-spaceship-conn"));
const ssTargetDigest = hash(Buffer.from("fixture-spaceship-target-biteyou.com"));
const ssTermsDigest = hash(Buffer.from("fixture-spaceship-ns-update"));
const step1ItemId = id(101);
const step2ItemId = id(102);

const dnsTargetSet = providerActionTargetSetSchema.parse({
  schemaVersion: 2,
  planId: id(103),
  intentKind: "switch_dns_provider",
  items: [
    {
      operationItemId: step1ItemId,
      platform: "cloudflare",
      capability: "cloudflare:dns:write",
      actionKind: "dns_zone_provision",
      connectionDigest: cfConnDigest,
      targetDigest: cfTargetDigest,
      termsDigest: cfTermsDigest,
      parentItemId: null,
      parentTermsDigest: null,
    },
    {
      operationItemId: step2ItemId,
      platform: "spaceship",
      capability: "spaceship:registrar:write",
      actionKind: "registrar_nameserver_update",
      connectionDigest: ssConnDigest,
      targetDigest: ssTargetDigest,
      termsDigest: ssTermsDigest,
      parentItemId: step1ItemId,
      parentTermsDigest: cfTermsDigest,
    },
  ],
});

const dnsBatch = {
  approvedOperationId: id(107),
  operationId: id(102),
  planId: id(103),
  planHash: hash(Buffer.from("fixture-dns-switch-plan")),
  targetCount: 2,
  targetSetDigest: hash(encodeProviderActionTargetSetDigestInput(dnsTargetSet)),
};

function signItemApproval(item: (typeof dnsTargetSet.items)[number]) {
  let itemApproval = providerActionItemApprovalSchema.parse({
    schemaVersion: 2,
    typ: "gd.provider-action-approval.v2",
    aud: "gooddealer-cloud/execution-evidence",
    ...dnsBatch,
    ...item,
    ...contextFields,
    authorizationHash: c.authorizationGrantDigest,
    monotonicDeltaMs: 1000,
    approvedAt: boundary(1000),
    signatureTranscriptVersion: 1,
    deviceSignature: Buffer.alloc(64).toString("base64url"),
  });
  itemApproval = {
    ...itemApproval,
    deviceSignature: sign(
      null,
      encodeProviderActionItemApprovalSignatureTranscript(itemApproval),
      privateKey,
    ).toString("base64url"),
  };
  return itemApproval;
}

const step1Approval = signItemApproval(dnsTargetSet.items[0]!);
const step2Approval = signItemApproval(dnsTargetSet.items[1]!);

// 3. Causal publish -> dynamic ownership challenge -> pre-approved DNS verification TXT fixture
const publishMarketConnDigest = hash(Buffer.from("fixture-spaceship-market-conn"));
const publishMarketTargetDigest = hash(Buffer.from("fixture-spaceship-target-biteyou.com"));
const publishMarketTermsDigest = hash(Buffer.from("fixture-spaceship-create-1888"));
const publishDnsConnDigest = hash(Buffer.from("fixture-cloudflare-dns-conn"));
const publishDnsTargetDigest = hash(Buffer.from("fixture-cloudflare-zone-biteyou.com"));
const publishDnsPreApprovedScopeDigest = hash(
  Buffer.from("fixture-preapproved-txt-scope:biteyou.com:cloudflare"),
);
const dynamicChallengeDigest = hash(
  Buffer.from("fixture-dynamic-spaceship-challenge-token-post-create"),
);
const publishStep1Id = id(201);
const publishStep2Id = id(202);
const publishTargetSet = providerActionTargetSetSchema.parse({
  schemaVersion: 2,
  planId: id(203),
  intentKind: "publish_listings",
  items: [
    {
      operationItemId: publishStep1Id,
      platform: "spaceship",
      capability: "spaceship:marketplace:write",
      actionKind: "create_listing",
      connectionDigest: publishMarketConnDigest,
      targetDigest: publishMarketTargetDigest,
      termsDigest: publishMarketTermsDigest,
      parentItemId: null,
      parentTermsDigest: null,
    },
    {
      operationItemId: publishStep2Id,
      platform: "cloudflare",
      capability: "cloudflare:dns:write",
      actionKind: "dns_verification_txt_publish",
      connectionDigest: publishDnsConnDigest,
      targetDigest: publishDnsTargetDigest,
      termsDigest: publishDnsPreApprovedScopeDigest,
      parentItemId: publishStep1Id,
      parentTermsDigest: publishMarketTermsDigest,
    },
  ],
});
const publishBatch = {
  approvedOperationId: id(207),
  operationId: id(202),
  planId: id(203),
  planHash: hash(Buffer.from("fixture-publish-with-dns-plan")),
  targetCount: 2,
  targetSetDigest: hash(encodeProviderActionTargetSetDigestInput(publishTargetSet)),
};
let publishDnsApproval = providerActionItemApprovalSchema.parse({
  schemaVersion: 2,
  typ: "gd.provider-action-approval.v2",
  aud: "gooddealer-cloud/execution-evidence",
  ...publishBatch,
  ...publishTargetSet.items[1]!,
  ...contextFields,
  authorizationHash: c.authorizationGrantDigest,
  monotonicDeltaMs: 1000,
  approvedAt: boundary(1000),
  signatureTranscriptVersion: 1,
  deviceSignature: Buffer.alloc(64).toString("base64url"),
});
publishDnsApproval = {
  ...publishDnsApproval,
  deviceSignature: sign(
    null,
    encodeProviderActionItemApprovalSignatureTranscript(publishDnsApproval),
    privateKey,
  ).toString("base64url"),
};
const publishDnsApprovalDigest = hash(encodeProviderActionItemApprovalEnvelope(publishDnsApproval));
const publishDnsClaimAuditPayload = providerActionClaimAuditPayloadSchema.parse({
  schemaVersion: 2,
  stage: "dispatch_claimed",
  platform: "cloudflare",
  capability: "cloudflare:dns:write",
  actionKind: "dns_verification_txt_publish",
  approvedOperationId: id(207),
  operationId: id(202),
  operationItemId: publishStep2Id,
  attemptId: id(205),
  attemptNo: 1,
  planHash: publishBatch.planHash,
  connectionDigest: publishDnsConnDigest,
  targetDigest: publishDnsTargetDigest,
  termsDigest: publishDnsPreApprovedScopeDigest,
  approvalEnvelopeDigest: publishDnsApprovalDigest,
  preflightObservationDigest: dynamicChallengeDigest,
});

const output = {
  schemaVersion: 2,
  generatedBy: "scripts/generate-provider-action-evidence-vectors.ts",
  devicePublicKey: createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64url"),
  contextResponse: contextVector.response,
  approval,
  targetSet,
  dispatchKey,
  approvalAudit,
  claimAudit,
  preflightRefusedAudit,
  preflightSatisfiedAudit,
  reconciledAudit,
  fact,
  approvalEnvelopeDigest: approvalDigest,
  deviceAuditGenesisDigest: DEVICE_AUDIT_CHAIN_GENESIS_DIGEST,
  bytes: {
    approvalTranscript: hex(encodeProviderActionItemApprovalSignatureTranscript(approval)),
    approvalEnvelope: hex(encodeProviderActionItemApprovalEnvelope(approval)),
    approvalJson: hex(encodeProviderActionItemApprovalJson(approval)),
    targetSet: hex(encodeProviderActionTargetSetDigestInput(targetSet)),
    dispatchKey: hex(encodeProviderActionLocalDispatchKeyDigestInput(dispatchKey)),
    approvalAuditHashInput: hex(encodeDeviceAuditEventHashInput(approvalAudit)),
    claimAuditHashInput: hex(encodeDeviceAuditEventHashInput(claimAudit)),
    preflightRefusedAuditHashInput: hex(encodeDeviceAuditEventHashInput(preflightRefusedAudit)),
    preflightRefusedAuditTranscript: hex(encodeDeviceAuditEventSignatureTranscript(preflightRefusedAudit)),
    preflightSatisfiedAuditHashInput: hex(encodeDeviceAuditEventHashInput(preflightSatisfiedAudit)),
    reconciledAuditHashInput: hex(encodeDeviceAuditEventHashInput(reconciledAudit)),
    reconciledAuditTranscript: hex(encodeDeviceAuditEventSignatureTranscript(reconciledAudit)),
    claimAuditEnvelope: hex(encodeDrainStreamEnvelope("device_audit", claimAudit)),
    executionFactEnvelope: hex(encodeDrainStreamEnvelope("execution_fact", fact)),
  },
  dnsSwitchComposite: {
    targetSet: dnsTargetSet,
    targetSetDigest: dnsBatch.targetSetDigest,
    step1Approval,
    step1ApprovalEnvelopeDigest: hash(encodeProviderActionItemApprovalEnvelope(step1Approval)),
    step2Approval,
    step2ApprovalEnvelopeDigest: hash(encodeProviderActionItemApprovalEnvelope(step2Approval)),
    approvalAuditPayload: providerActionApprovalAuditPayloadSchema.parse({
      schemaVersion: 2,
      stage: "approved",
      intentKind: "switch_dns_provider",
      primaryPlatform: "cloudflare",
      requiredCapabilities: ["cloudflare:dns:write", "spaceship:registrar:write"],
      ...dnsBatch,
    }),
  },
  publishWithDnsComposite: {
    targetSet: publishTargetSet,
    targetSetDigest: publishBatch.targetSetDigest,
    dnsApproval: publishDnsApproval,
    dnsApprovalEnvelopeDigest: publishDnsApprovalDigest,
    dnsClaimAuditPayload: publishDnsClaimAuditPayload,
  },
};

mkdirSync(resolve("test-vectors/provider-action-evidence"), { recursive: true });
writeFileSync(
  resolve("test-vectors/provider-action-evidence/valid.json"),
  `${JSON.stringify(output, null, 2)}\n`,
);
