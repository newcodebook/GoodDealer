//! Unified ADR-0036 Provider approval, dispatch-claim, preflight, and reconciliation evidence.
//! All signed transcripts and delivery source checks match `@gooddealer/protocol` v2 and Cloud
//! `audit` / `execution-ledger` procedures byte-for-byte.

use std::collections::BTreeSet;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::signature::{ED25519, UnparsedPublicKey};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{BusinessDatabaseError, append_frame, canonical_wire_value};
use crate::active_workspace::launch_platforms::LAUNCH_PLATFORMS as VALID_PLATFORMS;

type Result<T> = std::result::Result<T, BusinessDatabaseError>;

const MAX_SEQUENCE: u64 = 9_007_199_254_740_991;
const DRAIN_GENESIS: &[u8] = b"GOODDEALER-DRAIN-SHA256-V1";
const AUDIT_GENESIS: &[u8] = b"GOODDEALER-DEVICE-AUDIT-CHAIN-GENESIS-V1";
const TARGET_SET_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-TARGET-SET-V2";
const APPROVAL_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-APPROVAL-V2";
const APPROVAL_ENVELOPE_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-APPROVAL-ENVELOPE-V2";
const DISPATCH_KEY_DOMAIN: &str = "GOODDEALER-PROVIDER-ACTION-DISPATCH-KEY-V2";
const AUDIT_CHAIN_DOMAIN: &str = "GOODDEALER-DEVICE-AUDIT-CHAIN-V1";
const AUDIT_HASH_DOMAIN: &str = "GOODDEALER-DEVICE-AUDIT-EVENT-HASH-V1";
const AUDIT_DOMAIN: &str = "GOODDEALER-DEVICE-AUDIT-EVENT-V1";
const FACT_DOMAIN: &str = "GOODDEALER-EXECUTION-FACT-V1";
const CONNECTION_DIGEST_DOMAIN: &str = "GOODDEALER-PROVIDER-CONNECTION-V2";
const TARGET_DIGEST_DOMAIN: &str = "GOODDEALER-PROVIDER-TARGET-V2";
const TERMS_DIGEST_DOMAIN: &str = "GOODDEALER-PROVIDER-TERMS-V2";
const PREFLIGHT_DIGEST_DOMAIN: &str = "GOODDEALER-PROVIDER-PREFLIGHT-OBSERVATION-V2";

const VALID_INTENTS: [&str; 6] = [
    "publish_listings",
    "reprice_listings",
    "update_listing_terms",
    "delist_listings",
    "reactivate_ownership_review",
    "switch_dns_provider",
];

const VALID_REFUSAL_REASONS: [&str; 11] = [
    "precondition_changed",
    "connection_changed",
    "already_present",
    "already_absent",
    "listing_absent",
    "delegation_mismatch",
    "provider_state_blocked",
    "cooldown",
    "prior_outcome_unknown",
    "parent_step_failed",
    "official_api_absent",
];

#[derive(Clone)]
pub(crate) struct ExecutionEvidenceContext {
    pub(crate) account_id: String,
    pub(crate) workspace_id: String,
    pub(crate) source_device_id: String,
    pub(crate) active_lease_epoch: u64,
    pub(crate) credential_epoch: u64,
    pub(crate) signing_key_id: String,
    pub(crate) signing_key_version: u64,
    pub(crate) authorization_hash: String,
    pub(crate) trusted_time_anchor_id: String,
    pub(crate) monotonic_delta_ms: u64,
    pub(crate) occurred_at: String,
    pub(crate) source_installation_digest: String,
    pub(crate) public_key: [u8; 32],
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum EvidenceSignaturePurpose {
    ProviderActionApproval,
    DeviceAudit,
    ExecutionFact,
}

pub(crate) type EvidenceSigner<'a> =
    dyn FnMut(EvidenceSignaturePurpose, &[u8]) -> Result<[u8; 64]> + 'a;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderActionKind {
    CreateListing,
    RepriceListing,
    UpdateTerms,
    DelistListing,
    ReactivateOwnershipReview,
    DnsZoneProvision,
    DnsRecordImport,
    DnsVerificationTxtPublish,
    DnsZoneDelete,
    RegistrarNameserverUpdate,
}

impl ProviderActionKind {
    pub(crate) fn parse(raw: &str) -> Result<Self> {
        match raw {
            "create_listing" => Ok(Self::CreateListing),
            "reprice_listing" => Ok(Self::RepriceListing),
            "update_terms" => Ok(Self::UpdateTerms),
            "delist_listing" => Ok(Self::DelistListing),
            "reactivate_ownership_review" => Ok(Self::ReactivateOwnershipReview),
            "dns_zone_provision" => Ok(Self::DnsZoneProvision),
            "dns_record_import" => Ok(Self::DnsRecordImport),
            "dns_verification_txt_publish" => Ok(Self::DnsVerificationTxtPublish),
            "dns_zone_delete" => Ok(Self::DnsZoneDelete),
            "registrar_nameserver_update" => Ok(Self::RegistrarNameserverUpdate),
            _ => Err(rejected()),
        }
    }

    #[must_use]
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::CreateListing => "create_listing",
            Self::RepriceListing => "reprice_listing",
            Self::UpdateTerms => "update_terms",
            Self::DelistListing => "delist_listing",
            Self::ReactivateOwnershipReview => "reactivate_ownership_review",
            Self::DnsZoneProvision => "dns_zone_provision",
            Self::DnsRecordImport => "dns_record_import",
            Self::DnsVerificationTxtPublish => "dns_verification_txt_publish",
            Self::DnsZoneDelete => "dns_zone_delete",
            Self::RegistrarNameserverUpdate => "registrar_nameserver_update",
        }
    }

    #[must_use]
    pub(crate) const fn role(self) -> &'static str {
        match self {
            Self::CreateListing
            | Self::RepriceListing
            | Self::UpdateTerms
            | Self::DelistListing
            | Self::ReactivateOwnershipReview => "marketplace",
            Self::DnsZoneProvision
            | Self::DnsRecordImport
            | Self::DnsVerificationTxtPublish
            | Self::DnsZoneDelete => "dns",
            Self::RegistrarNameserverUpdate => "registrar",
        }
    }

    #[must_use]
    pub(crate) const fn is_delete_like(self) -> bool {
        matches!(self, Self::DelistListing | Self::DnsZoneDelete)
    }

    #[must_use]
    pub(crate) fn write_capability(self, platform: &str) -> String {
        format!("{platform}:{}:write", self.role())
    }

    #[must_use]
    pub(crate) fn observe_capability(self, platform: &str) -> String {
        format!("{platform}:{}:observe", self.role())
    }
}

pub(crate) struct ApprovalStepInput {
    pub(crate) item_id: String,
    pub(crate) attempt_id: String,
    pub(crate) platform: String,
    pub(crate) action_kind: ProviderActionKind,
    pub(crate) connection_digest: String,
    pub(crate) target_digest: String,
    pub(crate) terms_digest: String,
    pub(crate) parent_item_id: Option<String>,
    pub(crate) parent_terms_digest: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DispatchClaimReceipt {
    pub execution_fact_id: String,
    pub execution_fact_digest: String,
    pub attempt_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuditEmissionReceipt {
    pub audit_event_id: String,
    pub audit_event_hash: String,
    pub attempt_id: String,
}

#[derive(Clone)]
pub struct EvidenceReadFence {
    source: String,
    epoch: u64,
    generation: i64,
}

pub(crate) fn random_id() -> Result<String> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| BusinessDatabaseError::StorageRejected)?;
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    let hex = bytes.iter().fold(String::with_capacity(32), |mut out, b| {
        use std::fmt::Write as _;
        write!(out, "{b:02x}").expect("writing to String");
        out
    });
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

fn storage(_: rusqlite::Error) -> BusinessDatabaseError {
    BusinessDatabaseError::StorageRejected
}

pub(super) fn sql(value: u64) -> Result<i64> {
    i64::try_from(value).map_err(|_| rejected())
}

fn rejected() -> BusinessDatabaseError {
    BusinessDatabaseError::MutationStale
}

fn encoded(value: &Value) -> Result<String> {
    serde_json::to_string(value).map_err(|_| rejected())
}

pub(crate) fn base64url_digest(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(bytes))
}

pub(crate) fn evidence_transcript(domain: &str, value: &Value) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    append_frame(&mut bytes, b'd', domain.as_bytes());
    append_frame(&mut bytes, b'v', &canonical_wire_value(value)?);
    Ok(bytes)
}

pub(crate) fn domain_value_digest(domain: &str, value: &Value) -> Result<String> {
    Ok(base64url_digest(&evidence_transcript(domain, value)?))
}

pub(crate) fn connection_evidence_digest(
    workspace_id: &str,
    connection_id: &str,
    platform: &str,
) -> Result<String> {
    domain_value_digest(
        CONNECTION_DIGEST_DOMAIN,
        &json!({
            "schemaVersion": 2,
            "workspaceId": workspace_id,
            "connectionId": connection_id,
            "platform": platform,
        }),
    )
}

pub(crate) fn target_evidence_digest(
    entity_id: &str,
    platform: &str,
    role: &str,
) -> Result<String> {
    domain_value_digest(
        TARGET_DIGEST_DOMAIN,
        &json!({
            "schemaVersion": 2,
            "entityId": entity_id,
            "platform": platform,
            "role": role,
        }),
    )
}

pub(crate) fn terms_evidence_digest(terms: &Value) -> Result<String> {
    domain_value_digest(TERMS_DIGEST_DOMAIN, terms)
}

pub(crate) fn preflight_observation_evidence_digest(observation: &Value) -> Result<String> {
    domain_value_digest(PREFLIGHT_DIGEST_DOMAIN, observation)
}

pub(crate) fn hex_to_digest(value: &str) -> Result<String> {
    if value.len() != 64 {
        return Err(rejected());
    }
    let mut bytes = [0_u8; 32];
    for (index, pair) in value.as_bytes().as_chunks::<2>().0.iter().enumerate() {
        let nibble = |byte: u8| match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            _ => None,
        };
        bytes[index] =
            (nibble(pair[0]).ok_or_else(rejected)? << 4) | nibble(pair[1]).ok_or_else(rejected)?;
    }
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn is_valid_digest(value: &str) -> bool {
    URL_SAFE_NO_PAD
        .decode(value)
        .is_ok_and(|bytes| bytes.len() == 32 && URL_SAFE_NO_PAD.encode(bytes) == value)
}

fn is_valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

fn validate_context(context: &ExecutionEvidenceContext) -> Result<()> {
    if [
        context.active_lease_epoch,
        context.credential_epoch,
        context.signing_key_version,
    ]
    .iter()
    .any(|value| *value == 0 || *value > MAX_SEQUENCE)
        || context.monotonic_delta_ms > MAX_SEQUENCE
    {
        return Err(rejected());
    }
    for identifier in [
        &context.account_id,
        &context.workspace_id,
        &context.source_device_id,
        &context.signing_key_id,
    ] {
        if !is_valid_identifier(identifier) {
            return Err(rejected());
        }
    }
    for digest_value in [
        &context.authorization_hash,
        &context.trusted_time_anchor_id,
        &context.source_installation_digest,
    ] {
        if !is_valid_digest(digest_value) {
            return Err(rejected());
        }
    }
    super::validate_timestamp(Some(context.occurred_at.clone())).map_err(|_| rejected())?;
    Ok(())
}

pub(super) fn require_no_barrier(tx: &Connection, workspace: &str) -> Result<()> {
    let blocked: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM device_handoff_barriers WHERE workspace_id=?1)",
            [workspace],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if blocked {
        return Err(rejected());
    }
    Ok(())
}

struct StreamHead {
    sequence: i64,
    rolling: String,
    audit_hash: Option<String>,
}

fn open_stream_head(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    stream: &str,
) -> Result<StreamHead> {
    validate_context(context)?;
    require_no_barrier(tx, &context.workspace_id)?;
    let initial_audit_hash = (stream == "device_audit").then(|| base64url_digest(AUDIT_GENESIS));
    tx.execute(
        "INSERT OR IGNORE INTO execution_evidence_stream_heads
         (workspace_id,source_device_id,active_lease_epoch,stream,source_installation_digest,
          last_sequence,rolling_digest,audit_head_hash,producer_state)
         VALUES (?1,?2,?3,?4,?5,0,?6,?7,'open')",
        params![
            context.workspace_id,
            context.source_device_id,
            sql(context.active_lease_epoch)?,
            stream,
            context.source_installation_digest,
            base64url_digest(DRAIN_GENESIS),
            initial_audit_hash
        ],
    )
    .map_err(storage)?;
    let (sequence, rolling, audit_hash, origin, state): (
        i64,
        String,
        Option<String>,
        String,
        String,
    ) = tx
        .query_row(
            "SELECT last_sequence,rolling_digest,audit_head_hash,source_installation_digest,producer_state
             FROM execution_evidence_stream_heads
             WHERE workspace_id=?1 AND source_device_id=?2 AND active_lease_epoch=?3 AND stream=?4",
            params![
                context.workspace_id,
                context.source_device_id,
                sql(context.active_lease_epoch)?,
                stream
            ],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .map_err(storage)?;
    if state != "open"
        || origin != context.source_installation_digest
        || sequence >= 9_007_199_254_740_991
    {
        return Err(rejected());
    }
    Ok(StreamHead {
        sequence,
        rolling,
        audit_hash,
    })
}

fn advance_stream_head(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    stream: &str,
    old: &StreamHead,
    envelope: &[u8],
    audit_hash: Option<&str>,
) -> Result<()> {
    let mut bytes = URL_SAFE_NO_PAD
        .decode(&old.rolling)
        .map_err(|_| rejected())?;
    if bytes.len() != 32 {
        return Err(rejected());
    }
    bytes.extend(
        u32::try_from(envelope.len())
            .map_err(|_| rejected())?
            .to_be_bytes(),
    );
    bytes.extend(envelope);
    let changed = tx
        .execute(
            "UPDATE execution_evidence_stream_heads
             SET last_sequence=last_sequence+1,rolling_digest=?5,audit_head_hash=?6
             WHERE workspace_id=?1 AND source_device_id=?2 AND active_lease_epoch=?3
               AND stream=?4 AND last_sequence=?7 AND rolling_digest=?8
               AND producer_state='open' AND source_installation_digest=?9",
            params![
                context.workspace_id,
                context.source_device_id,
                sql(context.active_lease_epoch)?,
                stream,
                base64url_digest(&bytes),
                audit_hash,
                old.sequence,
                old.rolling,
                context.source_installation_digest
            ],
        )
        .map_err(storage)?;
    if changed != 1 {
        return Err(rejected());
    }
    Ok(())
}

pub(super) fn read_fence(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
) -> Result<EvidenceReadFence> {
    open_stream_head(tx, context, "device_audit")?;
    open_stream_head(tx, context, "execution_fact")?;
    let generation = tx
        .query_row(
            "SELECT admission_generation FROM execution_evidence_stream_heads
             WHERE workspace_id=?1 AND source_device_id=?2 AND active_lease_epoch=?3
               AND stream='device_audit'",
            params![
                context.workspace_id,
                context.source_device_id,
                sql(context.active_lease_epoch)?
            ],
            |row| row.get(0),
        )
        .map_err(storage)?;
    Ok(EvidenceReadFence {
        source: context.source_device_id.clone(),
        epoch: context.active_lease_epoch,
        generation,
    })
}

pub(super) fn check_read_fence(
    tx: &Connection,
    workspace: &str,
    fence: &EvidenceReadFence,
) -> Result<()> {
    require_no_barrier(tx, workspace)?;
    let valid: bool = tx
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM execution_evidence_stream_heads
               WHERE workspace_id=?1 AND source_device_id=?2 AND active_lease_epoch=?3
                 AND stream='device_audit' AND producer_state='open' AND admission_generation=?4
             )",
            params![workspace, fence.source, sql(fence.epoch)?, fence.generation],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if !valid {
        return Err(rejected());
    }
    Ok(())
}

fn sign_envelope(
    value: &mut Value,
    domain: &str,
    purpose: EvidenceSignaturePurpose,
    context: &ExecutionEvidenceContext,
    signer: &mut EvidenceSigner<'_>,
) -> Result<Vec<u8>> {
    let transcript = evidence_transcript(domain, value)?;
    let signature = signer(purpose, &transcript)?;
    UnparsedPublicKey::new(&ED25519, context.public_key)
        .verify(&transcript, &signature)
        .map_err(|_| rejected())?;
    let signature_b64 = URL_SAFE_NO_PAD.encode(signature);
    value["deviceSignature"] = json!(signature_b64);
    let mut envelope = transcript;
    envelope.extend(
        u32::try_from(signature_b64.len())
            .map_err(|_| rejected())?
            .to_be_bytes(),
    );
    envelope.extend(signature_b64.as_bytes());
    Ok(envelope)
}

fn append_audit_event(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    actor: &str,
    target_type: &str,
    target_ref: &str,
    payload: &Value,
    signer: &mut EvidenceSigner<'_>,
) -> Result<(String, String)> {
    let head = open_stream_head(tx, context, "device_audit")?;
    let event_id = random_id()?;
    let chain_id = domain_value_digest(
        AUDIT_CHAIN_DOMAIN,
        &json!({
            "scope": "workspace",
            "workspaceId": context.workspace_id,
            "sourceDeviceId": context.source_device_id,
            "activeLeaseEpoch": context.active_lease_epoch
        }),
    )?;
    let runtime_lifecycle = matches!(
        payload["stage"].as_str(),
        Some("reconciled" | "preflight_refused" | "preflight_satisfied")
    );
    let event_type = if runtime_lifecycle {
        "runtime_security_lifecycle"
    } else {
        "approved_operation_execution"
    };
    let authorization_source = if runtime_lifecycle {
        "runtime_security_context"
    } else {
        "approved_operation"
    };
    let mut event = json!({
        "schemaVersion": 1,
        "auditEventId": event_id,
        "auditEventKind": "device",
        "eventType": event_type,
        "accountId": context.account_id,
        "actorKind": actor,
        "authorizationSource": authorization_source,
        "targetType": target_type,
        "targetRef": target_ref,
        "sourceDeviceId": context.source_device_id,
        "credentialEpoch": context.credential_epoch,
        "chainId": chain_id,
        "auditSequence": head.sequence + 1,
        "previousHash": head.audit_hash,
        "occurredAt": context.occurred_at,
        "signingKeyId": context.signing_key_id,
        "signingKeyVersion": context.signing_key_version,
        "signingKeyPurpose": "device_identity_audit",
        "trustedTimeAnchorId": context.trusted_time_anchor_id,
        "monotonicDeltaMs": context.monotonic_delta_ms,
        "authorizationContextHash": context.authorization_hash,
        "signatureTranscriptVersion": 1,
        "payloadRedacted": payload,
        "scopeKind": "workspace",
        "workspaceId": context.workspace_id,
        "activeLeaseEpoch": context.active_lease_epoch
    });
    let hash = domain_value_digest(AUDIT_HASH_DOMAIN, &event)?;
    event["eventHash"] = json!(hash);
    let envelope = sign_envelope(
        &mut event,
        AUDIT_DOMAIN,
        EvidenceSignaturePurpose::DeviceAudit,
        context,
        signer,
    )?;
    tx.execute(
        "INSERT INTO workspace_device_audit_outbox
         (workspace_id,source_device_id,active_lease_epoch,audit_sequence,audit_event_id,
          source_installation_digest,chain_id,previous_hash,event_hash,envelope_json,
          canonical_envelope,envelope_digest)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params![
            context.workspace_id,
            context.source_device_id,
            sql(context.active_lease_epoch)?,
            head.sequence + 1,
            event_id,
            context.source_installation_digest,
            chain_id,
            head.audit_hash,
            hash,
            encoded(&event)?,
            envelope,
            base64url_digest(&envelope)
        ],
    )
    .map_err(storage)?;
    advance_stream_head(tx, context, "device_audit", &head, &envelope, Some(&hash))?;
    Ok((event_id, hash))
}

fn validate_target_dag(targets: &[ApprovalStepInput]) -> Result<Vec<&ApprovalStepInput>> {
    if targets.is_empty() || targets.len() > 1000 {
        return Err(rejected());
    }
    let mut ordered: Vec<&ApprovalStepInput> = targets.iter().collect();
    ordered.sort_unstable_by_key(|item| &item.item_id);
    if ordered
        .windows(2)
        .any(|pair| pair[0].item_id == pair[1].item_id)
    {
        return Err(rejected());
    }
    for item in &ordered {
        if !super::is_uuid_v4(&item.item_id)
            || !super::is_uuid_v4(&item.attempt_id)
            || !VALID_PLATFORMS.contains(&item.platform.as_str())
            || !is_valid_digest(&item.connection_digest)
            || !is_valid_digest(&item.target_digest)
            || !is_valid_digest(&item.terms_digest)
            || (item.parent_item_id.is_some() != item.parent_terms_digest.is_some())
        {
            return Err(rejected());
        }
        if let (Some(parent_id), Some(parent_terms)) =
            (&item.parent_item_id, &item.parent_terms_digest)
        {
            if parent_id == &item.item_id
                || !super::is_uuid_v4(parent_id)
                || !is_valid_digest(parent_terms)
            {
                return Err(rejected());
            }
            let parent = ordered
                .binary_search_by(|candidate| candidate.item_id.cmp(parent_id))
                .ok()
                .map(|index| ordered[index])
                .ok_or_else(rejected)?;
            if &parent.terms_digest != parent_terms {
                return Err(rejected());
            }
            // Walk ancestor chain with a seen set to reject cycles even if externally constructed.
            let mut seen = BTreeSet::from([item.item_id.as_str()]);
            let mut cursor = parent;
            while let Some(ancestor_id) = cursor.parent_item_id.as_deref() {
                if !seen.insert(cursor.item_id.as_str()) || !seen.insert(ancestor_id) {
                    return Err(rejected());
                }
                cursor = ordered
                    .binary_search_by(|candidate| candidate.item_id.as_str().cmp(ancestor_id))
                    .ok()
                    .map(|index| ordered[index])
                    .ok_or_else(rejected)?;
            }
        }
    }
    Ok(ordered)
}

#[expect(
    clippy::too_many_arguments,
    clippy::too_many_lines,
    reason = "single approval transaction binds plan, capabilities, DAG targets, and device signature"
)]
pub(crate) fn record_plan_approval(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    plan_id: &str,
    operation_id: &str,
    intent_kind: &str,
    primary_platform: &str,
    plan_hash_hex: &str,
    targets: &[ApprovalStepInput],
    signer: &mut EvidenceSigner<'_>,
) -> Result<String> {
    validate_context(context)?;
    if !super::is_uuid_v4(plan_id)
        || !super::is_uuid_v4(operation_id)
        || !VALID_INTENTS.contains(&intent_kind)
        || !VALID_PLATFORMS.contains(&primary_platform)
    {
        return Err(rejected());
    }
    let ordered = validate_target_dag(targets)?;
    let required_capabilities: Vec<String> = ordered
        .iter()
        .map(|item| item.action_kind.write_capability(&item.platform))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if required_capabilities.is_empty() || required_capabilities.len() > 8 {
        return Err(rejected());
    }
    let plan_hash = hex_to_digest(plan_hash_hex)?;
    let approval_id = random_id()?;
    let target_items: Vec<Value> = ordered
        .iter()
        .map(|item| {
            json!({
                "operationItemId": item.item_id,
                "platform": item.platform,
                "capability": item.action_kind.write_capability(&item.platform),
                "actionKind": item.action_kind.as_str(),
                "connectionDigest": item.connection_digest,
                "targetDigest": item.target_digest,
                "termsDigest": item.terms_digest,
                "parentItemId": item.parent_item_id,
                "parentTermsDigest": item.parent_terms_digest,
            })
        })
        .collect();
    let target_set = json!({
        "schemaVersion": 2,
        "planId": plan_id,
        "intentKind": intent_kind,
        "items": target_items,
    });
    let target_set_digest = domain_value_digest(TARGET_SET_DOMAIN, &target_set)?;
    let (audit_event_id, _) = append_audit_event(
        tx,
        context,
        "user",
        "provider_action_approval",
        &approval_id,
        &json!({
            "schemaVersion": 2,
            "stage": "approved",
            "intentKind": intent_kind,
            "primaryPlatform": primary_platform,
            "requiredCapabilities": required_capabilities,
            "approvedOperationId": approval_id,
            "operationId": operation_id,
            "planId": plan_id,
            "planHash": plan_hash,
            "targetCount": ordered.len(),
            "targetSetDigest": target_set_digest,
        }),
        signer,
    )?;
    let caps_json = encoded(&json!(required_capabilities))?;
    tx.execute(
        "INSERT INTO provider_action_approvals
         (workspace_id,approved_operation_id,operation_id,plan_id,intent_kind,primary_platform,
          required_capabilities_json,plan_hash,target_count,target_set_digest,source_device_id,
          active_lease_epoch,credential_epoch,signing_key_id,signing_key_version,
          source_installation_digest,approved_at,audit_event_id)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
        params![
            context.workspace_id,
            approval_id,
            operation_id,
            plan_id,
            intent_kind,
            primary_platform,
            caps_json,
            plan_hash,
            i64::try_from(ordered.len()).map_err(|_| rejected())?,
            target_set_digest,
            context.source_device_id,
            sql(context.active_lease_epoch)?,
            sql(context.credential_epoch)?,
            context.signing_key_id,
            sql(context.signing_key_version)?,
            context.source_installation_digest,
            context.occurred_at,
            audit_event_id,
        ],
    )
    .map_err(storage)?;

    for item in ordered {
        sign_and_insert_item_authorization(
            tx,
            context,
            &approval_id,
            operation_id,
            plan_id,
            &plan_hash,
            targets.len(),
            &target_set_digest,
            item,
            signer,
        )?;
    }

    Ok(approval_id)
}

#[expect(
    clippy::too_many_arguments,
    reason = "signs and persists one exact per-item approval envelope"
)]
fn sign_and_insert_item_authorization(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    approval_id: &str,
    operation_id: &str,
    plan_id: &str,
    plan_hash: &str,
    target_count: usize,
    target_set_digest: &str,
    item: &ApprovalStepInput,
    signer: &mut EvidenceSigner<'_>,
) -> Result<()> {
    let capability = item.action_kind.write_capability(&item.platform);
    let mut approval = json!({
        "schemaVersion": 2,
        "typ": "gd.provider-action-approval.v2",
        "aud": "gooddealer-cloud/execution-evidence",
        "approvedOperationId": approval_id,
        "operationId": operation_id,
        "planId": plan_id,
        "planHash": plan_hash,
        "targetCount": target_count,
        "targetSetDigest": target_set_digest,
        "operationItemId": item.item_id,
        "platform": item.platform,
        "capability": capability,
        "actionKind": item.action_kind.as_str(),
        "connectionDigest": item.connection_digest,
        "targetDigest": item.target_digest,
        "termsDigest": item.terms_digest,
        "parentItemId": item.parent_item_id,
        "parentTermsDigest": item.parent_terms_digest,
        "accountId": context.account_id,
        "workspaceId": context.workspace_id,
        "sourceDeviceId": context.source_device_id,
        "activeLeaseEpoch": context.active_lease_epoch,
        "credentialEpoch": context.credential_epoch,
        "signingKeyId": context.signing_key_id,
        "signingKeyVersion": context.signing_key_version,
        "authorizationHash": context.authorization_hash,
        "trustedTimeAnchorId": context.trusted_time_anchor_id,
        "monotonicDeltaMs": context.monotonic_delta_ms,
        "approvedAt": context.occurred_at,
        "signatureTranscriptVersion": 1,
    });
    sign_envelope(
        &mut approval,
        APPROVAL_DOMAIN,
        EvidenceSignaturePurpose::ProviderActionApproval,
        context,
        signer,
    )?;
    let approval_json = encoded(&approval)?;
    if approval_json.len() > 6144 {
        return Err(rejected());
    }
    let envelope_digest = domain_value_digest(APPROVAL_ENVELOPE_DOMAIN, &approval)?;
    tx.execute(
        "INSERT INTO provider_action_item_authorizations
         (workspace_id,approved_operation_id,operation_id,plan_id,item_id,attempt_number,
          attempt_id,platform,capability,action_kind,connection_digest,target_digest,
          terms_digest,parent_item_id,parent_terms_digest,envelope_json,envelope_digest)
         VALUES (?1,?2,?3,?4,?5,1,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        params![
            context.workspace_id,
            approval_id,
            operation_id,
            plan_id,
            item.item_id,
            item.attempt_id,
            item.platform,
            capability,
            item.action_kind.as_str(),
            item.connection_digest,
            item.target_digest,
            item.terms_digest,
            item.parent_item_id,
            item.parent_terms_digest,
            approval_json,
            envelope_digest,
        ],
    )
    .map_err(storage)?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApprovalEnvelopeV2 {
    schema_version: u8,
    typ: String,
    aud: String,
    approved_operation_id: String,
    operation_id: String,
    plan_id: String,
    plan_hash: String,
    target_count: u64,
    target_set_digest: String,
    operation_item_id: String,
    platform: String,
    capability: String,
    action_kind: ProviderActionKind,
    connection_digest: String,
    target_digest: String,
    terms_digest: String,
    parent_item_id: Option<String>,
    parent_terms_digest: Option<String>,
    account_id: String,
    workspace_id: String,
    source_device_id: String,
    active_lease_epoch: u64,
    credential_epoch: u64,
    signing_key_id: String,
    signing_key_version: u64,
    authorization_hash: String,
    trusted_time_anchor_id: String,
    monotonic_delta_ms: u64,
    approved_at: String,
    signature_transcript_version: u8,
    device_signature: String,
}

#[derive(Clone)]
struct StoredItemAuthorization {
    approved_operation_id: String,
    plan_id: String,
    plan_hash: String,
    attempt_id: String,
    platform: String,
    capability: String,
    action_kind: ProviderActionKind,
    connection_digest: String,
    target_digest: String,
    terms_digest: String,
    parent_item_id: Option<String>,
    parent_terms_digest: Option<String>,
    envelope_json: String,
    envelope_digest: String,
    approval_source_device_id: String,
    approval_lease_epoch: i64,
    approval_credential_epoch: i64,
    approval_signing_key_id: String,
    approval_signing_key_version: i64,
    approval_installation_digest: String,
    approved_at: String,
}

fn load_item_authorization(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    item_id: &str,
) -> Result<StoredItemAuthorization> {
    let row = tx
        .query_row(
            "SELECT i.approved_operation_id,i.plan_id,a.plan_hash,i.attempt_id,i.platform,
                    i.capability,i.action_kind,i.connection_digest,i.target_digest,
                    i.terms_digest,i.parent_item_id,i.parent_terms_digest,
                    i.envelope_json,i.envelope_digest,a.source_device_id,
                    a.active_lease_epoch,a.credential_epoch,a.signing_key_id,
                    a.signing_key_version,a.source_installation_digest,a.approved_at
             FROM provider_action_item_authorizations i
             JOIN provider_action_approvals a
               ON a.workspace_id=i.workspace_id
              AND a.approved_operation_id=i.approved_operation_id
             WHERE i.workspace_id=?1 AND i.operation_id=?2 AND i.item_id=?3
               AND i.attempt_number=1",
            params![workspace_id, operation_id, item_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                    row.get::<_, String>(12)?,
                    row.get::<_, String>(13)?,
                    row.get::<_, String>(14)?,
                    row.get::<_, i64>(15)?,
                    row.get::<_, i64>(16)?,
                    row.get::<_, String>(17)?,
                    row.get::<_, i64>(18)?,
                    row.get::<_, String>(19)?,
                    row.get::<_, String>(20)?,
                ))
            },
        )
        .map_err(|_| rejected())?;
    Ok(StoredItemAuthorization {
        approved_operation_id: row.0,
        plan_id: row.1,
        plan_hash: row.2,
        attempt_id: row.3,
        platform: row.4,
        capability: row.5,
        action_kind: ProviderActionKind::parse(&row.6)?,
        connection_digest: row.7,
        target_digest: row.8,
        terms_digest: row.9,
        parent_item_id: row.10,
        parent_terms_digest: row.11,
        envelope_json: row.12,
        envelope_digest: row.13,
        approval_source_device_id: row.14,
        approval_lease_epoch: row.15,
        approval_credential_epoch: row.16,
        approval_signing_key_id: row.17,
        approval_signing_key_version: row.18,
        approval_installation_digest: row.19,
        approved_at: row.20,
    })
}

fn verify_item_authorization_envelope(
    auth: &StoredItemAuthorization,
    context: &ExecutionEvidenceContext,
    operation_id: &str,
    item_id: &str,
) -> Result<()> {
    if auth.envelope_json.is_empty() || auth.envelope_json.len() > 6144 {
        return Err(rejected());
    }
    let parsed: ApprovalEnvelopeV2 =
        serde_json::from_str(&auth.envelope_json).map_err(|_| rejected())?;
    if parsed.schema_version != 2
        || parsed.typ != "gd.provider-action-approval.v2"
        || parsed.aud != "gooddealer-cloud/execution-evidence"
        || parsed.signature_transcript_version != 1
        || !(1..=1000).contains(&parsed.target_count)
        || parsed.monotonic_delta_ms > MAX_SEQUENCE
        || parsed.approved_operation_id != auth.approved_operation_id
        || parsed.operation_id != operation_id
        || parsed.plan_id != auth.plan_id
        || parsed.plan_hash != auth.plan_hash
        || parsed.operation_item_id != item_id
        || parsed.platform != auth.platform
        || parsed.capability != auth.action_kind.write_capability(&auth.platform)
        || parsed.capability != auth.capability
        || parsed.action_kind != auth.action_kind
        || parsed.connection_digest != auth.connection_digest
        || parsed.target_digest != auth.target_digest
        || parsed.terms_digest != auth.terms_digest
        || parsed.parent_item_id != auth.parent_item_id
        || parsed.parent_terms_digest != auth.parent_terms_digest
        || parsed.account_id != context.account_id
        || parsed.workspace_id != context.workspace_id
        || parsed.source_device_id != context.source_device_id
        || parsed.active_lease_epoch != context.active_lease_epoch
        || parsed.credential_epoch != context.credential_epoch
        || parsed.signing_key_id != context.signing_key_id
        || parsed.signing_key_version != context.signing_key_version
        || parsed.approved_at != auth.approved_at
        || parsed.approved_at.as_str() > context.occurred_at.as_str()
    {
        return Err(rejected());
    }
    for digest_value in [
        &parsed.plan_hash,
        &parsed.target_set_digest,
        &parsed.connection_digest,
        &parsed.target_digest,
        &parsed.terms_digest,
        &parsed.authorization_hash,
        &parsed.trusted_time_anchor_id,
    ] {
        if !is_valid_digest(digest_value) {
            return Err(rejected());
        }
    }
    super::validate_timestamp(Some(parsed.approved_at.clone())).map_err(|_| rejected())?;
    let mut value = serde_json::to_value(&parsed).map_err(|_| rejected())?;
    if domain_value_digest(APPROVAL_ENVELOPE_DOMAIN, &value)? != auth.envelope_digest {
        return Err(rejected());
    }
    value
        .as_object_mut()
        .ok_or_else(rejected)?
        .remove("deviceSignature");
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(&parsed.device_signature)
        .map_err(|_| rejected())?;
    if sig_bytes.len() != 64 || URL_SAFE_NO_PAD.encode(&sig_bytes) != parsed.device_signature {
        return Err(rejected());
    }
    UnparsedPublicKey::new(&ED25519, context.public_key)
        .verify(&evidence_transcript(APPROVAL_DOMAIN, &value)?, &sig_bytes)
        .map_err(|_| rejected())
}

#[expect(
    clippy::too_many_lines,
    reason = "signs V2 audit event and dispatch claim execution fact in one transaction"
)]
pub(crate) fn record_dispatch_claim(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    operation_id: &str,
    item_id: &str,
    workflow_node_id: &str,
    preflight_observation_digest: Option<&str>,
    signer: &mut EvidenceSigner<'_>,
) -> Result<DispatchClaimReceipt> {
    validate_context(context)?;
    if !super::is_uuid_v4(operation_id)
        || !super::is_uuid_v4(item_id)
        || !super::is_uuid_v4(workflow_node_id)
        || preflight_observation_digest.is_some_and(|d| !is_valid_digest(d))
    {
        return Err(rejected());
    }
    let auth = verify_claim_authority_and_parent(tx, context, operation_id, item_id)?;

    let (audit_id, audit_hash) = append_audit_event(
        tx,
        context,
        "device_service",
        "provider_action_attempt",
        &auth.attempt_id,
        &json!({
            "schemaVersion": 2,
            "stage": "dispatch_claimed",
            "platform": auth.platform,
            "capability": auth.capability,
            "actionKind": auth.action_kind.as_str(),
            "connectionDigest": auth.connection_digest,
            "targetDigest": auth.target_digest,
            "termsDigest": auth.terms_digest,
            "approvedOperationId": auth.approved_operation_id,
            "operationId": operation_id,
            "operationItemId": item_id,
            "attemptId": auth.attempt_id,
            "planHash": auth.plan_hash,
            "approvalEnvelopeDigest": auth.envelope_digest,
            "attemptNo": 1,
            "preflightObservationDigest": preflight_observation_digest,
        }),
        signer,
    )?;

    let fact_head = open_stream_head(tx, context, "execution_fact")?;
    let fact_id = random_id()?;
    let idempotency_key_hash = domain_value_digest(
        DISPATCH_KEY_DOMAIN,
        &json!({
            "schemaVersion": 2,
            "operationId": operation_id,
            "operationItemId": item_id,
            "attemptNo": 1,
            "localOperationKey": auth.plan_id,
        }),
    )?;
    let mut fact = json!({
        "schemaVersion": 1,
        "executionFactId": fact_id,
        "operationId": operation_id,
        "operationItemId": item_id,
        "workflowNodeId": workflow_node_id,
        "attemptId": auth.attempt_id,
        "attemptNo": 1,
        "approvedOperationId": auth.approved_operation_id,
        "planHash": auth.plan_hash,
        "idempotencyKeyHash": idempotency_key_hash,
        "sourceDeviceId": context.source_device_id,
        "workspaceId": context.workspace_id,
        "activeLeaseEpoch": context.active_lease_epoch,
        "executionFactSequence": fact_head.sequence + 1,
        "eventType": "provider_action_dispatch_claimed",
        "evidenceLevel": "durable_local_claim",
        "occurredAt": context.occurred_at,
        "signingKeyId": context.signing_key_id,
        "signingKeyVersion": context.signing_key_version,
        "credentialEpoch": context.credential_epoch,
        "trustedTimeAnchorId": context.trusted_time_anchor_id,
        "monotonicDeltaMs": context.monotonic_delta_ms,
        "requestStartBoundary": context.occurred_at,
        "authorizationHash": context.authorization_hash,
        "executionAuthorizationEvidence": {
            "approvedOperationDigest": auth.envelope_digest,
            "approvedOperationEnvelope": URL_SAFE_NO_PAD.encode(auth.envelope_json.as_bytes()),
            "signingKeyId": auth.approval_signing_key_id,
            "signingKeyVersion": auth.approval_signing_key_version,
            "credentialEpoch": auth.approval_credential_epoch,
            "signatureTranscriptVersion": 1,
        },
        "signatureTranscriptVersion": 1,
        "payloadRedacted": {
            "schemaVersion": 2,
            "stage": "dispatch_claimed",
            "platform": auth.platform,
            "capability": auth.capability,
            "actionKind": auth.action_kind.as_str(),
            "connectionDigest": auth.connection_digest,
            "targetDigest": auth.target_digest,
            "termsDigest": auth.terms_digest,
            "dispatchSemantics": "local_claim_only",
            "deduplicationScope": "local_only",
            "approvalEnvelopeDigest": auth.envelope_digest,
            "preflightObservationDigest": preflight_observation_digest,
        },
        "auditEventRef": audit_id,
        "auditEventHash": audit_hash,
    });
    let envelope = sign_envelope(
        &mut fact,
        FACT_DOMAIN,
        EvidenceSignaturePurpose::ExecutionFact,
        context,
        signer,
    )?;
    let fact_digest = base64url_digest(&envelope);
    tx.execute(
        "INSERT INTO device_execution_fact_outbox
         (workspace_id,source_device_id,active_lease_epoch,execution_fact_sequence,
          execution_fact_id,source_installation_digest,operation_id,item_id,attempt_number,
          attempt_id,audit_event_id,envelope_json,canonical_envelope,envelope_digest)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?10,?11,?12,?13)",
        params![
            context.workspace_id,
            context.source_device_id,
            sql(context.active_lease_epoch)?,
            fact_head.sequence + 1,
            fact_id,
            context.source_installation_digest,
            operation_id,
            item_id,
            auth.attempt_id,
            audit_id,
            encoded(&fact)?,
            envelope,
            fact_digest,
        ],
    )
    .map_err(storage)?;
    advance_stream_head(tx, context, "execution_fact", &fact_head, &envelope, None)?;
    Ok(DispatchClaimReceipt {
        execution_fact_id: fact_id,
        execution_fact_digest: fact_digest,
        attempt_id: auth.attempt_id,
    })
}

fn verify_claim_authority_and_parent(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    operation_id: &str,
    item_id: &str,
) -> Result<StoredItemAuthorization> {
    let auth = load_item_authorization(tx, &context.workspace_id, operation_id, item_id)?;
    if auth.approval_source_device_id != context.source_device_id
        || auth.approval_lease_epoch != sql(context.active_lease_epoch)?
        || auth.approval_credential_epoch != sql(context.credential_epoch)?
        || auth.approval_signing_key_id != context.signing_key_id
        || auth.approval_signing_key_version != sql(context.signing_key_version)?
        || auth.approval_installation_digest != context.source_installation_digest
    {
        return Err(rejected());
    }
    if let Some(parent_item_id) = auth.parent_item_id.as_deref() {
        let parent_succeeded: bool = tx
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM workflow_effective_attempts a
                   JOIN operation_plan_steps s
                     ON s.workspace_id=a.workspace_id AND s.plan_id=a.plan_id AND s.item_id=a.item_id
                   WHERE a.workspace_id=?1 AND a.operation_id=?2 AND a.item_id=?3
                     AND a.attempt_number=1 AND a.effective_status='succeeded' AND s.terms_digest=?4
                 )",
                params![
                    context.workspace_id,
                    operation_id,
                    parent_item_id,
                    auth.parent_terms_digest
                ],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if !parent_succeeded {
            return Err(rejected());
        }
    }
    verify_item_authorization_envelope(&auth, context, operation_id, item_id)?;
    Ok(auth)
}

pub(crate) fn record_preflight_refused(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    operation_id: &str,
    item_id: &str,
    reason: &str,
    signer: &mut EvidenceSigner<'_>,
) -> Result<AuditEmissionReceipt> {
    validate_context(context)?;
    if !VALID_REFUSAL_REASONS.contains(&reason) {
        return Err(rejected());
    }
    let auth = load_item_authorization(tx, &context.workspace_id, operation_id, item_id)?;
    let (audit_event_id, audit_event_hash) = append_audit_event(
        tx,
        context,
        "device_service",
        "provider_action_attempt",
        &auth.attempt_id,
        &json!({
            "schemaVersion": 2,
            "stage": "preflight_refused",
            "platform": auth.platform,
            "capability": auth.capability,
            "actionKind": auth.action_kind.as_str(),
            "connectionDigest": auth.connection_digest,
            "targetDigest": auth.target_digest,
            "termsDigest": auth.terms_digest,
            "approvedOperationId": auth.approved_operation_id,
            "operationId": operation_id,
            "operationItemId": item_id,
            "attemptId": auth.attempt_id,
            "planHash": auth.plan_hash,
            "approvalEnvelopeDigest": auth.envelope_digest,
            "reason": reason,
        }),
        signer,
    )?;
    Ok(AuditEmissionReceipt {
        audit_event_id,
        audit_event_hash,
        attempt_id: auth.attempt_id,
    })
}

pub(crate) fn record_preflight_satisfied(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    operation_id: &str,
    item_id: &str,
    signer: &mut EvidenceSigner<'_>,
) -> Result<AuditEmissionReceipt> {
    validate_context(context)?;
    let auth = load_item_authorization(tx, &context.workspace_id, operation_id, item_id)?;
    let (audit_event_id, audit_event_hash) = append_audit_event(
        tx,
        context,
        "device_service",
        "provider_action_attempt",
        &auth.attempt_id,
        &json!({
            "schemaVersion": 2,
            "stage": "preflight_satisfied",
            "platform": auth.platform,
            "capability": auth.capability,
            "actionKind": auth.action_kind.as_str(),
            "connectionDigest": auth.connection_digest,
            "targetDigest": auth.target_digest,
            "termsDigest": auth.terms_digest,
            "approvedOperationId": auth.approved_operation_id,
            "operationId": operation_id,
            "operationItemId": item_id,
            "attemptId": auth.attempt_id,
            "planHash": auth.plan_hash,
            "approvalEnvelopeDigest": auth.envelope_digest,
        }),
        signer,
    )?;
    Ok(AuditEmissionReceipt {
        audit_event_id,
        audit_event_hash,
        attempt_id: auth.attempt_id,
    })
}

pub(crate) fn validate_reconciled_outcome_reason(
    action_kind: ProviderActionKind,
    outcome: &str,
    reason: Option<&str>,
) -> bool {
    let is_delete_like = action_kind.is_delete_like();
    match outcome {
        "matched" => reason.is_none(),
        "pending" => reason == Some("postcondition_pending"),
        "verification_pending" => reason == Some("ownership_verifying"),
        "absent" => {
            if is_delete_like {
                reason.is_none()
            } else {
                reason == Some("postcondition_pending")
            }
        }
        "different" => {
            reason == Some("postcondition_pending")
                || (is_delete_like && reason == Some("still_present"))
        }
        "rejected" => reason == Some("provider_rejected"),
        "read_failed" => reason == Some("read_failed"),
        "conflict" => matches!(
            reason,
            Some("precondition_changed" | "connection_changed" | "provider_state_blocked")
        ),
        _ => false,
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "reconciliation binds one persisted dispatch claim fact to its observed provider state"
)]
pub(crate) fn record_reconciled(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    fence: Option<&EvidenceReadFence>,
    operation_id: &str,
    item_id: &str,
    outcome: &str,
    reason: Option<&str>,
    signer: &mut EvidenceSigner<'_>,
) -> Result<AuditEmissionReceipt> {
    validate_context(context)?;
    if let Some(fence) = fence {
        if fence.source != context.source_device_id || fence.epoch != context.active_lease_epoch {
            return Err(rejected());
        }
        check_read_fence(tx, &context.workspace_id, fence)?;
    }
    let (fact_id, fact_digest, attempt_id, orig_device, orig_epoch, wire, canonical): (
        String,
        String,
        String,
        String,
        i64,
        String,
        Vec<u8>,
    ) = tx
        .query_row(
            "SELECT execution_fact_id,envelope_digest,attempt_id,source_device_id,
                    active_lease_epoch,envelope_json,canonical_envelope
             FROM device_execution_fact_outbox
             WHERE workspace_id=?1 AND operation_id=?2 AND item_id=?3 AND attempt_number=1",
            params![context.workspace_id, operation_id, item_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .map_err(|_| rejected())?;
    if base64url_digest(&canonical) != fact_digest || orig_epoch > sql(context.active_lease_epoch)?
    {
        return Err(rejected());
    }
    let fact: ClaimFactV2 = serde_json::from_str(&wire).map_err(|_| rejected())?;
    let action_kind = ProviderActionKind::parse(&fact.payload_redacted.action_kind)?;
    if fact.execution_fact_id != fact_id
        || fact.attempt_id != attempt_id
        || fact.operation_id != operation_id
        || fact.operation_item_id != item_id
        || fact.workspace_id != context.workspace_id
        || fact.event_type != "provider_action_dispatch_claimed"
        || !validate_reconciled_outcome_reason(action_kind, outcome, reason)
    {
        return Err(rejected());
    }
    let observe_capability = action_kind.observe_capability(&fact.payload_redacted.platform);
    let (audit_event_id, audit_event_hash) = append_audit_event(
        tx,
        context,
        "device_service",
        "provider_action_attempt",
        &attempt_id,
        &json!({
            "schemaVersion": 2,
            "stage": "reconciled",
            "platform": fact.payload_redacted.platform,
            "capability": observe_capability,
            "actionKind": action_kind.as_str(),
            "operationId": operation_id,
            "operationItemId": item_id,
            "attemptId": attempt_id,
            "originalExecutionFactId": fact_id,
            "originalExecutionFactDigest": fact_digest,
            "originalSourceDeviceId": orig_device,
            "originalActiveLeaseEpoch": orig_epoch,
            "outcome": outcome,
            "reason": reason,
        }),
        signer,
    )?;
    Ok(AuditEmissionReceipt {
        audit_event_id,
        audit_event_hash,
        attempt_id,
    })
}

/// Checks whether any authorized automatic attempt lacks its approval authorization or has left
/// `queued` without a corresponding dispatch fact or preflight refusal/satisfaction audit.
pub(crate) fn has_unattested_attempt(conn: &Connection, workspace_id: &str) -> Result<bool> {
    conn.query_row(
        "SELECT EXISTS(
           SELECT 1
           FROM operation_attempts a
           JOIN operation_plan_steps s
             ON s.workspace_id = a.workspace_id
            AND s.plan_id = a.plan_id
            AND s.item_id = a.item_id
           WHERE a.workspace_id = ?1
             AND s.mode = 'automatic'
             AND s.action_kind IS NOT NULL
             AND (
               NOT EXISTS (
                 SELECT 1 FROM provider_action_item_authorizations j
                 WHERE j.workspace_id = a.workspace_id
                   AND j.operation_id = a.operation_id
                   AND j.item_id = a.item_id
                   AND j.attempt_number = a.attempt_number
               )
               OR (
                 a.status != 'queued'
                 AND NOT EXISTS (
                   SELECT 1 FROM device_execution_fact_outbox f
                   WHERE f.workspace_id = a.workspace_id
                     AND f.operation_id = a.operation_id
                     AND f.item_id = a.item_id
                     AND f.attempt_number = a.attempt_number
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM operation_results r
                   JOIN workspace_device_audit_outbox d
                     ON d.workspace_id = r.workspace_id
                    AND d.audit_event_id = json_extract(r.result_json, '$.auditEventId')
                    AND d.event_hash = r.evidence_digest
                   WHERE r.workspace_id = a.workspace_id
                     AND r.operation_id = a.operation_id
                     AND r.item_id = a.item_id
                     AND r.attempt_number = a.attempt_number
                     AND json_extract(d.envelope_json, '$.targetType') = 'provider_action_attempt'
                     AND json_extract(d.envelope_json, '$.payloadRedacted.schemaVersion') = 2
                     AND json_extract(d.envelope_json, '$.payloadRedacted.stage') IN ('preflight_refused', 'preflight_satisfied')
                     AND json_extract(d.envelope_json, '$.payloadRedacted.operationId') = a.operation_id
                     AND json_extract(d.envelope_json, '$.payloadRedacted.operationItemId') = a.item_id
                 )
               )
             )
         )",
        [workspace_id],
        |row| row.get(0),
    )
    .map_err(storage)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClaimAuthorizationV2 {
    approved_operation_digest: String,
    approved_operation_envelope: String,
    signing_key_id: String,
    signing_key_version: u64,
    credential_epoch: u64,
    signature_transcript_version: u8,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClaimPayloadV2 {
    schema_version: u8,
    stage: String,
    platform: String,
    capability: String,
    action_kind: String,
    connection_digest: String,
    target_digest: String,
    terms_digest: String,
    dispatch_semantics: String,
    deduplication_scope: String,
    approval_envelope_digest: String,
    preflight_observation_digest: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClaimFactV2 {
    schema_version: u8,
    execution_fact_id: String,
    operation_id: String,
    operation_item_id: String,
    workflow_node_id: String,
    attempt_id: String,
    attempt_no: u8,
    approved_operation_id: String,
    plan_hash: String,
    idempotency_key_hash: String,
    source_device_id: String,
    workspace_id: String,
    active_lease_epoch: u64,
    execution_fact_sequence: u64,
    event_type: String,
    evidence_level: String,
    occurred_at: String,
    signing_key_id: String,
    signing_key_version: u64,
    credential_epoch: u64,
    trusted_time_anchor_id: String,
    monotonic_delta_ms: u64,
    request_start_boundary: String,
    authorization_hash: String,
    execution_authorization_evidence: ClaimAuthorizationV2,
    signature_transcript_version: u8,
    payload_redacted: ClaimPayloadV2,
    audit_event_ref: String,
    audit_event_hash: String,
    device_signature: String,
}

pub(super) fn validate_delivery_source(
    wire: &str,
    canonical: &[u8],
    context: &ExecutionEvidenceContext,
    audit_stream: bool,
) -> Result<Value> {
    let mut value: Value = if audit_stream {
        let value: Value = serde_json::from_str(wire).map_err(|_| rejected())?;
        let top_fields = "schemaVersion auditEventId auditEventKind eventType accountId actorKind authorizationSource targetType targetRef sourceDeviceId credentialEpoch chainId auditSequence previousHash occurredAt signingKeyId signingKeyVersion signingKeyPurpose trustedTimeAnchorId monotonicDeltaMs authorizationContextHash signatureTranscriptVersion payloadRedacted scopeKind workspaceId activeLeaseEpoch eventHash deviceSignature";
        require_fields(&value, top_fields)?;
        let payload = &value["payloadRedacted"];
        if payload["schemaVersion"] != 2 {
            return Err(rejected());
        }
        let stage = payload["stage"].as_str().ok_or_else(rejected)?;
        let payload_fields = match stage {
            "approved" => {
                "schemaVersion stage intentKind primaryPlatform requiredCapabilities approvedOperationId operationId planId planHash targetCount targetSetDigest"
            }
            "dispatch_claimed" => {
                "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest approvedOperationId operationId operationItemId attemptId planHash approvalEnvelopeDigest attemptNo preflightObservationDigest"
            }
            "preflight_refused" => {
                "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest approvedOperationId operationId operationItemId attemptId planHash approvalEnvelopeDigest reason"
            }
            "preflight_satisfied" => {
                "schemaVersion stage platform capability actionKind connectionDigest targetDigest termsDigest approvedOperationId operationId operationItemId attemptId planHash approvalEnvelopeDigest"
            }
            "reconciled" => {
                "schemaVersion stage platform capability actionKind operationId operationItemId attemptId originalExecutionFactId originalExecutionFactDigest originalSourceDeviceId originalActiveLeaseEpoch outcome reason"
            }
            _ => return Err(rejected()),
        };
        require_fields(payload, payload_fields)?;
        validate_audit_payload_semantics(&value, payload, stage)?;
        value
    } else {
        let fact: ClaimFactV2 = serde_json::from_str(wire).map_err(|_| rejected())?;
        validate_claim_fact(&fact)?;
        serde_json::to_value(fact).map_err(|_| rejected())?
    };

    if value["workspaceId"] != context.workspace_id
        || value["sourceDeviceId"] != context.source_device_id
        || value["schemaVersion"] != 1
        || value["signatureTranscriptVersion"] != 1
    {
        return Err(rejected());
    }
    let signature = value
        .as_object_mut()
        .ok_or_else(rejected)?
        .remove("deviceSignature")
        .ok_or_else(rejected)?;
    let signature_text = signature.as_str().ok_or_else(rejected)?;
    let signature_bytes = URL_SAFE_NO_PAD
        .decode(signature_text)
        .map_err(|_| rejected())?;
    if signature_bytes.len() != 64 || URL_SAFE_NO_PAD.encode(&signature_bytes) != signature_text {
        return Err(rejected());
    }
    let domain = if audit_stream {
        AUDIT_DOMAIN
    } else {
        FACT_DOMAIN
    };
    let transcript = evidence_transcript(domain, &value)?;
    UnparsedPublicKey::new(&ED25519, context.public_key)
        .verify(&transcript, &signature_bytes)
        .map_err(|_| rejected())?;
    let mut expected = transcript;
    expected.extend(
        u32::try_from(signature_text.len())
            .map_err(|_| rejected())?
            .to_be_bytes(),
    );
    expected.extend(signature_text.as_bytes());
    if expected != canonical {
        return Err(rejected());
    }
    value["deviceSignature"] = signature;
    Ok(value)
}

fn validate_audit_payload_semantics(value: &Value, payload: &Value, stage: &str) -> Result<()> {
    let expected_target_type = if stage == "approved" {
        "provider_action_approval"
    } else {
        "provider_action_attempt"
    };
    let expected_target_ref_key = if stage == "approved" {
        "approvedOperationId"
    } else {
        "attemptId"
    };
    let expected_event_type = if matches!(stage, "approved" | "dispatch_claimed") {
        "approved_operation_execution"
    } else {
        "runtime_security_lifecycle"
    };
    let expected_auth_source = if matches!(stage, "approved" | "dispatch_claimed") {
        "approved_operation"
    } else {
        "runtime_security_context"
    };
    let expected_actor = if stage == "approved" {
        "user"
    } else {
        "device_service"
    };
    if value["targetType"] != expected_target_type
        || value["targetRef"] != payload[expected_target_ref_key]
        || value["eventType"] != expected_event_type
        || value["authorizationSource"] != expected_auth_source
        || value["actorKind"] != expected_actor
        || value["signingKeyPurpose"] != "device_identity_audit"
    {
        return Err(rejected());
    }
    if stage == "approved" {
        let intent = payload["intentKind"].as_str().ok_or_else(rejected)?;
        let primary = payload["primaryPlatform"].as_str().ok_or_else(rejected)?;
        if !VALID_INTENTS.contains(&intent) || !VALID_PLATFORMS.contains(&primary) {
            return Err(rejected());
        }
        return Ok(());
    }
    let platform = payload["platform"].as_str().ok_or_else(rejected)?;
    let action_kind = payload["actionKind"]
        .as_str()
        .ok_or_else(rejected)
        .and_then(ProviderActionKind::parse)?;
    if !VALID_PLATFORMS.contains(&platform) {
        return Err(rejected());
    }
    let expected_capability = if stage == "reconciled" {
        action_kind.observe_capability(platform)
    } else {
        action_kind.write_capability(platform)
    };
    if payload["capability"].as_str() != Some(expected_capability.as_str()) {
        return Err(rejected());
    }
    if stage == "preflight_refused" {
        let reason = payload["reason"].as_str().ok_or_else(rejected)?;
        if !VALID_REFUSAL_REASONS.contains(&reason) {
            return Err(rejected());
        }
    } else if stage == "reconciled" {
        let outcome = payload["outcome"].as_str().ok_or_else(rejected)?;
        let reason = match &payload["reason"] {
            Value::Null => None,
            Value::String(s) => Some(s.as_str()),
            _ => return Err(rejected()),
        };
        if !validate_reconciled_outcome_reason(action_kind, outcome, reason) {
            return Err(rejected());
        }
    }
    Ok(())
}

fn validate_claim_fact(fact: &ClaimFactV2) -> Result<()> {
    let action_kind = ProviderActionKind::parse(&fact.payload_redacted.action_kind)?;
    if fact.attempt_no != 1
        || fact.event_type != "provider_action_dispatch_claimed"
        || fact.evidence_level != "durable_local_claim"
        || fact.payload_redacted.schema_version != 2
        || fact.payload_redacted.stage != "dispatch_claimed"
        || fact.payload_redacted.dispatch_semantics != "local_claim_only"
        || fact.payload_redacted.deduplication_scope != "local_only"
        || !VALID_PLATFORMS.contains(&fact.payload_redacted.platform.as_str())
        || fact.payload_redacted.capability
            != action_kind.write_capability(&fact.payload_redacted.platform)
    {
        return Err(rejected());
    }
    Ok(())
}

fn require_fields(value: &Value, fields: &str) -> Result<()> {
    let object = value.as_object().ok_or_else(rejected)?;
    let expected_count = fields.split_ascii_whitespace().count();
    if object.len() != expected_count
        || fields
            .split_ascii_whitespace()
            .any(|key| !object.contains_key(key))
    {
        return Err(rejected());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::{BusinessDatabase, LocalDatabaseKey};
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn fixture_signer(
        seed: [u8; 32],
    ) -> (
        Ed25519KeyPair,
        ExecutionEvidenceContext,
        Box<EvidenceSigner<'static>>,
    ) {
        let pair = Ed25519KeyPair::from_seed_unchecked(&seed).unwrap();
        let pub_bytes: [u8; 32] = pair.public_key().as_ref().try_into().unwrap();
        let context = ExecutionEvidenceContext {
            account_id: "account-01".to_owned(),
            workspace_id: "workspace-local".to_owned(),
            source_device_id: "device-01".to_owned(),
            active_lease_epoch: 7,
            credential_epoch: 7,
            signing_key_id: "fixture-device-key".to_owned(),
            signing_key_version: 2,
            authorization_hash: "p28LHZSWEC04738yajXjZO3Hi5_Rfw4klIUNtp15MAw".to_owned(),
            trusted_time_anchor_id: "VZJhMiwHkVwqvUbii_6NG2MbzSl1yhbmJlUh4WweF-U".to_owned(),
            monotonic_delta_ms: 1000,
            occurred_at: "2026-08-01T10:00:02Z".to_owned(),
            source_installation_digest: URL_SAFE_NO_PAD.encode(Sha256::digest(b"install-01")),
            public_key: pub_bytes,
        };
        let signer_pair = Ed25519KeyPair::from_seed_unchecked(&seed).unwrap();
        let signer = Box::new(
            move |purpose: EvidenceSignaturePurpose, transcript: &[u8]| {
                let _ = purpose;
                let sig = signer_pair.sign(transcript);
                Ok(sig.as_ref().try_into().unwrap())
            },
        );
        (pair, context, signer)
    }

    fn hex_of(bytes: &[u8]) -> String {
        bytes.iter().fold(String::new(), |mut out, b| {
            use std::fmt::Write as _;
            write!(&mut out, "{b:02x}").unwrap();
            out
        })
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies full golden V2 protocol vector across all signature domains"
    )]
    fn matches_protocol_valid_v2_evidence_vectors_byte_for_byte() {
        let wire = include_str!(
            "../../../../../packages/protocol/test-vectors/provider-action-evidence/valid.json"
        );
        let fixture: Value = serde_json::from_str(wire).unwrap();
        let bytes = &fixture["bytes"];

        let mut approval = fixture["approval"].clone();
        approval.as_object_mut().unwrap().remove("deviceSignature");
        assert_eq!(
            hex_of(&evidence_transcript(APPROVAL_DOMAIN, &approval).unwrap()),
            bytes["approvalTranscript"]
        );
        assert_eq!(
            hex_of(&evidence_transcript(APPROVAL_ENVELOPE_DOMAIN, &fixture["approval"]).unwrap()),
            bytes["approvalEnvelope"]
        );
        assert_eq!(
            base64url_digest(
                &evidence_transcript(APPROVAL_ENVELOPE_DOMAIN, &fixture["approval"]).unwrap()
            ),
            fixture["approvalEnvelopeDigest"]
        );
        let expected_json_hex = bytes["approvalJson"].as_str().unwrap();
        let expected_json_bytes: Vec<u8> = (0..expected_json_hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&expected_json_hex[i..i + 2], 16).unwrap())
            .collect();
        let expected_json: Value = serde_json::from_slice(&expected_json_bytes).unwrap();
        assert_eq!(expected_json, fixture["approval"]);
        assert_eq!(
            canonical_wire_value(&fixture["approval"]).unwrap(),
            canonical_wire_value(&expected_json).unwrap()
        );
        assert_eq!(
            hex_of(&evidence_transcript(TARGET_SET_DOMAIN, &fixture["targetSet"]).unwrap()),
            bytes["targetSet"]
        );
        assert_eq!(
            hex_of(&evidence_transcript(DISPATCH_KEY_DOMAIN, &fixture["dispatchKey"]).unwrap()),
            bytes["dispatchKey"]
        );
        assert_eq!(
            base64url_digest(AUDIT_GENESIS),
            fixture["deviceAuditGenesisDigest"]
        );

        let public = URL_SAFE_NO_PAD
            .decode(fixture["devicePublicKey"].as_str().unwrap())
            .unwrap();
        for (key, hash_key, domain, envelope_key) in [
            (
                "approvalAudit",
                "approvalAuditHashInput",
                AUDIT_DOMAIN,
                "approvalAuditEnvelope",
            ),
            (
                "claimAudit",
                "claimAuditHashInput",
                AUDIT_DOMAIN,
                "claimAuditEnvelope",
            ),
            (
                "preflightRefusedAudit",
                "preflightRefusedAuditHashInput",
                AUDIT_DOMAIN,
                "preflightRefusedAuditEnvelope",
            ),
            (
                "preflightSatisfiedAudit",
                "preflightSatisfiedAuditHashInput",
                AUDIT_DOMAIN,
                "preflightSatisfiedAuditEnvelope",
            ),
            (
                "reconciledAudit",
                "reconciledAuditHashInput",
                AUDIT_DOMAIN,
                "reconciledAuditEnvelope",
            ),
        ] {
            let mut hash_input = fixture[key].clone();
            hash_input
                .as_object_mut()
                .unwrap()
                .remove("deviceSignature");
            hash_input.as_object_mut().unwrap().remove("eventHash");
            let hash_bytes = evidence_transcript(AUDIT_HASH_DOMAIN, &hash_input).unwrap();
            assert_eq!(
                hex_of(&hash_bytes),
                bytes[hash_key],
                "hash mismatch for {key}"
            );
            assert_eq!(base64url_digest(&hash_bytes), fixture[key]["eventHash"]);

            let mut signed = fixture[key].clone();
            let sig_b64 = signed
                .as_object_mut()
                .unwrap()
                .remove("deviceSignature")
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned();
            let mut envelope = evidence_transcript(domain, &signed).unwrap();
            UnparsedPublicKey::new(&ED25519, &public)
                .verify(&envelope, &URL_SAFE_NO_PAD.decode(&sig_b64).unwrap())
                .unwrap();
            envelope.extend(u32::try_from(sig_b64.len()).unwrap().to_be_bytes());
            envelope.extend(sig_b64.as_bytes());
            if let Some(expected_env) = bytes.get(envelope_key) {
                assert_eq!(
                    hex_of(&envelope),
                    *expected_env,
                    "envelope mismatch for {key}"
                );
            }
        }

        // Verify composite DAG fixtures (dnsSwitchComposite and publishWithDnsComposite)
        for (name, target_set, approval_obj, digest_key) in [
            (
                "dnsSwitchComposite",
                &fixture["dnsSwitchComposite"]["targetSet"],
                &fixture["dnsSwitchComposite"]["step2Approval"],
                "step2ApprovalEnvelopeDigest",
            ),
            (
                "publishWithDnsComposite",
                &fixture["publishWithDnsComposite"]["targetSet"],
                &fixture["publishWithDnsComposite"]["dnsApproval"],
                "dnsApprovalEnvelopeDigest",
            ),
        ] {
            assert_eq!(
                base64url_digest(&evidence_transcript(TARGET_SET_DOMAIN, target_set).unwrap()),
                fixture[name]["targetSetDigest"],
                "composite targetSetDigest for {name}"
            );
            assert_eq!(
                base64url_digest(
                    &evidence_transcript(APPROVAL_ENVELOPE_DOMAIN, approval_obj).unwrap()
                ),
                fixture[name][digest_key],
                "composite envelope digest for {name}"
            );
        }

        let mut fact = fixture["fact"].clone();
        let fact_sig = fact
            .as_object_mut()
            .unwrap()
            .remove("deviceSignature")
            .unwrap()
            .as_str()
            .unwrap()
            .to_owned();
        let mut fact_envelope = evidence_transcript(FACT_DOMAIN, &fact).unwrap();
        UnparsedPublicKey::new(&ED25519, &public)
            .verify(&fact_envelope, &URL_SAFE_NO_PAD.decode(&fact_sig).unwrap())
            .unwrap();
        fact_envelope.extend(u32::try_from(fact_sig.len()).unwrap().to_be_bytes());
        fact_envelope.extend(fact_sig.as_bytes());
        assert_eq!(hex_of(&fact_envelope), bytes["executionFactEnvelope"]);
    }

    #[test]
    fn validate_delivery_source_rejects_mismatched_reconciled_outcomes_and_capabilities() {
        let (_pair, context, mut signer) = fixture_signer([0x41; 32]);
        let bad_payloads = [
            // Wrong capability for reconciled stage (write instead of observe)
            json!({
                "schemaVersion": 2,
                "stage": "reconciled",
                "platform": "afternic",
                "capability": "afternic:marketplace:write",
                "actionKind": "reprice_listing",
                "operationId": "00000000-0000-4000-8000-000000000001",
                "operationItemId": "00000000-0000-4000-8000-000000000002",
                "attemptId": "00000000-0000-4000-8000-000000000003",
                "originalExecutionFactId": "00000000-0000-4000-8000-000000000004",
                "originalExecutionFactDigest": URL_SAFE_NO_PAD.encode([7_u8; 32]),
                "originalSourceDeviceId": "device-01",
                "originalActiveLeaseEpoch": 7,
                "outcome": "matched",
                "reason": Value::Null,
            }),
            // Delete-like action with absent + non-null reason
            json!({
                "schemaVersion": 2,
                "stage": "reconciled",
                "platform": "afternic",
                "capability": "afternic:marketplace:observe",
                "actionKind": "delist_listing",
                "operationId": "00000000-0000-4000-8000-000000000001",
                "operationItemId": "00000000-0000-4000-8000-000000000002",
                "attemptId": "00000000-0000-4000-8000-000000000003",
                "originalExecutionFactId": "00000000-0000-4000-8000-000000000004",
                "originalExecutionFactDigest": URL_SAFE_NO_PAD.encode([7_u8; 32]),
                "originalSourceDeviceId": "device-01",
                "originalActiveLeaseEpoch": 7,
                "outcome": "absent",
                "reason": "postcondition_pending",
            }),
            // Non-delete action with absent + null reason
            json!({
                "schemaVersion": 2,
                "stage": "reconciled",
                "platform": "afternic",
                "capability": "afternic:marketplace:observe",
                "actionKind": "reprice_listing",
                "operationId": "00000000-0000-4000-8000-000000000001",
                "operationItemId": "00000000-0000-4000-8000-000000000002",
                "attemptId": "00000000-0000-4000-8000-000000000003",
                "originalExecutionFactId": "00000000-0000-4000-8000-000000000004",
                "originalExecutionFactDigest": URL_SAFE_NO_PAD.encode([7_u8; 32]),
                "originalSourceDeviceId": "device-01",
                "originalActiveLeaseEpoch": 7,
                "outcome": "absent",
                "reason": Value::Null,
            }),
        ];
        for payload in bad_payloads {
            let mut event = json!({
                "schemaVersion": 1,
                "auditEventId": "00000000-0000-4000-8000-000000000010",
                "auditEventKind": "device",
                "eventType": "runtime_security_lifecycle",
                "accountId": context.account_id,
                "actorKind": "device_service",
                "authorizationSource": "runtime_security_context",
                "targetType": "provider_action_attempt",
                "targetRef": "00000000-0000-4000-8000-000000000003",
                "sourceDeviceId": context.source_device_id,
                "credentialEpoch": context.credential_epoch,
                "chainId": URL_SAFE_NO_PAD.encode([8_u8; 32]),
                "auditSequence": 1,
                "previousHash": base64url_digest(AUDIT_GENESIS),
                "occurredAt": context.occurred_at,
                "signingKeyId": context.signing_key_id,
                "signingKeyVersion": context.signing_key_version,
                "signingKeyPurpose": "device_identity_audit",
                "trustedTimeAnchorId": context.trusted_time_anchor_id,
                "monotonicDeltaMs": context.monotonic_delta_ms,
                "authorizationContextHash": context.authorization_hash,
                "signatureTranscriptVersion": 1,
                "payloadRedacted": payload,
                "scopeKind": "workspace",
                "workspaceId": context.workspace_id,
                "activeLeaseEpoch": context.active_lease_epoch,
            });
            event["eventHash"] = json!(domain_value_digest(AUDIT_HASH_DOMAIN, &event).unwrap());
            let canonical = sign_envelope(
                &mut event,
                AUDIT_DOMAIN,
                EvidenceSignaturePurpose::DeviceAudit,
                &context,
                &mut signer,
            )
            .unwrap();
            let wire = encoded(&event).unwrap();
            assert!(matches!(
                validate_delivery_source(&wire, &canonical, &context, true),
                Err(BusinessDatabaseError::MutationStale)
            ));
        }
    }

    #[test]
    fn empty_workspace_has_no_unattested_attempt() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x62; 32]);
        let db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        assert!(!has_unattested_attempt(db.store.raw_connection(), "workspace-local").unwrap());
    }
}
