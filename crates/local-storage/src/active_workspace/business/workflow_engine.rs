//! Unified attribute-driven durable workflow engine (`DurableWorkflowEngine`, ADR-0036).
//! Replaces per-platform execution state machines with one causal DAG engine backed by
//! `operation_plans`, `operation_plan_steps`, `operations`, `operation_attempts`,
//! `operation_results`, `workflow_step_reconciliations`, `workflow_effective_attempts`,
//! `manual_tasks`, and `provider_action_evidence`.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::capability_resolver::{
    ResolvedPlanStep, ResolvedWorkflowPlan, WorkflowIntentSpec, resolve_workflow_plan,
};
use super::provider_action_evidence::{
    ApprovalStepInput, AuditEmissionReceipt, DispatchClaimReceipt, EvidenceReadFence,
    EvidenceSigner, ExecutionEvidenceContext, ProviderActionKind, check_read_fence,
    connection_evidence_digest, preflight_observation_evidence_digest, random_id, read_fence,
    record_dispatch_claim, record_plan_approval, record_preflight_refused,
    record_preflight_satisfied, record_reconciled, require_no_barrier,
};
use super::provider_connections::{
    DnsZoneScanItem, ImmediateListingAnchorInput, load_connection_tx, next_local_commit_sequence,
    record_dns_verification_txt_digest_tx, record_marketplace_immediate_anchor_tx,
    record_single_dns_zone_observation_for_workflow_tx, validate_nameservers, validate_ts,
};
use super::provider_observations::succeed_zone_binding_tx;
use super::{
    BusinessDatabase, BusinessDatabaseError, DomainProviderBindingReceipt, canonical_wire_value,
    hex_digest, is_uuid_v4, validate_sha256_hex,
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPlanPreviewStep {
    pub step_id: String,
    pub item_id: String,
    pub depends_on_step_id: Option<String>,
    pub ordinal: usize,
    pub entity_id: String,
    pub connection_id: Option<String>,
    pub credential_generation: Option<u64>,
    pub platform: String,
    pub capability: String,
    pub action_kind: Option<ProviderActionKind>,
    pub step_kind: String,
    pub mode: String,
    pub blocked_reason: Option<String>,
    pub manual_instruction_summary: Option<String>,
    pub old_nameservers: Vec<String>,
    pub new_nameservers: Vec<String>,
    pub migrated_record_count: u64,
    pub unmigrated_record_count: u64,
    pub source_observation_missing: bool,
    pub unmigrated_record_types: Vec<String>,
    pub unmigrated_record_warning: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPlanPreview {
    pub plan_id: String,
    pub operation_kind: String,
    pub intent_kind: String,
    pub primary_platform: String,
    pub workflow_risk_level: String,
    pub risk_level: String,
    pub plan_hash: String,
    pub title: String,
    pub expires_at: String,
    pub required_capabilities: Vec<String>,
    pub steps: Vec<WorkflowPlanPreviewStep>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowApprovalReceipt {
    pub plan_id: String,
    pub operation_id: String,
    pub approved_operation_id: Option<String>,
    pub phase: String,
    pub manual_tasks_opened: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowWorkKind {
    DispatchWrite,
    ReconcileRemote,
    ReconcileAndSucceedZone,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkflowWorkItem {
    pub operation_id: String,
    pub plan_id: String,
    pub item_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub ordinal: usize,
    pub kind: WorkflowWorkKind,
    pub entity_id: String,
    pub connection_id: String,
    pub credential_generation: Option<u64>,
    pub platform: String,
    pub capability: String,
    pub action_kind: Option<ProviderActionKind>,
    pub step_kind: String,
    pub terms_digest: String,
    pub payload: Value,
    pub parent_item_id: Option<String>,
    pub parent_output: Option<Value>,
    pub provider_request_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkflowClaimOutcome {
    Claimed(DispatchClaimReceipt),
    RefusedConnectionChanged(AuditEmissionReceipt),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImmediateListingAnchorUpdate<'a> {
    pub listing_status: &'a str,
    pub currency: Option<&'a str>,
    pub amount: Option<&'a str>,
    pub for_sale: Option<bool>,
    pub fixed_price: Option<bool>,
    pub observed_at: &'a str,
    pub provider_version_token: &'a str,
    pub external_listing_id: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedTxtDigestUpdate<'a> {
    pub record_name_ascii: &'a str,
    pub txt_value: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkflowDispatchOutcome<'a> {
    WaitingRemote {
        next_retry_at: &'a str,
        provider_request_id: Option<&'a str>,
        runtime_output: Option<&'a Value>,
    },
    OutcomeUnknown {
        next_retry_at: &'a str,
        error_code: Option<&'a str>,
    },
    Succeeded {
        outcome: &'a str,
        reason: Option<&'a str>,
        runtime_output: Option<&'a Value>,
        immediate_anchor: Option<ImmediateListingAnchorUpdate<'a>>,
        verified_txt: Option<VerifiedTxtDigestUpdate<'a>>,
    },
    FailedFinal {
        outcome: &'a str,
        reason: Option<&'a str>,
        error_code: &'a str,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkflowReconcileOutcome<'a> {
    StillPending {
        next_retry_at: &'a str,
        outcome: &'a str,
        reason: Option<&'a str>,
        provider_request_id: Option<&'a str>,
        runtime_output: Option<&'a Value>,
    },
    Succeeded {
        outcome: &'a str,
        reason: Option<&'a str>,
        runtime_output: Option<&'a Value>,
        immediate_anchor: Option<ImmediateListingAnchorUpdate<'a>>,
        verified_txt: Option<VerifiedTxtDigestUpdate<'a>>,
    },
    FailedFinal {
        outcome: &'a str,
        reason: Option<&'a str>,
        error_code: &'a str,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ZoneSuccessionOutcome {
    PendingPropagation { next_retry_at: String },
    Succeeded(Box<DomainProviderBindingReceipt>),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenManualTaskRecord {
    pub task_id: String,
    pub plan_id: String,
    pub operation_id: String,
    pub item_id: String,
    pub step_id: String,
    pub entity_id: String,
    pub platform: String,
    pub connection_id: Option<String>,
    pub task_kind: String,
    pub status: String,
    pub instruction_summary: String,
    pub target_nameservers: Vec<String>,
    pub verification_record: Option<Value>,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowStepStatus {
    pub step_id: String,
    pub item_id: String,
    pub depends_on_step_id: Option<String>,
    pub ordinal: usize,
    pub entity_id: String,
    pub connection_id: Option<String>,
    pub platform: String,
    pub capability: String,
    pub step_kind: String,
    pub mode: String,
    pub effective_status: String,
    pub reconcile_outcome: Option<String>,
    pub reconcile_reason: Option<String>,
    pub blocked_reason: Option<String>,
    pub manual_instruction_summary: Option<String>,
    pub old_nameservers: Vec<String>,
    pub new_nameservers: Vec<String>,
    pub migrated_record_count: u64,
    pub unmigrated_record_count: u64,
    pub source_observation_missing: bool,
    pub unmigrated_record_warning: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPlanStatus {
    pub plan_id: String,
    pub operation_id: Option<String>,
    pub intent_kind: String,
    pub operation_kind: String,
    pub primary_platform: String,
    pub workflow_risk_level: String,
    pub plan_phase: String,
    pub operation_phase: Option<String>,
    pub high_risk_acknowledged: bool,
    pub title: String,
    pub expires_at: Option<String>,
    pub created_at: String,
    pub approved_at: Option<String>,
    pub completed_at: Option<String>,
    pub steps: Vec<WorkflowStepStatus>,
}

#[derive(Clone)]
struct StoredStepRow {
    step_id: String,
    item_id: String,
    attempt_id: String,
    depends_on_step_id: Option<String>,
    entity_id: String,
    connection_id: Option<String>,
    credential_generation: Option<u64>,
    platform: String,
    capability: String,
    action_kind: Option<ProviderActionKind>,
    mode: String,
    manual_instruction_summary: Option<String>,
    target_digest: String,
    terms_digest: String,
    parent_terms_digest: Option<String>,
    payload: Value,
    new_nameservers: Vec<String>,
}

fn validate_uuid(id: &str) -> Result<(), BusinessDatabaseError> {
    if is_uuid_v4(id) {
        Ok(())
    } else {
        Err(BusinessDatabaseError::InvalidInput)
    }
}

fn compute_plan_hash(plan: &ResolvedWorkflowPlan) -> Result<String, BusinessDatabaseError> {
    let steps_val: Vec<Value> = plan
        .steps
        .iter()
        .map(|s| {
            json!({
                "stepId": s.step_id,
                "itemId": s.item_id,
                "dependsOnStepId": s.depends_on_step_id,
                "ordinal": s.ordinal,
                "entityId": s.entity_id,
                "connectionId": s.connection_id,
                "credentialGeneration": s.credential_generation,
                "platform": s.platform,
                "capability": s.capability,
                "actionKind": s.action_kind.map(ProviderActionKind::as_str),
                "stepKind": s.step_kind,
                "mode": s.mode,
                "targetDigest": s.target_digest,
                "termsDigest": s.terms_digest,
                "parentTermsDigest": s.parent_terms_digest,
                "requestDigest": s.request_digest_hex,
                "oldNameservers": s.old_nameservers,
                "newNameservers": s.new_nameservers,
                "migratedRecordCount": s.migrated_record_count,
                "unmigratedRecordCount": s.unmigrated_record_count,
                "sourceObservationMissing": s.source_observation_missing,
            })
        })
        .collect();
    let envelope = json!({
        "schemaVersion": 2,
        "intentKind": plan.intent_kind,
        "operationKind": plan.operation_kind,
        "primaryPlatform": plan.primary_platform,
        "workflowRiskLevel": plan.workflow_risk_level,
        "planRiskLevel": plan.plan_risk_level,
        "title": plan.title,
        "requiredCapabilities": plan.required_capabilities,
        "steps": steps_val,
    });
    let canonical =
        canonical_wire_value(&envelope).map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&Sha256::digest(&canonical)))
}

fn to_preview_step(s: &ResolvedPlanStep) -> WorkflowPlanPreviewStep {
    WorkflowPlanPreviewStep {
        step_id: s.step_id.clone(),
        item_id: s.item_id.clone(),
        depends_on_step_id: s.depends_on_step_id.clone(),
        ordinal: s.ordinal,
        entity_id: s.entity_id.clone(),
        connection_id: s.connection_id.clone(),
        credential_generation: s.credential_generation,
        platform: s.platform.clone(),
        capability: s.capability.clone(),
        action_kind: s.action_kind,
        step_kind: s.step_kind.to_owned(),
        mode: s.mode.to_owned(),
        blocked_reason: s.blocked_reason.clone(),
        manual_instruction_summary: s.manual_instruction_summary.clone(),
        old_nameservers: s.old_nameservers.clone(),
        new_nameservers: s.new_nameservers.clone(),
        migrated_record_count: s.migrated_record_count,
        unmigrated_record_count: s.unmigrated_record_count,
        source_observation_missing: s.source_observation_missing,
        unmigrated_record_types: s.unmigrated_record_types.clone(),
        unmigrated_record_warning: s.unmigrated_record_warning.clone(),
    }
}

fn clamp_timestamp<'a>(candidate: &'a str, floor: Option<&'a str>) -> &'a str {
    match floor {
        Some(f) if candidate < f => f,
        _ => candidate,
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "the column list, positional row type, and validated projection must be read together"
)]
fn load_plan_steps_tx(
    tx: &Connection,
    workspace_id: &str,
    plan_id: &str,
) -> Result<Vec<StoredStepRow>, BusinessDatabaseError> {
    type RawStep = (
        String,
        String,
        String,
        Option<String>,
        String,
        Option<String>,
        Option<i64>,
        String,
        String,
        Option<String>,
        String,
        Option<String>,
        String,
        String,
        Option<String>,
        String,
        String,
    );
    let mut stmt = tx
        .prepare(
            "SELECT s.step_id, s.item_id, coalesce(i.field_path, ''), s.depends_on_step_id,
                    s.entity_id, s.connection_id, s.credential_generation,
                    s.platform, s.capability, s.action_kind, s.mode,
                    s.manual_instruction_summary, s.target_digest, s.terms_digest,
                    s.parent_terms_digest, s.payload_json, s.new_nameservers_json
             FROM operation_plan_steps s
             JOIN operation_plan_items i
               ON i.workspace_id = s.workspace_id AND i.plan_id = s.plan_id AND i.item_id = s.item_id
             WHERE s.workspace_id = ?1 AND s.plan_id = ?2
             ORDER BY s.ordinal ASC",
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let rows = stmt
        .query_map(params![workspace_id, plan_id], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
                r.get(10)?,
                r.get(11)?,
                r.get(12)?,
                r.get(13)?,
                r.get(14)?,
                r.get(15)?,
                r.get(16)?,
            ))
        })
        .map_err(|_| BusinessDatabaseError::StorageRejected)?
        .collect::<Result<Vec<RawStep>, _>>()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let credential_generation = row
            .6
            .map(u64::try_from)
            .transpose()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let action_kind = row
            .9
            .as_deref()
            .map(ProviderActionKind::parse)
            .transpose()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let payload: Value =
            serde_json::from_str(&row.15).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let new_nameservers: Vec<String> =
            serde_json::from_str(&row.16).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let attempt_id = if row.2.is_empty() {
            random_id()?
        } else {
            row.2
        };
        out.push(StoredStepRow {
            step_id: row.0,
            item_id: row.1,
            attempt_id,
            depends_on_step_id: row.3,
            entity_id: row.4,
            connection_id: row.5,
            credential_generation,
            platform: row.7,
            capability: row.8,
            action_kind,
            mode: row.10,
            manual_instruction_summary: row.11,
            target_digest: row.12,
            terms_digest: row.13,
            parent_terms_digest: row.14,
            payload,
            new_nameservers,
        });
    }
    Ok(out)
}

fn next_result_version_tx(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    item_id: &str,
) -> Result<i64, BusinessDatabaseError> {
    tx.query_row(
        "SELECT coalesce(max(result_version), 0) + 1
         FROM operation_results
         WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3",
        params![workspace_id, operation_id, item_id],
        |r| r.get(0),
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)
}

#[expect(
    clippy::too_many_arguments,
    reason = "inserts versioned append-only result JSON with optional evidence digest"
)]
fn insert_operation_result_tx(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    plan_id: &str,
    item_id: &str,
    outcome: &str,
    result_value: &Value,
    evidence_digest: Option<&str>,
    observed_at: &str,
) -> Result<(), BusinessDatabaseError> {
    let version = next_result_version_tx(tx, workspace_id, operation_id, item_id)?;
    let encoded =
        serde_json::to_string(result_value).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    tx.execute(
        "INSERT INTO operation_results
         (workspace_id, operation_id, plan_id, item_id, attempt_number, result_version,
          outcome, result_json, evidence_digest, observed_at)
         VALUES (?1,?2,?3,?4,1,?5,?6,?7,?8,?9)",
        params![
            workspace_id,
            operation_id,
            plan_id,
            item_id,
            version,
            outcome,
            encoded,
            evidence_digest,
            observed_at,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "persists append-only reconciliation state and runtime output without mutating completed attempt row"
)]
fn append_reconciliation_row_tx(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    item_id: &str,
    effective_status: &str,
    reconcile_outcome: Option<&str>,
    reconcile_reason: Option<&str>,
    next_retry_at: Option<&str>,
    observed_at: &str,
    audit_event_id: Option<&str>,
    evidence_digest: Option<&str>,
    runtime_output: Option<&Value>,
) -> Result<(), BusinessDatabaseError> {
    let next_seq: i64 = tx
        .query_row(
            "SELECT coalesce(max(sequence), 0) + 1
             FROM workflow_step_reconciliations
             WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3",
            params![workspace_id, operation_id, item_id],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let out_json = runtime_output
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| BusinessDatabaseError::InvalidInput)?;
    tx.execute(
        "INSERT INTO workflow_step_reconciliations
         (workspace_id, operation_id, item_id, attempt_number, sequence, effective_status,
          reconcile_outcome, reconcile_reason, next_retry_at, observed_at, audit_event_id,
          evidence_digest, runtime_output_json)
         VALUES (?1,?2,?3,1,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params![
            workspace_id,
            operation_id,
            item_id,
            next_seq,
            effective_status,
            reconcile_outcome,
            reconcile_reason,
            next_retry_at,
            observed_at,
            audit_event_id,
            evidence_digest,
            out_json,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

fn load_latest_step_output_tx(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    item_id: &str,
) -> Result<Option<Value>, BusinessDatabaseError> {
    let rec_raw: Option<String> = tx
        .query_row(
            "SELECT runtime_output_json FROM workflow_step_reconciliations
             WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3
               AND runtime_output_json IS NOT NULL
             ORDER BY sequence DESC LIMIT 1",
            params![workspace_id, operation_id, item_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    if let Some(s) = rec_raw {
        return serde_json::from_str(&s)
            .map(Some)
            .map_err(|_| BusinessDatabaseError::StorageRejected);
    }
    let raw: Option<String> = tx
        .query_row(
            "SELECT result_json FROM operation_results
             WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3
             ORDER BY result_version DESC LIMIT 1",
            params![workspace_id, operation_id, item_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    raw.map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(|_| BusinessDatabaseError::StorageRejected)
}

fn open_manual_task_for_step_tx(
    tx: &Connection,
    workspace_id: &str,
    plan_id: &str,
    operation_id: &str,
    step: &StoredStepRow,
    parent_output: Option<&Value>,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let reason = step.payload.get("reason").and_then(Value::as_str);
    let (task_kind, target_ns, verification_rec) =
        if step.payload.get("recordKind").and_then(Value::as_str) == Some("txt") {
            let rec = parent_output
                .and_then(|v| v.get("verificationRecord"))
                .cloned()
                .or_else(|| step.payload.get("verificationRecord").cloned());
            ("dns_verification_txt", Vec::new(), rec)
        } else if matches!(
            reason,
            Some("official_api_absent" | "missing_registrar_write_scope" | "external_registrar")
        ) || step.capability.contains("registrar")
        {
            let parent_ns = parent_output
                .and_then(|v| v.get("newNameservers"))
                .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| step.new_nameservers.clone());
            ("nameserver_switch", parent_ns, None)
        } else {
            ("registrar_action", step.new_nameservers.clone(), None)
        };

    let summary_raw = step
        .manual_instruction_summary
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("Complete manual action at provider console and recheck.");
    let summary: String = summary_raw.chars().take(500).collect();
    let target_ns_json =
        serde_json::to_string(&target_ns).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    let ver_json = verification_rec
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| BusinessDatabaseError::InvalidInput)?;
    let task_id = random_id()?;
    tx.execute(
        "INSERT INTO manual_tasks
         (workspace_id, task_id, plan_id, operation_id, item_id, step_id, entity_id,
          platform, connection_id, task_kind, status, instruction_summary,
          target_nameservers_json, verification_record_json, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'open',?11,?12,?13,?14)",
        params![
            workspace_id,
            task_id,
            plan_id,
            operation_id,
            step.item_id,
            step.step_id,
            step.entity_id,
            step.platform,
            step.connection_id,
            task_kind,
            summary,
            target_ns_json,
            ver_json,
            at,
        ],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "single transaction cascades manual-task openings and parent-failure cancellations down DAG"
)]
fn cascade_blocked_and_manual_children_tx(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    plan_id: &str,
    at: &str,
    context: Option<&ExecutionEvidenceContext>,
    signer: Option<&mut EvidenceSigner<'_>>,
) -> Result<(), BusinessDatabaseError> {
    type Row = (
        String,
        String,
        String,
        Option<String>,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        String,
        String,
        String,
        String,
    );
    let mut signer = signer;
    loop {
        let mut progressed = false;
        let mut stmt = tx
            .prepare(
                "SELECT c.item_id, c.step_id, c.mode, c.action_kind, c.platform, c.capability,
                        c.entity_id, c.connection_id, c.manual_instruction_summary,
                        c.payload_json, c.new_nameservers_json, p.item_id, pe.effective_status
                 FROM operation_plan_steps c
                 JOIN operation_attempts ca
                   ON ca.workspace_id = c.workspace_id AND ca.operation_id = ?2
                  AND ca.plan_id = c.plan_id AND ca.item_id = c.item_id AND ca.attempt_number = 1
                 JOIN operation_plan_steps p
                   ON p.workspace_id = c.workspace_id AND p.plan_id = c.plan_id
                  AND p.step_id = c.depends_on_step_id
                 JOIN workflow_effective_attempts pe
                   ON pe.workspace_id = c.workspace_id AND pe.operation_id = ?2
                  AND pe.plan_id = c.plan_id AND pe.item_id = p.item_id AND pe.attempt_number = 1
                 WHERE c.workspace_id = ?1 AND c.plan_id = ?3
                   AND ca.status = 'queued'
                   AND pe.effective_status IN ('failed_final', 'cancelled', 'rolled_back', 'succeeded')
                 ORDER BY c.ordinal ASC",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let candidates = stmt
            .query_map(params![workspace_id, operation_id, plan_id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                ))
            })
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<Row>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        drop(stmt);

        for row in candidates {
            let (
                item_id,
                step_id,
                mode,
                action_kind_opt,
                platform,
                capability,
                entity_id,
                connection_id,
                manual_summary,
                payload_json,
                new_ns_json,
                parent_item_id,
                parent_status,
            ) = row;
            if parent_status == "succeeded" {
                if mode == "manual_fallback" {
                    let payload: Value = serde_json::from_str(&payload_json)
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let new_nameservers: Vec<String> = serde_json::from_str(&new_ns_json)
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let parent_out = load_latest_step_output_tx(
                        tx,
                        workspace_id,
                        operation_id,
                        &parent_item_id,
                    )?;
                    tx.execute(
                        "UPDATE operation_attempts
                         SET status = 'manual_action_required', started_at = ?1, completed_at = NULL
                         WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4
                           AND attempt_number = 1 AND status = 'queued'",
                        params![at, workspace_id, operation_id, item_id],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let step_stub = StoredStepRow {
                        step_id,
                        item_id: item_id.clone(),
                        attempt_id: String::new(),
                        depends_on_step_id: None,
                        entity_id,
                        connection_id,
                        credential_generation: None,
                        platform,
                        capability,
                        action_kind: None,
                        mode,
                        manual_instruction_summary: manual_summary,
                        target_digest: String::new(),
                        terms_digest: String::new(),
                        parent_terms_digest: None,
                        payload,
                        new_nameservers,
                    };
                    open_manual_task_for_step_tx(
                        tx,
                        workspace_id,
                        plan_id,
                        operation_id,
                        &step_stub,
                        parent_out.as_ref(),
                        at,
                    )?;
                    insert_operation_result_tx(
                        tx,
                        workspace_id,
                        operation_id,
                        plan_id,
                        &item_id,
                        "manual_action_required",
                        &json!({ "status": "manual_action_required" }),
                        None,
                        at,
                    )?;
                    progressed = true;
                }
                continue;
            }

            // Parent ended unsuccessfully -> cascade failure/cancellation down DAG
            if mode == "automatic" && action_kind_opt.is_some() {
                if let (Some(ctx), Some(sig)) = (context, signer.as_deref_mut()) {
                    let receipt = record_preflight_refused(
                        tx,
                        ctx,
                        operation_id,
                        &item_id,
                        "parent_step_failed",
                        sig,
                    )?;
                    tx.execute(
                        "UPDATE operation_attempts
                         SET status = 'failed_final', started_at = ?1, completed_at = ?1,
                             error_code = 'parent_step_failed', next_retry_at = NULL
                         WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4
                           AND attempt_number = 1 AND status = 'queued'",
                        params![at, workspace_id, operation_id, item_id],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    insert_operation_result_tx(
                        tx,
                        workspace_id,
                        operation_id,
                        plan_id,
                        &item_id,
                        "failed_final",
                        &json!({
                            "status": "failed_final",
                            "reason": "parent_step_failed",
                            "auditEventId": receipt.audit_event_id,
                        }),
                        Some(&receipt.audit_event_hash),
                        at,
                    )?;
                    progressed = true;
                }
            } else {
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'cancelled', started_at = ?1, completed_at = ?1,
                         error_code = 'parent_step_failed', next_retry_at = NULL
                     WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4
                       AND attempt_number = 1 AND status = 'queued'",
                    params![at, workspace_id, operation_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    tx,
                    workspace_id,
                    operation_id,
                    plan_id,
                    &item_id,
                    "cancelled",
                    &json!({
                        "status": "cancelled",
                        "reason": "parent_step_failed",
                    }),
                    None,
                    at,
                )?;
                progressed = true;
            }
        }
        if !progressed {
            break;
        }
    }
    Ok(())
}

fn refresh_operation_completion_tx(
    tx: &Connection,
    workspace_id: &str,
    operation_id: &str,
    plan_id: &str,
    at: &str,
) -> Result<(), BusinessDatabaseError> {
    let (total, unresolved, failures, cancels, op_started): (
        i64,
        i64,
        i64,
        i64,
        Option<String>,
    ) = tx
        .query_row(
            "SELECT
               count(*),
               coalesce(sum(effective_status IN ('queued','running','waiting_remote','manual_action_required','failed_retryable','outcome_unknown')), 0),
               coalesce(sum(effective_status = 'failed_final'), 0),
               coalesce(sum(effective_status = 'cancelled'), 0),
               (SELECT started_at FROM operations WHERE workspace_id = ?1 AND operation_id = ?2)
             FROM workflow_effective_attempts
             WHERE workspace_id = ?1 AND operation_id = ?2 AND attempt_number = 1",
            params![workspace_id, operation_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    if total == 0 || unresolved > 0 {
        return Ok(());
    }
    let op_phase = if failures > 0 {
        "partially_failed"
    } else if cancels == total {
        "cancelled"
    } else {
        "completed"
    };
    let done_at = clamp_timestamp(at, op_started.as_deref());
    tx.execute(
        "UPDATE operations
         SET phase = ?1, completed_at = ?2
         WHERE workspace_id = ?3 AND operation_id = ?4
           AND phase IN ('queued', 'running')",
        params![op_phase, done_at, workspace_id, operation_id],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    tx.execute(
        "UPDATE operation_plans
         SET phase = 'completed'
         WHERE workspace_id = ?1 AND plan_id = ?2 AND phase = 'executing'",
        params![workspace_id, plan_id],
    )
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(())
}

fn load_active_connection_for_write_check(
    tx: &Connection,
    workspace_id: &str,
    connection_id: &str,
    expected_generation: u64,
    required_capability: &str,
) -> bool {
    let Ok(conn) = load_connection_tx(tx, workspace_id, connection_id) else {
        return false;
    };
    conn.lifecycle_status == "active"
        && conn.credential_use_state == "active"
        && conn.validation_status == "valid"
        && conn.credential_generation == expected_generation
        && conn
            .granted_capabilities
            .iter()
            .any(|c| c == required_capability)
}

fn load_active_connection_for_observe_check(
    tx: &Connection,
    workspace_id: &str,
    connection_id: &str,
    observe_capability: &str,
) -> bool {
    let Ok(conn) = load_connection_tx(tx, workspace_id, connection_id) else {
        return false;
    };
    conn.lifecycle_status == "active"
        && conn.credential_use_state == "active"
        && conn.validation_status == "valid"
        && conn
            .granted_capabilities
            .iter()
            .any(|c| c == observe_capability)
}

#[expect(
    clippy::too_many_arguments,
    reason = "commits immediate listing anchor and TXT verification digest atomically on step completion"
)]
fn finalize_succeeded_side_effects_tx(
    tx: &rusqlite::Transaction<'_>,
    workspace_id: &str,
    platform: &str,
    connection_id: &str,
    entity_id: &str,
    at: &str,
    anchor: Option<&ImmediateListingAnchorUpdate<'_>>,
    verified_txt: Option<&VerifiedTxtDigestUpdate<'_>>,
) -> Result<(), BusinessDatabaseError> {
    if let Some(a) = anchor {
        validate_ts(a.observed_at)?;
        record_marketplace_immediate_anchor_tx(
            tx,
            workspace_id,
            &ImmediateListingAnchorInput {
                platform,
                connection_id,
                entity_id,
                listing_status: a.listing_status,
                currency: a.currency,
                amount: a.amount,
                for_sale: a.for_sale,
                fixed_price: a.fixed_price,
                observed_at: a.observed_at,
                provider_version_token: a.provider_version_token,
                external_listing_id: a.external_listing_id,
            },
        )?;
    }
    if let Some(txt) = verified_txt {
        if txt.record_name_ascii.is_empty()
            || txt.record_name_ascii.len() > 253
            || txt.txt_value.is_empty()
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        record_dns_verification_txt_digest_tx(
            tx,
            workspace_id,
            entity_id,
            platform,
            connection_id,
            txt.record_name_ascii,
            txt.txt_value,
            at,
        )?;
    }
    Ok(())
}

impl BusinessDatabase {
    #[expect(
        clippy::too_many_lines,
        reason = "single immediate transaction resolves and snapshots full workflow plan DAG"
    )]
    pub(crate) fn preview_workflow_plan_guarded(
        &mut self,
        intent: &WorkflowIntentSpec,
        at: &str,
        expires_at: &str,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<WorkflowPlanPreview, BusinessDatabaseError> {
        validate_ts(at)?;
        validate_ts(expires_at)?;
        if expires_at <= at {
            return Err(BusinessDatabaseError::InvalidInput);
        }

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let resolved = resolve_workflow_plan(&tx, &self.workspace_id, intent)?;
        let actionable_count = resolved
            .steps
            .iter()
            .filter(|s| s.mode != "blocked")
            .count();
        if actionable_count == 0 {
            return Err(BusinessDatabaseError::ProviderBindingUnavailable);
        }

        let plan_id = random_id()?;
        let plan_hash = compute_plan_hash(&resolved)?;
        let seq = next_local_commit_sequence(&tx, at)?;
        let req_caps_json = serde_json::to_string(&resolved.required_capabilities)
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let item_count =
            i64::try_from(resolved.steps.len()).map_err(|_| BusinessDatabaseError::InvalidInput)?;

        tx.execute(
            "INSERT INTO operation_plans
             (workspace_id, plan_id, operation_kind, plan_hash, title, phase, risk_level,
              item_count, created_at, expires_at, local_commit_sequence, intent_kind,
              primary_platform, workflow_risk_level, required_capabilities_json,
              high_risk_acknowledged)
             VALUES (?1,?2,?3,?4,?5,'awaiting_approval',?6,?7,?8,?9,?10,?11,?12,?13,?14,0)",
            params![
                self.workspace_id,
                plan_id,
                resolved.operation_kind,
                plan_hash,
                resolved.title,
                resolved.plan_risk_level,
                item_count,
                at,
                expires_at,
                seq,
                resolved.intent_kind,
                resolved.primary_platform,
                resolved.workflow_risk_level,
                req_caps_json,
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        for step in &resolved.steps {
            let ordinal_i64 =
                i64::try_from(step.ordinal).map_err(|_| BusinessDatabaseError::InvalidInput)?;
            let exec_mode = match step.mode {
                "automatic" => "automatic",
                "manual_fallback" => "manual",
                _ => "unsupported",
            };
            let inclusion = if step.mode == "blocked" {
                "excluded"
            } else {
                "included"
            };
            let precondition_json = serde_json::to_string(&json!({
                "schemaVersion": 2,
                "platform": step.platform,
                "credentialGeneration": step.credential_generation,
                "requestDigest": step.request_digest_hex,
            }))
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;
            let new_value_json = serde_json::to_string(&step.payload)
                .map_err(|_| BusinessDatabaseError::InvalidInput)?;
            let old_ns_json = serde_json::to_string(&step.old_nameservers)
                .map_err(|_| BusinessDatabaseError::InvalidInput)?;
            let new_ns_json = serde_json::to_string(&step.new_nameservers)
                .map_err(|_| BusinessDatabaseError::InvalidInput)?;

            tx.execute(
                "INSERT INTO operation_plan_items
                 (workspace_id, plan_id, item_id, ordinal, entity_id, connection_id,
                  capability, field_path, old_value_json, new_value_json, precondition_json,
                  risk_level, execution_mode, inclusion_status)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,NULL,?9,?10,?11,?12,?13)",
                params![
                    self.workspace_id,
                    plan_id,
                    step.item_id,
                    ordinal_i64,
                    step.entity_id,
                    step.connection_id,
                    step.capability,
                    step.attempt_id,
                    new_value_json,
                    precondition_json,
                    resolved.plan_risk_level,
                    exec_mode,
                    inclusion,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

            tx.execute(
                "INSERT INTO operation_plan_steps
                 (workspace_id, plan_id, item_id, step_id, depends_on_step_id, ordinal,
                  entity_id, connection_id, credential_generation, platform, capability,
                  action_kind, step_kind, mode, blocked_reason, manual_instruction_summary,
                  target_digest, terms_digest, parent_terms_digest, payload_json,
                  old_nameservers_json, new_nameservers_json, migrated_record_count,
                  unmigrated_record_count, source_observation_missing, unmigrated_record_warning)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26)",
                params![
                    self.workspace_id,
                    plan_id,
                    step.item_id,
                    step.step_id,
                    step.depends_on_step_id,
                    ordinal_i64,
                    step.entity_id,
                    step.connection_id,
                    step.credential_generation.map(i64::try_from).transpose().map_err(|_| BusinessDatabaseError::InvalidInput)?,
                    step.platform,
                    step.capability,
                    step.action_kind.map(ProviderActionKind::as_str),
                    step.step_kind,
                    step.mode,
                    step.blocked_reason,
                    step.manual_instruction_summary,
                    step.target_digest,
                    step.terms_digest,
                    step.parent_terms_digest,
                    new_value_json,
                    old_ns_json,
                    new_ns_json,
                    i64::try_from(step.migrated_record_count).map_err(|_| BusinessDatabaseError::InvalidInput)?,
                    i64::try_from(step.unmigrated_record_count).map_err(|_| BusinessDatabaseError::InvalidInput)?,
                    i64::from(step.source_observation_missing),
                    step.unmigrated_record_warning,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        }

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(WorkflowPlanPreview {
            plan_id,
            operation_kind: resolved.operation_kind,
            intent_kind: resolved.intent_kind.to_owned(),
            primary_platform: resolved.primary_platform,
            workflow_risk_level: resolved.workflow_risk_level.to_owned(),
            risk_level: resolved.plan_risk_level.to_owned(),
            plan_hash,
            title: resolved.title,
            expires_at: expires_at.to_owned(),
            required_capabilities: resolved.required_capabilities,
            steps: resolved.steps.iter().map(to_preview_step).collect(),
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "atomically validates live connections, signs V2 approval, and enqueues DAG steps"
    )]
    pub(crate) fn approve_workflow_plan_guarded(
        &mut self,
        plan_id: &str,
        expected_plan_hash: &str,
        high_risk_acknowledged: bool,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<WorkflowApprovalReceipt, BusinessDatabaseError> {
        type ApprovedPlanRow = (
            String,
            String,
            Option<String>,
            String,
            Option<String>,
            String,
        );
        validate_uuid(plan_id)?;
        validate_sha256_hex(expected_plan_hash)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        require_no_barrier(&tx, &self.workspace_id)?;

        let row: Option<ApprovedPlanRow> = tx
            .query_row(
                "SELECT phase, plan_hash, expires_at, coalesce(intent_kind, operation_kind),
                        primary_platform, coalesce(workflow_risk_level, 'low')
                 FROM operation_plans
                 WHERE workspace_id = ?1 AND plan_id = ?2",
                params![self.workspace_id, plan_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some((phase, stored_hash, expires_at, intent_kind, primary_opt, wf_risk)) = row else {
            return Err(BusinessDatabaseError::MutationStale);
        };
        if phase != "awaiting_approval"
            || stored_hash != expected_plan_hash
            || expires_at.as_deref().is_some_and(|exp| exp <= at)
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        if wf_risk == "high" && !high_risk_acknowledged {
            return Err(BusinessDatabaseError::InvalidInput);
        }

        let steps = load_plan_steps_tx(&tx, &self.workspace_id, plan_id)?;
        let mut by_step_id: BTreeMap<String, &StoredStepRow> = BTreeMap::new();
        for s in &steps {
            by_step_id.insert(s.step_id.clone(), s);
        }
        for s in &steps {
            if s.mode == "automatic"
                && let (Some(conn_id), Some(cred_gen)) =
                    (s.connection_id.as_deref(), s.credential_generation)
            {
                let req_cap = match s.action_kind {
                    Some(ak) => ak.write_capability(&s.platform),
                    None => s.capability.clone(),
                };
                if !load_active_connection_for_write_check(
                    &tx,
                    &self.workspace_id,
                    conn_id,
                    cred_gen,
                    &req_cap,
                ) {
                    return Err(BusinessDatabaseError::MutationStale);
                }
            }
        }

        let primary_platform = primary_opt
            .or_else(|| steps.first().map(|s| s.platform.clone()))
            .ok_or(BusinessDatabaseError::MutationStale)?;

        tx.execute(
            "UPDATE operation_plans
             SET phase = 'approved', approved_at = ?1, high_risk_acknowledged = ?2
             WHERE workspace_id = ?3 AND plan_id = ?4 AND phase = 'awaiting_approval'",
            params![
                at,
                i64::from(high_risk_acknowledged),
                self.workspace_id,
                plan_id
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let operation_id = random_id()?;
        let seq = next_local_commit_sequence(&tx, at)?;
        tx.execute(
            "INSERT INTO operations
             (workspace_id, operation_id, plan_id, idempotency_key, phase,
              requested_at, local_commit_sequence)
             VALUES (?1,?2,?3,?3,'queued',?4,?5)",
            params![self.workspace_id, operation_id, plan_id, at, seq],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let mut approval_inputs = Vec::new();
        let mut manual_opened = 0usize;

        for s in &steps {
            if s.mode == "blocked" {
                continue;
            }
            let payload_bytes =
                serde_json::to_vec(&s.payload).map_err(|_| BusinessDatabaseError::InvalidInput)?;
            let req_hex = hex_digest(&Sha256::digest(&payload_bytes));
            let is_root_manual = s.mode == "manual_fallback" && s.depends_on_step_id.is_none();
            let initial_status = if is_root_manual {
                "manual_action_required"
            } else {
                "queued"
            };
            let started_at = is_root_manual.then_some(at);
            tx.execute(
                "INSERT INTO operation_attempts
                 (workspace_id, operation_id, plan_id, item_id, attempt_number,
                  status, request_digest, started_at)
                 VALUES (?1,?2,?3,?4,1,?5,?6,?7)",
                params![
                    self.workspace_id,
                    operation_id,
                    plan_id,
                    s.item_id,
                    initial_status,
                    req_hex,
                    started_at,
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

            if is_root_manual {
                manual_opened += 1;
                open_manual_task_for_step_tx(
                    &tx,
                    &self.workspace_id,
                    plan_id,
                    &operation_id,
                    s,
                    None,
                    at,
                )?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    &operation_id,
                    plan_id,
                    &s.item_id,
                    "manual_action_required",
                    &json!({ "status": "manual_action_required" }),
                    None,
                    at,
                )?;
            }

            if s.mode == "automatic"
                && let Some(action_kind) = s.action_kind
            {
                let conn_id = s
                    .connection_id
                    .as_deref()
                    .ok_or(BusinessDatabaseError::MutationStale)?;
                let (parent_item_id, parent_terms_digest) = match s.depends_on_step_id.as_deref() {
                    Some(parent_sid) => {
                        let parent = by_step_id
                            .get(parent_sid)
                            .ok_or(BusinessDatabaseError::StorageRejected)?;
                        (
                            Some(parent.item_id.clone()),
                            Some(
                                s.parent_terms_digest
                                    .clone()
                                    .unwrap_or_else(|| parent.terms_digest.clone()),
                            ),
                        )
                    }
                    None => (None, None),
                };
                approval_inputs.push(ApprovalStepInput {
                    item_id: s.item_id.clone(),
                    attempt_id: s.attempt_id.clone(),
                    platform: s.platform.clone(),
                    action_kind,
                    connection_digest: connection_evidence_digest(
                        &self.workspace_id,
                        conn_id,
                        &s.platform,
                    )?,
                    target_digest: s.target_digest.clone(),
                    terms_digest: s.terms_digest.clone(),
                    parent_item_id,
                    parent_terms_digest,
                });
            }
        }

        let approved_operation_id = if approval_inputs.is_empty() {
            None
        } else {
            Some(record_plan_approval(
                &tx,
                context,
                plan_id,
                &operation_id,
                &intent_kind,
                &primary_platform,
                &stored_hash,
                &approval_inputs,
                signer,
            )?)
        };

        tx.execute(
            "UPDATE operation_plans SET phase = 'executing'
             WHERE workspace_id = ?1 AND plan_id = ?2",
            params![self.workspace_id, plan_id],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        tx.execute(
            "UPDATE operations SET phase = 'running', started_at = ?1
             WHERE workspace_id = ?2 AND operation_id = ?3",
            params![at, self.workspace_id, operation_id],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        refresh_operation_completion_tx(&tx, &self.workspace_id, &operation_id, plan_id, at)?;

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(WorkflowApprovalReceipt {
            plan_id: plan_id.to_owned(),
            operation_id,
            approved_operation_id,
            phase: "executing".to_owned(),
            manual_tasks_opened: manual_opened,
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "cascades readiness and selects next DAG dispatch or reconcile work item atomically"
    )]
    pub(crate) fn next_workflow_work_guarded(
        &mut self,
        operation_id: Option<&str>,
        now: &str,
        allow_write: bool,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<Option<WorkflowWorkItem>, BusinessDatabaseError> {
        type Candidate = (
            String,
            String,
            String,
            String,
            String,
            i64,
            String,
            String,
            Option<i64>,
            String,
            String,
            Option<String>,
            String,
            String,
            String,
            Option<String>,
            Option<String>,
            String,
        );
        if let Some(op_id) = operation_id {
            validate_uuid(op_id)?;
        }
        validate_ts(now)?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let mut op_stmt = tx
            .prepare(
                "SELECT operation_id, plan_id FROM operations
                 WHERE workspace_id = ?1 AND phase = 'running'
                   AND (?2 IS NULL OR operation_id = ?2)
                 ORDER BY requested_at ASC, operation_id ASC",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let running_ops = op_stmt
            .query_map(params![self.workspace_id, operation_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        drop(op_stmt);

        for (op_id, p_id) in &running_ops {
            cascade_blocked_and_manual_children_tx(
                &tx,
                &self.workspace_id,
                op_id,
                p_id,
                now,
                Some(context),
                Some(signer),
            )?;
            refresh_operation_completion_tx(&tx, &self.workspace_id, op_id, p_id, now)?;
        }

        let row: Option<Candidate> = tx
            .query_row(
                "SELECT o.operation_id, o.plan_id, s.item_id, s.step_id, coalesce(i.field_path, s.item_id),
                        s.ordinal, s.entity_id, s.connection_id, s.credential_generation,
                        s.platform, s.capability, s.action_kind, s.step_kind, s.terms_digest,
                        s.payload_json, p.item_id, a.provider_request_id, a.effective_status
                 FROM workflow_effective_attempts a
                 JOIN operations o
                   ON o.workspace_id = a.workspace_id AND o.operation_id = a.operation_id
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 JOIN operation_plan_items i
                   ON i.workspace_id = s.workspace_id AND i.plan_id = s.plan_id AND i.item_id = s.item_id
                 LEFT JOIN operation_plan_steps p
                   ON p.workspace_id = s.workspace_id AND p.plan_id = s.plan_id AND p.step_id = s.depends_on_step_id
                 LEFT JOIN workflow_effective_attempts pa
                   ON pa.workspace_id = a.workspace_id AND pa.operation_id = a.operation_id
                  AND pa.plan_id = a.plan_id AND pa.item_id = p.item_id AND pa.attempt_number = 1
                 WHERE a.workspace_id = ?1
                   AND (?2 IS NULL OR a.operation_id = ?2)
                   AND o.phase = 'running'
                   AND a.attempt_number = 1
                   AND s.mode = 'automatic'
                   AND s.connection_id IS NOT NULL
                   AND a.effective_status IN ('queued', 'waiting_remote', 'outcome_unknown')
                   AND (a.effective_next_retry_at IS NULL OR a.effective_next_retry_at <= ?3)
                   AND (s.depends_on_step_id IS NULL OR pa.effective_status = 'succeeded')
                   AND (?4 OR a.effective_status != 'queued' OR s.action_kind IS NULL)
                 ORDER BY
                   CASE WHEN a.effective_status IN ('waiting_remote', 'outcome_unknown') THEN 0 ELSE 1 END ASC,
                   o.requested_at ASC, o.operation_id ASC, s.ordinal ASC
                 LIMIT 1",
                params![self.workspace_id, operation_id, now, allow_write],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                        r.get(13)?,
                        r.get(14)?,
                        r.get(15)?,
                        r.get(16)?,
                        r.get(17)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let item = match row {
            None => None,
            Some(c) => {
                let action_kind =
                    c.11.as_deref()
                        .map(ProviderActionKind::parse)
                        .transpose()
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                let kind = if c.12 == "dns_zone_reconcile_and_succeed" {
                    WorkflowWorkKind::ReconcileAndSucceedZone
                } else if c.17 == "queued" {
                    WorkflowWorkKind::DispatchWrite
                } else {
                    WorkflowWorkKind::ReconcileRemote
                };
                let parent_output = match c.15.as_deref() {
                    Some(pid) => load_latest_step_output_tx(&tx, &self.workspace_id, &c.0, pid)?,
                    None => None,
                };
                Some(WorkflowWorkItem {
                    operation_id: c.0,
                    plan_id: c.1,
                    item_id: c.2,
                    step_id: c.3,
                    attempt_id: c.4,
                    ordinal: usize::try_from(c.5)
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                    kind,
                    entity_id: c.6,
                    connection_id: c.7,
                    credential_generation: c
                        .8
                        .map(u64::try_from)
                        .transpose()
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                    platform: c.9,
                    capability: c.10,
                    action_kind,
                    step_kind: c.12,
                    terms_digest: c.13,
                    payload: serde_json::from_str(&c.14)
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                    parent_item_id: c.15,
                    parent_output,
                    provider_request_id: c.16,
                })
            }
        };

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(item)
    }

    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "verifies connection state, signs V2 dispatch claim, and transitions attempt atomically"
    )]
    pub(crate) fn claim_workflow_step_dispatch_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        workflow_node_id: &str,
        preflight_observation: Option<&Value>,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<WorkflowClaimOutcome, BusinessDatabaseError> {
        type ClaimRow = (
            String,
            Option<String>,
            Option<i64>,
            String,
            Option<String>,
            String,
        );
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        validate_uuid(workflow_node_id)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        require_no_barrier(&tx, &self.workspace_id)?;

        let row: Option<ClaimRow> = tx
            .query_row(
                "SELECT s.plan_id, s.connection_id, s.credential_generation, s.platform,
                        s.action_kind, a.status
                 FROM operation_attempts a
                 JOIN operations o
                   ON o.workspace_id = a.workspace_id AND o.operation_id = a.operation_id
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.operation_id = ?2 AND a.item_id = ?3
                   AND a.attempt_number = 1 AND o.phase = 'running'",
                params![self.workspace_id, operation_id, item_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some((plan_id, conn_id_opt, expected_gen_opt, platform, action_str_opt, status)) = row
        else {
            return Err(BusinessDatabaseError::MutationStale);
        };
        if status != "queued" {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let conn_id = conn_id_opt.ok_or(BusinessDatabaseError::MutationStale)?;
        let expected_gen = expected_gen_opt
            .map(u64::try_from)
            .transpose()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .ok_or(BusinessDatabaseError::MutationStale)?;
        let action_kind = action_str_opt
            .as_deref()
            .map(ProviderActionKind::parse)
            .transpose()
            .map_err(|_| BusinessDatabaseError::MutationStale)?
            .ok_or(BusinessDatabaseError::MutationStale)?;
        let req_cap = action_kind.write_capability(&platform);

        if !load_active_connection_for_write_check(
            &tx,
            &self.workspace_id,
            &conn_id,
            expected_gen,
            &req_cap,
        ) {
            let receipt = record_preflight_refused(
                &tx,
                context,
                operation_id,
                item_id,
                "connection_changed",
                signer,
            )?;
            tx.execute(
                "UPDATE operation_attempts
                 SET status = 'failed_final', started_at = ?1, completed_at = ?1,
                     error_code = 'connection_changed', next_retry_at = NULL
                 WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4
                   AND attempt_number = 1 AND status = 'queued'",
                params![at, self.workspace_id, operation_id, item_id],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            insert_operation_result_tx(
                &tx,
                &self.workspace_id,
                operation_id,
                &plan_id,
                item_id,
                "failed_final",
                &json!({
                    "status": "failed_final",
                    "reason": "connection_changed",
                    "auditEventId": receipt.audit_event_id,
                }),
                Some(&receipt.audit_event_hash),
                at,
            )?;
            cascade_blocked_and_manual_children_tx(
                &tx,
                &self.workspace_id,
                operation_id,
                &plan_id,
                at,
                Some(context),
                Some(signer),
            )?;
            refresh_operation_completion_tx(&tx, &self.workspace_id, operation_id, &plan_id, at)?;
            pre_commit_guard()?;
            tx.commit()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            return Ok(WorkflowClaimOutcome::RefusedConnectionChanged(receipt));
        }

        let obs_digest = preflight_observation
            .map(preflight_observation_evidence_digest)
            .transpose()?;
        let claim = record_dispatch_claim(
            &tx,
            context,
            operation_id,
            item_id,
            workflow_node_id,
            obs_digest.as_deref(),
            signer,
        )?;
        tx.execute(
            "UPDATE operation_attempts
             SET status = 'running', started_at = ?1, next_retry_at = NULL, error_code = NULL,
                 preflight_observation_digest = ?2, original_execution_fact_id = ?3,
                 original_execution_fact_digest = ?4
             WHERE workspace_id = ?5 AND operation_id = ?6 AND item_id = ?7
               AND attempt_number = 1 AND status = 'queued'",
            params![
                at,
                obs_digest,
                claim.execution_fact_id,
                claim.execution_fact_digest,
                self.workspace_id,
                operation_id,
                item_id,
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(WorkflowClaimOutcome::Claimed(claim))
    }

    pub(crate) fn defer_workflow_step_preflight_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        next_retry_at: &str,
        error_code: &str,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<(), BusinessDatabaseError> {
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        validate_ts(next_retry_at)?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let changed = tx
            .execute(
                "UPDATE operation_attempts
                 SET next_retry_at = ?1, error_code = ?2
                 WHERE workspace_id = ?3 AND operation_id = ?4 AND item_id = ?5
                   AND attempt_number = 1 AND status = 'queued'",
                params![
                    next_retry_at,
                    error_code,
                    self.workspace_id,
                    operation_id,
                    item_id
                ],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        if changed != 1 {
            return Err(BusinessDatabaseError::MutationStale);
        }
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    pub(crate) fn refuse_workflow_step_preflight_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        reason: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<AuditEmissionReceipt, BusinessDatabaseError> {
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let (plan_id, status): (String, String) = tx
            .query_row(
                "SELECT plan_id, status FROM operation_attempts
                 WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3 AND attempt_number = 1",
                params![self.workspace_id, operation_id, item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| BusinessDatabaseError::MutationStale)?;
        if status != "queued" {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let receipt =
            record_preflight_refused(&tx, context, operation_id, item_id, reason, signer)?;
        tx.execute(
            "UPDATE operation_attempts
             SET status = 'failed_final', started_at = ?1, completed_at = ?1,
                 error_code = ?2, next_retry_at = NULL
             WHERE workspace_id = ?3 AND operation_id = ?4 AND item_id = ?5 AND attempt_number = 1",
            params![at, reason, self.workspace_id, operation_id, item_id],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        insert_operation_result_tx(
            &tx,
            &self.workspace_id,
            operation_id,
            &plan_id,
            item_id,
            "failed_final",
            &json!({
                "status": "failed_final",
                "reason": reason,
                "auditEventId": receipt.audit_event_id,
            }),
            Some(&receipt.audit_event_hash),
            at,
        )?;
        cascade_blocked_and_manual_children_tx(
            &tx,
            &self.workspace_id,
            operation_id,
            &plan_id,
            at,
            Some(context),
            Some(signer),
        )?;
        refresh_operation_completion_tx(&tx, &self.workspace_id, operation_id, &plan_id, at)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(receipt)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "marks step satisfied during preflight with optional anchor and TXT digest updates"
    )]
    pub(crate) fn satisfy_workflow_step_preflight_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        runtime_output: Option<&Value>,
        immediate_anchor: Option<&ImmediateListingAnchorUpdate<'_>>,
        verified_txt: Option<&VerifiedTxtDigestUpdate<'_>>,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<AuditEmissionReceipt, BusinessDatabaseError> {
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let (plan_id, status, platform, conn_id_opt, entity_id): (
            String,
            String,
            String,
            Option<String>,
            String,
        ) = tx
            .query_row(
                "SELECT a.plan_id, a.status, s.platform, s.connection_id, s.entity_id
                 FROM operation_attempts a
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.operation_id = ?2 AND a.item_id = ?3
                   AND a.attempt_number = 1",
                params![self.workspace_id, operation_id, item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|_| BusinessDatabaseError::MutationStale)?;
        if status != "queued" {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let receipt = record_preflight_satisfied(&tx, context, operation_id, item_id, signer)?;
        tx.execute(
            "UPDATE operation_attempts
             SET status = 'succeeded', started_at = ?1, completed_at = ?1, next_retry_at = NULL
             WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4 AND attempt_number = 1",
            params![at, self.workspace_id, operation_id, item_id],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let mut res_obj = runtime_output.cloned().unwrap_or_else(|| json!({}));
        if let Some(map) = res_obj.as_object_mut() {
            map.insert("auditEventId".to_owned(), json!(receipt.audit_event_id));
            map.insert("status".to_owned(), json!("succeeded"));
        }
        insert_operation_result_tx(
            &tx,
            &self.workspace_id,
            operation_id,
            &plan_id,
            item_id,
            "succeeded",
            &res_obj,
            Some(&receipt.audit_event_hash),
            at,
        )?;
        if let Some(conn_id) = conn_id_opt.as_deref() {
            finalize_succeeded_side_effects_tx(
                &tx,
                &self.workspace_id,
                &platform,
                conn_id,
                &entity_id,
                at,
                immediate_anchor,
                verified_txt,
            )?;
        }
        cascade_blocked_and_manual_children_tx(
            &tx,
            &self.workspace_id,
            operation_id,
            &plan_id,
            at,
            Some(context),
            Some(signer),
        )?;
        refresh_operation_completion_tx(&tx, &self.workspace_id, operation_id, &plan_id, at)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(receipt)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "commits dispatch result, V2 execution evidence, immediate anchors, and DAG cascades atomically"
    )]
    pub(crate) fn record_workflow_step_dispatch_result_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        dispatch_outcome: WorkflowDispatchOutcome<'_>,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<(), BusinessDatabaseError> {
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let (plan_id, status, started_at, platform, conn_id_opt, entity_id): (
            String,
            String,
            Option<String>,
            String,
            Option<String>,
            String,
        ) = tx
            .query_row(
                "SELECT a.plan_id, a.status, a.started_at, s.platform, s.connection_id, s.entity_id
                 FROM operation_attempts a
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.operation_id = ?2 AND a.item_id = ?3
                   AND a.attempt_number = 1",
                params![self.workspace_id, operation_id, item_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .map_err(|_| BusinessDatabaseError::MutationStale)?;
        if status != "running" {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let done_at = clamp_timestamp(at, started_at.as_deref());

        match dispatch_outcome {
            WorkflowDispatchOutcome::WaitingRemote {
                next_retry_at,
                provider_request_id,
                runtime_output,
            } => {
                validate_ts(next_retry_at)?;
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'waiting_remote', next_retry_at = ?1,
                         provider_request_id = coalesce(?2, provider_request_id),
                         reconcile_outcome = 'pending', reconcile_reason = 'postcondition_pending'
                     WHERE workspace_id = ?3 AND operation_id = ?4 AND item_id = ?5 AND attempt_number = 1",
                    params![
                        next_retry_at,
                        provider_request_id,
                        self.workspace_id,
                        operation_id,
                        item_id
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                let out_val = runtime_output
                    .cloned()
                    .unwrap_or_else(|| json!({ "status": "waiting_remote" }));
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    item_id,
                    "waiting_remote",
                    &out_val,
                    None,
                    done_at,
                )?;
            }
            WorkflowDispatchOutcome::OutcomeUnknown {
                next_retry_at,
                error_code,
            } => {
                validate_ts(next_retry_at)?;
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'outcome_unknown', completed_at = ?1, next_retry_at = ?2,
                         error_code = ?3
                     WHERE workspace_id = ?4 AND operation_id = ?5 AND item_id = ?6 AND attempt_number = 1",
                    params![
                        done_at,
                        next_retry_at,
                        error_code,
                        self.workspace_id,
                        operation_id,
                        item_id
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    item_id,
                    "outcome_unknown",
                    &json!({ "status": "outcome_unknown", "errorCode": error_code }),
                    None,
                    done_at,
                )?;
                append_reconciliation_row_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    item_id,
                    "outcome_unknown",
                    None,
                    None,
                    Some(next_retry_at),
                    done_at,
                    None,
                    None,
                    None,
                )?;
            }
            WorkflowDispatchOutcome::Succeeded {
                outcome,
                reason,
                runtime_output,
                immediate_anchor,
                verified_txt,
            } => {
                let fence = read_fence(&tx, context)?;
                check_read_fence(&tx, &self.workspace_id, &fence)?;
                let receipt = record_reconciled(
                    &tx,
                    context,
                    Some(&fence),
                    operation_id,
                    item_id,
                    outcome,
                    reason,
                    signer,
                )?;
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'succeeded', completed_at = ?1, reconcile_outcome = ?2,
                         reconcile_reason = ?3, next_retry_at = NULL
                     WHERE workspace_id = ?4 AND operation_id = ?5 AND item_id = ?6 AND attempt_number = 1",
                    params![done_at, outcome, reason, self.workspace_id, operation_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                let mut res_val = runtime_output.cloned().unwrap_or_else(|| json!({}));
                if let Some(map) = res_val.as_object_mut() {
                    map.insert("auditEventId".to_owned(), json!(receipt.audit_event_id));
                    map.insert("status".to_owned(), json!("succeeded"));
                }
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    item_id,
                    "succeeded",
                    &res_val,
                    Some(&receipt.audit_event_hash),
                    done_at,
                )?;
                if let Some(conn_id) = conn_id_opt.as_deref() {
                    finalize_succeeded_side_effects_tx(
                        &tx,
                        &self.workspace_id,
                        &platform,
                        conn_id,
                        &entity_id,
                        done_at,
                        immediate_anchor.as_ref(),
                        verified_txt.as_ref(),
                    )?;
                }
                cascade_blocked_and_manual_children_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    done_at,
                    Some(context),
                    Some(signer),
                )?;
                refresh_operation_completion_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    done_at,
                )?;
            }
            WorkflowDispatchOutcome::FailedFinal {
                outcome,
                reason,
                error_code,
            } => {
                let fence = read_fence(&tx, context)?;
                check_read_fence(&tx, &self.workspace_id, &fence)?;
                let receipt = record_reconciled(
                    &tx,
                    context,
                    Some(&fence),
                    operation_id,
                    item_id,
                    outcome,
                    reason,
                    signer,
                )?;
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'failed_final', completed_at = ?1, error_code = ?2,
                         reconcile_outcome = ?3, reconcile_reason = ?4, next_retry_at = NULL
                     WHERE workspace_id = ?5 AND operation_id = ?6 AND item_id = ?7 AND attempt_number = 1",
                    params![
                        done_at,
                        error_code,
                        outcome,
                        reason,
                        self.workspace_id,
                        operation_id,
                        item_id
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    item_id,
                    "failed_final",
                    &json!({
                        "status": "failed_final",
                        "errorCode": error_code,
                        "auditEventId": receipt.audit_event_id,
                    }),
                    Some(&receipt.audit_event_hash),
                    done_at,
                )?;
                cascade_blocked_and_manual_children_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    done_at,
                    Some(context),
                    Some(signer),
                )?;
                refresh_operation_completion_tx(
                    &tx,
                    &self.workspace_id,
                    operation_id,
                    &plan_id,
                    done_at,
                )?;
            }
        }

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    pub(crate) fn open_reconciliation_read_fence(
        &self,
        context: &ExecutionEvidenceContext,
    ) -> Result<EvidenceReadFence, BusinessDatabaseError> {
        read_fence(self.store.raw_connection(), context)
    }

    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "reconciles asynchronous provider outcomes and immutable anchors with read fence verification"
    )]
    pub(crate) fn reconcile_workflow_step_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        fence: Option<&EvidenceReadFence>,
        outcome: WorkflowReconcileOutcome<'_>,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<AuditEmissionReceipt, BusinessDatabaseError> {
        type StepRow = (
            String,
            String,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
            String,
        );
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        if let Some(f) = fence {
            check_read_fence(&tx, &self.workspace_id, f)?;
        } else {
            require_no_barrier(&tx, &self.workspace_id)?;
        }

        let row: Option<StepRow> = tx
            .query_row(
                "SELECT a.plan_id, a.raw_attempt_status, a.completed_at, s.connection_id,
                        s.platform, s.action_kind, s.entity_id
                 FROM workflow_effective_attempts a
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.operation_id = ?2 AND a.item_id = ?3
                   AND a.attempt_number = 1
                   AND a.effective_status IN ('running', 'waiting_remote', 'outcome_unknown')",
                params![self.workspace_id, operation_id, item_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some((
            plan_id,
            raw_status,
            completed_at_opt,
            conn_id_opt,
            platform,
            action_opt,
            entity_id,
        )) = row
        else {
            return Err(BusinessDatabaseError::MutationStale);
        };
        let conn_id = conn_id_opt.ok_or(BusinessDatabaseError::MutationStale)?;
        let action_kind = action_opt
            .as_deref()
            .map(ProviderActionKind::parse)
            .transpose()
            .map_err(|_| BusinessDatabaseError::MutationStale)?
            .ok_or(BusinessDatabaseError::MutationStale)?;
        let observe_cap = action_kind.observe_capability(&platform);
        // Same-account in-place credential rotation leaves read-only reconciliation permitted
        // as long as the connection remains active/valid and holds `:observe`.
        if !load_active_connection_for_observe_check(
            &tx,
            &self.workspace_id,
            &conn_id,
            &observe_cap,
        ) {
            return Err(BusinessDatabaseError::MutationStale);
        }

        let is_immutable_attempt = completed_at_opt.is_some();
        let receipt = match outcome {
            WorkflowReconcileOutcome::StillPending {
                next_retry_at,
                outcome: out_str,
                reason,
                provider_request_id,
                runtime_output,
            } => {
                validate_ts(next_retry_at)?;
                let rec = record_reconciled(
                    &tx,
                    context,
                    fence,
                    operation_id,
                    item_id,
                    out_str,
                    reason,
                    signer,
                )?;
                if is_immutable_attempt {
                    append_reconciliation_row_tx(
                        &tx,
                        &self.workspace_id,
                        operation_id,
                        item_id,
                        &raw_status,
                        Some(out_str),
                        reason,
                        Some(next_retry_at),
                        at,
                        Some(&rec.audit_event_id),
                        Some(&rec.audit_event_hash),
                        runtime_output,
                    )?;
                } else {
                    tx.execute(
                        "UPDATE operation_attempts
                         SET status = 'waiting_remote', next_retry_at = ?1,
                             provider_request_id = coalesce(?2, provider_request_id),
                             reconcile_outcome = ?3, reconcile_reason = ?4
                         WHERE workspace_id = ?5 AND operation_id = ?6 AND item_id = ?7
                           AND attempt_number = 1",
                        params![
                            next_retry_at,
                            provider_request_id,
                            out_str,
                            reason,
                            self.workspace_id,
                            operation_id,
                            item_id
                        ],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    if let Some(out_val) = runtime_output {
                        insert_operation_result_tx(
                            &tx,
                            &self.workspace_id,
                            operation_id,
                            &plan_id,
                            item_id,
                            "waiting_remote",
                            out_val,
                            Some(&rec.audit_event_hash),
                            at,
                        )?;
                    }
                }
                rec
            }
            WorkflowReconcileOutcome::Succeeded {
                outcome: out_str,
                reason,
                runtime_output,
                immediate_anchor,
                verified_txt,
            } => {
                let rec = record_reconciled(
                    &tx,
                    context,
                    fence,
                    operation_id,
                    item_id,
                    out_str,
                    reason,
                    signer,
                )?;
                if is_immutable_attempt {
                    append_reconciliation_row_tx(
                        &tx,
                        &self.workspace_id,
                        operation_id,
                        item_id,
                        "succeeded",
                        Some(out_str),
                        reason,
                        None,
                        at,
                        Some(&rec.audit_event_id),
                        Some(&rec.audit_event_hash),
                        runtime_output,
                    )?;
                } else {
                    let started: Option<String> = tx
                        .query_row(
                            "SELECT started_at FROM operation_attempts
                             WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3 AND attempt_number = 1",
                            params![self.workspace_id, operation_id, item_id],
                            |r| r.get(0),
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let done_at = clamp_timestamp(at, started.as_deref());
                    tx.execute(
                        "UPDATE operation_attempts
                         SET status = 'succeeded', completed_at = ?1, reconcile_outcome = ?2,
                             reconcile_reason = ?3, next_retry_at = NULL
                         WHERE workspace_id = ?4 AND operation_id = ?5 AND item_id = ?6 AND attempt_number = 1",
                        params![done_at, out_str, reason, self.workspace_id, operation_id, item_id],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let mut res_val = runtime_output.cloned().unwrap_or_else(|| json!({}));
                    if let Some(map) = res_val.as_object_mut() {
                        map.insert("auditEventId".to_owned(), json!(rec.audit_event_id));
                        map.insert("status".to_owned(), json!("succeeded"));
                    }
                    insert_operation_result_tx(
                        &tx,
                        &self.workspace_id,
                        operation_id,
                        &plan_id,
                        item_id,
                        "succeeded",
                        &res_val,
                        Some(&rec.audit_event_hash),
                        done_at,
                    )?;
                }
                finalize_succeeded_side_effects_tx(
                    &tx,
                    &self.workspace_id,
                    &platform,
                    &conn_id,
                    &entity_id,
                    at,
                    immediate_anchor.as_ref(),
                    verified_txt.as_ref(),
                )?;
                rec
            }
            WorkflowReconcileOutcome::FailedFinal {
                outcome: out_str,
                reason,
                error_code,
            } => {
                let rec = record_reconciled(
                    &tx,
                    context,
                    fence,
                    operation_id,
                    item_id,
                    out_str,
                    reason,
                    signer,
                )?;
                if is_immutable_attempt {
                    append_reconciliation_row_tx(
                        &tx,
                        &self.workspace_id,
                        operation_id,
                        item_id,
                        "failed_final",
                        Some(out_str),
                        reason,
                        None,
                        at,
                        Some(&rec.audit_event_id),
                        Some(&rec.audit_event_hash),
                        None,
                    )?;
                } else {
                    let started: Option<String> = tx
                        .query_row(
                            "SELECT started_at FROM operation_attempts
                             WHERE workspace_id = ?1 AND operation_id = ?2 AND item_id = ?3 AND attempt_number = 1",
                            params![self.workspace_id, operation_id, item_id],
                            |r| r.get(0),
                        )
                        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    let done_at = clamp_timestamp(at, started.as_deref());
                    tx.execute(
                        "UPDATE operation_attempts
                         SET status = 'failed_final', completed_at = ?1, error_code = ?2,
                             reconcile_outcome = ?3, reconcile_reason = ?4, next_retry_at = NULL
                         WHERE workspace_id = ?5 AND operation_id = ?6 AND item_id = ?7 AND attempt_number = 1",
                        params![
                            done_at,
                            error_code,
                            out_str,
                            reason,
                            self.workspace_id,
                            operation_id,
                            item_id
                        ],
                    )
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                    insert_operation_result_tx(
                        &tx,
                        &self.workspace_id,
                        operation_id,
                        &plan_id,
                        item_id,
                        "failed_final",
                        &json!({
                            "status": "failed_final",
                            "errorCode": error_code,
                            "auditEventId": rec.audit_event_id,
                        }),
                        Some(&rec.audit_event_hash),
                        done_at,
                    )?;
                }
                rec
            }
        };

        cascade_blocked_and_manual_children_tx(
            &tx,
            &self.workspace_id,
            operation_id,
            &plan_id,
            at,
            Some(context),
            Some(signer),
        )?;
        refresh_operation_completion_tx(&tx, &self.workspace_id, operation_id, &plan_id, at)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(receipt)
    }

    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "evaluates active zone + delegation match and performs ADR-0033 atomic zone succession"
    )]
    pub(crate) fn complete_dns_zone_succession_step_guarded(
        &mut self,
        operation_id: &str,
        item_id: &str,
        device_id: &str,
        lease_epoch: u64,
        observed_zone: Option<&DnsZoneScanItem>,
        observed_delegation_nameservers: Option<&[String]>,
        next_retry_at: &str,
        at: &str,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<ZoneSuccessionOutcome, BusinessDatabaseError> {
        type Step3 = (
            String,
            String,
            Option<String>,
            String,
            String,
            Option<String>,
            Option<String>,
        );
        validate_uuid(operation_id)?;
        validate_uuid(item_id)?;
        validate_ts(at)?;
        validate_ts(next_retry_at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let row: Option<Step3> = tx
            .query_row(
                "SELECT a.plan_id, a.effective_status, s.connection_id, s.platform, s.entity_id,
                        s.step_kind, a.started_at
                 FROM workflow_effective_attempts a
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.operation_id = ?2 AND a.item_id = ?3
                   AND a.attempt_number = 1",
                params![self.workspace_id, operation_id, item_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some((plan_id, status, conn_id_opt, platform, entity_id, step_kind_opt, started_opt)) =
            row
        else {
            return Err(BusinessDatabaseError::MutationStale);
        };
        if step_kind_opt.as_deref() != Some("dns_zone_reconcile_and_succeed")
            || !matches!(status.as_str(), "queued" | "waiting_remote")
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let target_conn_id = conn_id_opt.ok_or(BusinessDatabaseError::MutationStale)?;
        let observe_cap = format!("{platform}:dns:observe");
        if !load_active_connection_for_observe_check(
            &tx,
            &self.workspace_id,
            &target_conn_id,
            &observe_cap,
        ) {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let conn_rec = load_connection_tx(&tx, &self.workspace_id, &target_conn_id)?;

        let mut zone_active = false;
        let mut target_zone_ns: BTreeSet<String> = BTreeSet::new();
        if let Some(zone) = observed_zone {
            if zone.domain != entity_id {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            zone_active = zone.zone_status == "active" && zone.availability == "available";
            let ns = record_single_dns_zone_observation_for_workflow_tx(
                &tx,
                &self.workspace_id,
                &conn_rec,
                device_id,
                lease_epoch,
                at,
                zone,
            )?;
            target_zone_ns.extend(ns);
        } else {
            let latest: Option<(String, String)> = tx
                .query_row(
                    "SELECT zone_status, authoritative_nameservers_json
                     FROM provider_dns_zones
                     WHERE workspace_id = ?1 AND connection_id = ?2 AND entity_id = ?3
                     ORDER BY observed_at DESC, rowid DESC LIMIT 1",
                    params![self.workspace_id, target_conn_id, entity_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if let Some((zstat, ns_json)) = latest {
                zone_active = zstat == "active";
                let ns: Vec<String> = serde_json::from_str(&ns_json)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                target_zone_ns.extend(ns);
            }
        }

        let mut delegated_ns: BTreeSet<String> = BTreeSet::new();
        if let Some(ns_slice) = observed_delegation_nameservers {
            let clean = validate_nameservers(ns_slice)?;
            let reg_conn_id: Option<String> = tx
                .query_row(
                    "SELECT b.connection_id
                     FROM domain_asset_provider_bindings b
                     JOIN local_provider_connections c
                       ON c.workspace_id = b.workspace_id AND c.connection_id = b.connection_id
                     WHERE b.workspace_id = ?1 AND b.entity_id = ?2 AND b.resource_kind = 'registration'
                       AND b.validation_status NOT IN ('conflicted', 'detached')
                       AND c.credential_use_state = 'active' AND c.lifecycle_status = 'active'
                       AND c.validation_status = 'valid' AND c.deleted_at IS NULL
                       AND EXISTS (SELECT 1 FROM json_each(c.capabilities_json) WHERE value = 'registrar')
                     LIMIT 1",
                    params![self.workspace_id, entity_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            if let Some(rcid) = reg_conn_id {
                let ns_json = serde_json::to_string(&clean)
                    .map_err(|_| BusinessDatabaseError::InvalidInput)?;
                tx.execute(
                    "INSERT INTO registrar_delegation_observations
                     (workspace_id, delegation_observation_id, entity_id, connection_id,
                      nameservers_json, observed_at)
                     VALUES (?1,?2,?3,?4,?5,?6)",
                    params![
                        self.workspace_id,
                        random_id()?,
                        entity_id,
                        rcid,
                        ns_json,
                        at
                    ],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            }
            delegated_ns.extend(clean);
        }

        let matched = zone_active
            && !target_zone_ns.is_empty()
            && !delegated_ns.is_empty()
            && target_zone_ns == delegated_ns;

        let outcome = if matched {
            let receipt = succeed_zone_binding_tx(
                &tx,
                &self.workspace_id,
                &entity_id,
                &platform,
                &target_conn_id,
                at,
            )?;
            let started_at = started_opt.unwrap_or_else(|| at.to_owned());
            let done_at = clamp_timestamp(at, Some(&started_at));
            tx.execute(
                "UPDATE operation_attempts
                 SET status = 'succeeded', started_at = coalesce(started_at, ?1),
                     completed_at = ?2, next_retry_at = NULL,
                     reconcile_outcome = 'matched', reconcile_reason = NULL
                 WHERE workspace_id = ?3 AND operation_id = ?4 AND item_id = ?5 AND attempt_number = 1",
                params![at, done_at, self.workspace_id, operation_id, item_id],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            insert_operation_result_tx(
                &tx,
                &self.workspace_id,
                operation_id,
                &plan_id,
                item_id,
                "succeeded",
                &json!({
                    "status": "succeeded",
                    "disposition": receipt.disposition,
                    "bindingGeneration": receipt.binding_generation,
                    "providerKind": receipt.provider_kind,
                }),
                None,
                done_at,
            )?;
            refresh_operation_completion_tx(
                &tx,
                &self.workspace_id,
                operation_id,
                &plan_id,
                done_at,
            )?;
            ZoneSuccessionOutcome::Succeeded(Box::new(receipt))
        } else {
            tx.execute(
                "UPDATE operation_attempts
                 SET status = 'waiting_remote', started_at = coalesce(started_at, ?1),
                     completed_at = NULL, next_retry_at = ?2,
                     reconcile_outcome = 'pending', reconcile_reason = 'postcondition_pending'
                 WHERE workspace_id = ?3 AND operation_id = ?4 AND item_id = ?5 AND attempt_number = 1",
                params![at, next_retry_at, self.workspace_id, operation_id, item_id],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            insert_operation_result_tx(
                &tx,
                &self.workspace_id,
                operation_id,
                &plan_id,
                item_id,
                "waiting_remote",
                &json!({
                    "status": "waiting_remote",
                    "zoneActive": zone_active,
                    "targetNameservers": target_zone_ns.iter().collect::<Vec<_>>(),
                    "delegatedNameservers": delegated_ns.iter().collect::<Vec<_>>(),
                }),
                None,
                at,
            )?;
            ZoneSuccessionOutcome::PendingPropagation {
                next_retry_at: next_retry_at.to_owned(),
            }
        };

        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(outcome)
    }

    pub(crate) fn resolve_manual_task_guarded(
        &mut self,
        task_id: &str,
        mark_resolved: bool,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<(), BusinessDatabaseError> {
        validate_uuid(task_id)?;
        validate_ts(at)?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let row: Option<(String, String, String, String, Option<String>)> = tx
            .query_row(
                "SELECT t.plan_id, t.operation_id, t.item_id, t.status, a.started_at
                 FROM manual_tasks t
                 JOIN operation_attempts a
                   ON a.workspace_id = t.workspace_id AND a.operation_id = t.operation_id
                  AND a.item_id = t.item_id AND a.attempt_number = 1
                 WHERE t.workspace_id = ?1 AND t.task_id = ?2",
                params![self.workspace_id, task_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some((plan_id, operation_id, item_id, task_status, started_opt)) = row else {
            return Err(BusinessDatabaseError::MutationStale);
        };
        if task_status != "open" {
            return Err(BusinessDatabaseError::MutationStale);
        }
        let done_at = clamp_timestamp(at, started_opt.as_deref());
        let (task_new, attempt_new) = if mark_resolved {
            ("resolved", "succeeded")
        } else {
            ("cancelled", "cancelled")
        };
        tx.execute(
            "UPDATE manual_tasks SET status = ?1, resolved_at = ?2
             WHERE workspace_id = ?3 AND task_id = ?4",
            params![task_new, done_at, self.workspace_id, task_id],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        tx.execute(
            "UPDATE operation_attempts
             SET status = ?1, completed_at = ?2, next_retry_at = NULL
             WHERE workspace_id = ?3 AND operation_id = ?4 AND item_id = ?5 AND attempt_number = 1",
            params![
                attempt_new,
                done_at,
                self.workspace_id,
                operation_id,
                item_id
            ],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        insert_operation_result_tx(
            &tx,
            &self.workspace_id,
            &operation_id,
            &plan_id,
            &item_id,
            attempt_new,
            &json!({ "status": attempt_new, "taskId": task_id }),
            None,
            done_at,
        )?;
        cascade_blocked_and_manual_children_tx(
            &tx,
            &self.workspace_id,
            &operation_id,
            &plan_id,
            done_at,
            Some(context),
            Some(signer),
        )?;
        refresh_operation_completion_tx(&tx, &self.workspace_id, &operation_id, &plan_id, done_at)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "cancels queued automatic/manual steps with corresponding preflight refusals atomically"
    )]
    pub(crate) fn cancel_workflow_plan_guarded(
        &mut self,
        plan_id: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<(), BusinessDatabaseError> {
        type PendingCancelRow = (String, String, Option<String>, String, Option<String>);
        validate_uuid(plan_id)?;
        let at = context.occurred_at.as_str();
        validate_ts(at)?;

        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let phase: Option<String> = tx
            .query_row(
                "SELECT phase FROM operation_plans WHERE workspace_id = ?1 AND plan_id = ?2",
                params![self.workspace_id, plan_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some(phase) = phase else {
            return Err(BusinessDatabaseError::MutationStale);
        };
        if matches!(phase.as_str(), "awaiting_approval" | "planned") {
            tx.execute(
                "UPDATE operation_plans SET phase = 'cancelled', cancelled_at = ?1
                 WHERE workspace_id = ?2 AND plan_id = ?3",
                params![at, self.workspace_id, plan_id],
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            pre_commit_guard()?;
            tx.commit()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            return Ok(());
        }
        if !matches!(phase.as_str(), "approved" | "executing") {
            return Err(BusinessDatabaseError::MutationStale);
        }

        let op_id: String = tx
            .query_row(
                "SELECT operation_id FROM operations WHERE workspace_id = ?1 AND plan_id = ?2",
                params![self.workspace_id, plan_id],
                |r| r.get(0),
            )
            .map_err(|_| BusinessDatabaseError::MutationStale)?;

        tx.execute(
            "UPDATE manual_tasks SET status = 'cancelled', resolved_at = ?1
             WHERE workspace_id = ?2 AND operation_id = ?3 AND status = 'open'",
            params![at, self.workspace_id, op_id],
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let mut stmt = tx
            .prepare(
                "SELECT a.item_id, a.status, a.started_at, s.mode, s.action_kind
                 FROM operation_attempts a
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.operation_id = ?2 AND a.attempt_number = 1
                   AND a.completed_at IS NULL",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let pending: Vec<PendingCancelRow> = stmt
            .query_map(params![self.workspace_id, op_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        drop(stmt);

        for (item_id, status, started_opt, mode, action_opt) in pending {
            let done_at = clamp_timestamp(at, started_opt.as_deref());
            if status == "queued" && mode == "automatic" && action_opt.is_some() {
                let rec = record_preflight_refused(
                    &tx,
                    context,
                    &op_id,
                    &item_id,
                    "precondition_changed",
                    signer,
                )?;
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'cancelled', started_at = ?1, completed_at = ?1,
                         error_code = 'cancelled_by_user', next_retry_at = NULL
                     WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4 AND attempt_number = 1",
                    params![done_at, self.workspace_id, op_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    &op_id,
                    plan_id,
                    &item_id,
                    "cancelled",
                    &json!({ "status": "cancelled", "auditEventId": rec.audit_event_id }),
                    Some(&rec.audit_event_hash),
                    done_at,
                )?;
            } else if status == "waiting_remote" || status == "running" {
                let rec = record_reconciled(
                    &tx,
                    context,
                    None,
                    &op_id,
                    &item_id,
                    "conflict",
                    Some("precondition_changed"),
                    signer,
                )?;
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'cancelled', started_at = coalesce(started_at, ?1), completed_at = ?1,
                         error_code = 'cancelled_by_user', next_retry_at = NULL
                     WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4 AND attempt_number = 1",
                    params![done_at, self.workspace_id, op_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    &op_id,
                    plan_id,
                    &item_id,
                    "cancelled",
                    &json!({ "status": "cancelled", "auditEventId": rec.audit_event_id }),
                    Some(&rec.audit_event_hash),
                    done_at,
                )?;
            } else {
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'cancelled', started_at = coalesce(started_at, ?1), completed_at = ?1,
                         error_code = 'cancelled_by_user', next_retry_at = NULL
                     WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4 AND attempt_number = 1",
                    params![done_at, self.workspace_id, op_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    &op_id,
                    plan_id,
                    &item_id,
                    "cancelled",
                    &json!({ "status": "cancelled" }),
                    None,
                    done_at,
                )?;
            }
        }

        refresh_operation_completion_tx(&tx, &self.workspace_id, &op_id, plan_id, at)?;
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)
    }

    pub(crate) fn recover_interrupted_workflows_on_cold_start_guarded(
        &mut self,
        at: &str,
        pre_commit_guard: impl FnOnce() -> Result<(), BusinessDatabaseError>,
    ) -> Result<usize, BusinessDatabaseError> {
        type InterruptedRow = (String, String, String, Option<String>, Option<String>, bool);
        validate_ts(at)?;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let mut stmt = tx
            .prepare(
                "SELECT a.operation_id, a.plan_id, a.item_id, a.started_at, s.action_kind,
                        EXISTS(
                          SELECT 1 FROM device_execution_fact_outbox f
                          WHERE f.workspace_id = a.workspace_id AND f.operation_id = a.operation_id
                            AND f.item_id = a.item_id AND f.attempt_number = a.attempt_number
                        )
                 FROM operation_attempts a
                 JOIN operation_plan_steps s
                   ON s.workspace_id = a.workspace_id AND s.plan_id = a.plan_id AND s.item_id = a.item_id
                 WHERE a.workspace_id = ?1 AND a.attempt_number = 1 AND a.status = 'running'",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let interrupted: Vec<InterruptedRow> = stmt
            .query_map([&self.workspace_id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        drop(stmt);

        let mut recovered = 0usize;
        for (op_id, plan_id, item_id, started_opt, action_opt, has_dispatch_fact) in interrupted {
            recovered += 1;
            if action_opt.is_some() && has_dispatch_fact {
                let done_at = clamp_timestamp(at, started_opt.as_deref());
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'outcome_unknown', completed_at = ?1,
                         error_code = 'interrupted_on_startup', next_retry_at = ?1
                     WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4 AND attempt_number = 1",
                    params![done_at, self.workspace_id, op_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
                insert_operation_result_tx(
                    &tx,
                    &self.workspace_id,
                    &op_id,
                    &plan_id,
                    &item_id,
                    "outcome_unknown",
                    &json!({ "status": "outcome_unknown", "reason": "interrupted_on_startup" }),
                    None,
                    done_at,
                )?;
                append_reconciliation_row_tx(
                    &tx,
                    &self.workspace_id,
                    &op_id,
                    &item_id,
                    "outcome_unknown",
                    None,
                    None,
                    Some(done_at),
                    done_at,
                    None,
                    None,
                    None,
                )?;
            } else {
                tx.execute(
                    "UPDATE operation_attempts
                     SET status = 'queued', started_at = NULL, error_code = NULL, next_retry_at = ?1
                     WHERE workspace_id = ?2 AND operation_id = ?3 AND item_id = ?4 AND attempt_number = 1",
                    params![at, self.workspace_id, op_id, item_id],
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            }
        }
        pre_commit_guard()?;
        tx.commit()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        Ok(recovered)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "loads plan metadata, ordered steps, effective statuses, and migration summaries together"
    )]
    pub(crate) fn read_workflow_plan_status(
        &self,
        plan_id: &str,
    ) -> Result<Option<WorkflowPlanStatus>, BusinessDatabaseError> {
        type Header = (
            String,
            Option<String>,
            String,
            String,
            String,
            String,
            String,
            Option<String>,
            i64,
            String,
            Option<String>,
            String,
            Option<String>,
            Option<String>,
        );
        type StepQ = (
            String,
            String,
            Option<String>,
            i64,
            String,
            Option<String>,
            String,
            String,
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            String,
            String,
            i64,
            i64,
            i64,
            Option<String>,
        );
        validate_uuid(plan_id)?;
        let conn = self.store.raw_connection();
        let hdr: Option<Header> = conn
            .query_row(
                "SELECT p.plan_id, o.operation_id, coalesce(p.intent_kind, p.operation_kind),
                        p.operation_kind, coalesce(p.primary_platform, ''),
                        coalesce(p.workflow_risk_level, 'low'), p.phase, o.phase,
                        p.high_risk_acknowledged, p.title, p.expires_at, p.created_at,
                        p.approved_at, o.completed_at
                 FROM operation_plans p
                 LEFT JOIN operations o
                   ON o.workspace_id = p.workspace_id AND o.plan_id = p.plan_id
                 WHERE p.workspace_id = ?1 AND p.plan_id = ?2",
                params![self.workspace_id, plan_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                        r.get(13)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let Some(h) = hdr else {
            return Ok(None);
        };

        let mut stmt = conn
            .prepare(
                "SELECT s.step_id, s.item_id, s.depends_on_step_id, s.ordinal, s.entity_id,
                        s.connection_id, s.platform, s.capability, s.step_kind, s.mode,
                        e.effective_status, e.effective_reconcile_outcome, e.effective_reconcile_reason,
                        s.blocked_reason, s.manual_instruction_summary, s.old_nameservers_json,
                        s.new_nameservers_json, s.migrated_record_count, s.unmigrated_record_count,
                        s.source_observation_missing, s.unmigrated_record_warning
                 FROM operation_plan_steps s
                 LEFT JOIN workflow_effective_attempts e
                   ON e.workspace_id = s.workspace_id AND e.plan_id = s.plan_id
                  AND e.item_id = s.item_id AND e.attempt_number = 1
                 WHERE s.workspace_id = ?1 AND s.plan_id = ?2
                 ORDER BY s.ordinal ASC",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let rows = stmt
            .query_map(params![self.workspace_id, plan_id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                    r.get(13)?,
                    r.get(14)?,
                    r.get(15)?,
                    r.get(16)?,
                    r.get(17)?,
                    r.get(18)?,
                    r.get(19)?,
                    r.get(20)?,
                ))
            })
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<StepQ>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let mut steps = Vec::with_capacity(rows.len());
        for row in rows {
            let effective_status = row.10.unwrap_or_else(|| {
                if row.9 == "blocked" {
                    "blocked"
                } else {
                    "pending"
                }
                .to_owned()
            });
            steps.push(WorkflowStepStatus {
                step_id: row.0,
                item_id: row.1,
                depends_on_step_id: row.2,
                ordinal: usize::try_from(row.3)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                entity_id: row.4,
                connection_id: row.5,
                platform: row.6,
                capability: row.7,
                step_kind: row.8,
                mode: row.9,
                effective_status,
                reconcile_outcome: row.11,
                reconcile_reason: row.12,
                blocked_reason: row.13,
                manual_instruction_summary: row.14,
                old_nameservers: serde_json::from_str(&row.15)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                new_nameservers: serde_json::from_str(&row.16)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                migrated_record_count: u64::try_from(row.17)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                unmigrated_record_count: u64::try_from(row.18)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                source_observation_missing: row.19 != 0,
                unmigrated_record_warning: row.20,
            });
        }

        Ok(Some(WorkflowPlanStatus {
            plan_id: h.0,
            operation_id: h.1,
            intent_kind: h.2,
            operation_kind: h.3,
            primary_platform: h.4,
            workflow_risk_level: h.5,
            plan_phase: h.6,
            operation_phase: h.7,
            high_risk_acknowledged: h.8 != 0,
            title: h.9,
            expires_at: h.10,
            created_at: h.11,
            approved_at: h.12,
            completed_at: h.13,
            steps,
        }))
    }

    pub(crate) fn list_workflow_plan_statuses(
        &self,
        limit: usize,
    ) -> Result<Vec<WorkflowPlanStatus>, BusinessDatabaseError> {
        let bounded =
            i64::try_from(limit.clamp(1, 50)).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let plan_ids: Vec<String> = {
            let mut stmt = self
                .store
                .raw_connection()
                .prepare(
                    "SELECT plan_id
                     FROM operation_plans
                     WHERE workspace_id = ?1 AND intent_kind IS NOT NULL
                     ORDER BY created_at DESC, plan_id DESC
                     LIMIT ?2",
                )
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            stmt.query_map(params![&self.workspace_id, bounded], |row| row.get(0))
                .map_err(|_| BusinessDatabaseError::StorageRejected)?
                .collect::<Result<Vec<String>, _>>()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?
        };
        let mut out = Vec::with_capacity(plan_ids.len());
        for plan_id in plan_ids {
            if let Some(status) = self.read_workflow_plan_status(&plan_id)? {
                out.push(status);
            }
        }
        Ok(out)
    }

    pub(crate) fn list_open_manual_tasks(
        &self,
        limit: usize,
    ) -> Result<Vec<OpenManualTaskRecord>, BusinessDatabaseError> {
        type RawTask = (
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            Option<String>,
            String,
            String,
            String,
            String,
            Option<String>,
            String,
        );
        if !(1..=200).contains(&limit) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let mut stmt = self
            .store
            .raw_connection()
            .prepare(
                "SELECT task_id, plan_id, operation_id, item_id, step_id, entity_id, platform,
                        connection_id, task_kind, status, instruction_summary,
                        target_nameservers_json, verification_record_json, created_at
                 FROM manual_tasks
                 WHERE workspace_id = ?1 AND status = 'open'
                 ORDER BY created_at ASC, task_id ASC
                 LIMIT ?2",
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let rows = stmt
            .query_map(
                params![
                    self.workspace_id,
                    i64::try_from(limit).map_err(|_| BusinessDatabaseError::InvalidInput)?
                ],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                        r.get(13)?,
                    ))
                },
            )
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .collect::<Result<Vec<RawTask>, _>>()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(OpenManualTaskRecord {
                task_id: row.0,
                plan_id: row.1,
                operation_id: row.2,
                item_id: row.3,
                step_id: row.4,
                entity_id: row.5,
                platform: row.6,
                connection_id: row.7,
                task_kind: row.8,
                status: row.9,
                instruction_summary: row.10,
                target_nameservers: serde_json::from_str(&row.11)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                verification_record: row
                    .12
                    .as_deref()
                    .map(serde_json::from_str)
                    .transpose()
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                created_at: row.13,
            });
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::capability_resolver::{
        DnsSwitchTargetSpec, MarketplaceListingTermsSpec, MarketplaceTargetSpec,
        resolve_workflow_plan,
    };
    use crate::active_workspace::business::provider_action_evidence::{
        EvidenceSignaturePurpose, has_unattested_attempt,
    };
    use crate::active_workspace::business::provider_connections::{
        ConnectProviderInput, DnsRecordScanItem, DnsZoneScanItem, MarketplaceListingScanItem,
        RegistrarScanItem, RoleScanCommitInput, RoleScanPayload, RotateProviderInput,
    };
    use crate::active_workspace::business::{BusinessDatabase, DomainAssetWrite, LocalDatabaseKey};
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    struct TestSigner {
        pair: Ed25519KeyPair,
        pub_key: [u8; 32],
    }

    impl TestSigner {
        fn new() -> Self {
            let rng = SystemRandom::new();
            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
            let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
            let pub_key: [u8; 32] = pair.public_key().as_ref().try_into().unwrap();
            Self { pair, pub_key }
        }

        fn ctx(&self, occurred_at: &str) -> ExecutionEvidenceContext {
            let d = URL_SAFE_NO_PAD.encode(Sha256::digest(b"test-digest"));
            ExecutionEvidenceContext {
                account_id: "acct-1".to_owned(),
                workspace_id: "workspace-local".to_owned(),
                source_device_id: "device-1".to_owned(),
                active_lease_epoch: 1,
                credential_epoch: 1,
                signing_key_id: "key-1".to_owned(),
                signing_key_version: 1,
                authorization_hash: d.clone(),
                trusted_time_anchor_id: d.clone(),
                monotonic_delta_ms: 100,
                occurred_at: occurred_at.to_owned(),
                source_installation_digest: d,
                public_key: self.pub_key,
            }
        }

        fn signer_fn(
            &self,
        ) -> impl FnMut(EvidenceSignaturePurpose, &[u8]) -> Result<[u8; 64], BusinessDatabaseError> + '_
        {
            move |_, msg| {
                let sig = self.pair.sign(msg);
                Ok(sig.as_ref().try_into().unwrap())
            }
        }
    }

    fn setup_db() -> (tempfile::TempDir, BusinessDatabase, TestSigner) {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x61; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        db.upsert_domain_asset(
            "wf-seed-aie",
            "2026-12-12T00:00:00Z",
            &DomainAssetWrite {
                entity_id: "aie.cc".to_owned(),
                note: None,
                portfolio_id: None,
                tags: vec![],
                target_price: None,
            },
        )
        .unwrap();
        db.upsert_domain_asset(
            "wf-seed-biteyou",
            "2026-12-12T00:00:00Z",
            &DomainAssetWrite {
                entity_id: "biteyou.com".to_owned(),
                note: None,
                portfolio_id: None,
                tags: vec![],
                target_price: None,
            },
        )
        .unwrap();
        let signer = TestSigner::new();
        (dir, db, signer)
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "end-to-end DNS switch, TXT exclusion, and ADR-0033 succession test"
    )]
    fn switch_dns_requires_high_risk_ack_excludes_verification_txt_and_succeeds_zone() {
        let (_dir, mut db, signer) = setup_db();
        let ss_id = "11111111-1111-4111-8111-111111111111";
        let pb_id = "22222222-2222-4222-8222-222222222222";
        let cf_id = "33333333-3333-4333-8333-333333333333";

        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: ss_id,
                connection_incarnation_id: None,
                platform: "spaceship",
                display_label: "Spaceship",
                roles: &["registrar".to_owned(), "marketplace".to_owned()],
                granted_capabilities: &[
                    "spaceship:registrar:observe".to_owned(),
                    "spaceship:registrar:write".to_owned(),
                    "spaceship:marketplace:observe".to_owned(),
                    "spaceship:marketplace:write".to_owned(),
                ],
                account_fingerprint: &"1".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: pb_id,
                connection_incarnation_id: None,
                platform: "porkbun",
                display_label: "Porkbun",
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "porkbun:dns:observe".to_owned(),
                    "porkbun:dns:write".to_owned(),
                ],
                account_fingerprint: &"2".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:01Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: cf_id,
                connection_incarnation_id: None,
                platform: "cloudflare",
                display_label: "Cloudflare",
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "cloudflare:dns:observe".to_owned(),
                    "cloudflare:dns:write".to_owned(),
                ],
                account_fingerprint: &"3".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:02Z",
            },
            || Ok(()),
        )
        .unwrap();

        // biteyou.com registered at Spaceship with Porkbun DNS holding both A + TXT verification records.
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: ss_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "biteyou.com".to_owned(),
                    registrar_name: Some("spaceship".to_owned()),
                    registered_on: Some("2022-01-01".to_owned()),
                    expires_on: Some("2028-01-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(false),
                    authoritative_nameservers: vec![
                        "curitiba.ns.porkbun.com".to_owned(),
                        "fortaleza.ns.porkbun.com".to_owned(),
                    ],
                    provider_version_token: "reg-v1".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: pb_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:10Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "biteyou.com".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "curitiba.ns.porkbun.com".to_owned(),
                        "fortaleza.ns.porkbun.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![
                        DnsRecordScanItem {
                            record_key: "a-root".to_owned(),
                            record_type: "A".to_owned(),
                            owner_name_ascii: "biteyou.com".to_owned(),
                            ttl_seconds: Some(300),
                            priority: None,
                            canonical_value: "1.2.3.4".to_owned(),
                            proxied: None,
                        },
                        DnsRecordScanItem {
                            record_key: "txt-verify".to_owned(),
                            record_type: "TXT".to_owned(),
                            owner_name_ascii: "_spaceship.biteyou.com".to_owned(),
                            ttl_seconds: Some(60),
                            priority: None,
                            canonical_value: "verify-secret-token".to_owned(),
                            proxied: None,
                        },
                    ],
                    provider_version_token: "pb-v1".to_owned(),
                    external_zone_id: None,
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        // Polymorphic SellerHub publish + Porkbun DNS verification TXT DAG E2E.
        let pub_intent = WorkflowIntentSpec::PublishListings {
            targets: vec![MarketplaceTargetSpec {
                entity_id: "biteyou.com".to_owned(),
                target_platforms: vec!["spaceship".to_owned()],
                terms: MarketplaceListingTermsSpec {
                    currency: "USD".to_owned(),
                    buy_now_cents: Some(250_000),
                    floor_price_cents: None,
                    min_offer_cents: None,
                    auto_accept_cents: None,
                    hidden: None,
                    lease_to_own: None,
                    lease_max_months: None,
                    for_sale: None,
                    disclosure_accepted: true,
                    extensions: None,
                },
            }],
        };
        let pub_preview = db
            .preview_workflow_plan_guarded(
                &pub_intent,
                "2026-12-12T00:02:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        assert_eq!(pub_preview.steps.len(), 2);
        assert_eq!(pub_preview.steps[1].platform, "porkbun");
        assert_eq!(
            pub_preview.steps[1].step_kind,
            "dns_verification_txt_publish"
        );

        let ctx_pub = signer.ctx("2026-12-12T00:02:05Z");
        let pub_app = db
            .approve_workflow_plan_guarded(
                &pub_preview.plan_id,
                &pub_preview.plan_hash,
                false,
                &ctx_pub,
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();

        // Step 1: SellerHub listing
        let w1 = db
            .next_workflow_work_guarded(
                Some(&pub_app.operation_id),
                "2026-12-12T00:02:10Z",
                true,
                &ctx_pub,
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        let ctx_c1 = signer.ctx("2026-12-12T00:02:15Z");
        let node1 = random_id().unwrap();
        assert!(matches!(
            db.claim_workflow_step_dispatch_guarded(
                &w1.operation_id,
                &w1.item_id,
                &node1,
                None,
                &ctx_c1,
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap(),
            WorkflowClaimOutcome::Claimed(_)
        ));
        db.record_workflow_step_dispatch_result_guarded(
            &w1.operation_id,
            &w1.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: Some(&json!({
                    "verificationRecord": {
                        "name": "_spaceship.biteyou.com",
                        "value": "verify-secret-token"
                    }
                })),
                immediate_anchor: None,
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:02:16Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        // Step 2: Porkbun TXT verification inherits verificationRecord from Step 1
        let w2 = db
            .next_workflow_work_guarded(
                Some(&pub_app.operation_id),
                "2026-12-12T00:02:20Z",
                true,
                &ctx_pub,
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(w2.platform, "porkbun");
        assert_eq!(
            w2.parent_output.as_ref().unwrap()["verificationRecord"]["value"],
            "verify-secret-token"
        );
        let node2 = random_id().unwrap();
        assert!(matches!(
            db.claim_workflow_step_dispatch_guarded(
                &w2.operation_id,
                &w2.item_id,
                &node2,
                Some(&json!({"name": "_spaceship.biteyou.com", "digest": "tok"})),
                &signer.ctx("2026-12-12T00:02:25Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap(),
            WorkflowClaimOutcome::Claimed(_)
        ));
        db.record_workflow_step_dispatch_result_guarded(
            &w2.operation_id,
            &w2.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: None,
                immediate_anchor: None,
                verified_txt: Some(VerifiedTxtDigestUpdate {
                    record_name_ascii: "_spaceship.biteyou.com",
                    txt_value: "verify-secret-token",
                }),
            },
            &signer.ctx("2026-12-12T00:02:26Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        // Now SwitchDnsProvider from Porkbun -> Cloudflare: must exclude verification TXT & require high_risk_acknowledged.
        let switch_intent = WorkflowIntentSpec::SwitchDnsProvider {
            targets: vec![DnsSwitchTargetSpec {
                entity_id: "biteyou.com".to_owned(),
                target_dns_platform: "cloudflare".to_owned(),
                target_connection_label: None,
                migrate_observed_records: true,
            }],
        };
        let switch_preview = db
            .preview_workflow_plan_guarded(
                &switch_intent,
                "2026-12-12T00:03:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        assert_eq!(switch_preview.workflow_risk_level, "high");
        assert_eq!(switch_preview.steps[1].step_kind, "dns_record_import");
        assert_eq!(switch_preview.steps[1].migrated_record_count, 1); // Only A record
        assert_eq!(switch_preview.steps[1].unmigrated_record_count, 1); // Verification TXT excluded

        let missing_ack = db.approve_workflow_plan_guarded(
            &switch_preview.plan_id,
            &switch_preview.plan_hash,
            false,
            &signer.ctx("2026-12-12T00:03:05Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        );
        assert_eq!(missing_ack, Err(BusinessDatabaseError::InvalidInput));

        let sw_app = db
            .approve_workflow_plan_guarded(
                &switch_preview.plan_id,
                &switch_preview.plan_hash,
                true,
                &signer.ctx("2026-12-12T00:03:06Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();

        // Execute Step 1 (CF provision), Step 1b (record import), Step 2 (Spaceship NS update), Step 3 (succession).
        let s1 = db
            .next_workflow_work_guarded(
                Some(&sw_app.operation_id),
                "2026-12-12T00:03:10Z",
                true,
                &signer.ctx("2026-12-12T00:03:10Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        db.claim_workflow_step_dispatch_guarded(
            &s1.operation_id,
            &s1.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:03:11Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        db.record_workflow_step_dispatch_result_guarded(
            &s1.operation_id,
            &s1.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: Some(&json!({
                    "newNameservers": ["amy.ns.cloudflare.com", "bob.ns.cloudflare.com"]
                })),
                immediate_anchor: None,
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:03:12Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let s1b = db
            .next_workflow_work_guarded(
                Some(&sw_app.operation_id),
                "2026-12-12T00:03:13Z",
                true,
                &signer.ctx("2026-12-12T00:03:13Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(s1b.step_kind, "dns_record_import");
        db.claim_workflow_step_dispatch_guarded(
            &s1b.operation_id,
            &s1b.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:03:14Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        db.record_workflow_step_dispatch_result_guarded(
            &s1b.operation_id,
            &s1b.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: None,
                immediate_anchor: None,
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:03:15Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let s2 = db
            .next_workflow_work_guarded(
                Some(&sw_app.operation_id),
                "2026-12-12T00:03:16Z",
                true,
                &signer.ctx("2026-12-12T00:03:16Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(s2.step_kind, "registrar_nameserver_update");
        assert_eq!(s2.platform, "spaceship");
        db.claim_workflow_step_dispatch_guarded(
            &s2.operation_id,
            &s2.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:03:17Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        db.record_workflow_step_dispatch_result_guarded(
            &s2.operation_id,
            &s2.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: None,
                immediate_anchor: None,
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:03:18Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let s3 = db
            .next_workflow_work_guarded(
                Some(&sw_app.operation_id),
                "2026-12-12T00:03:20Z",
                false,
                &signer.ctx("2026-12-12T00:03:20Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(s3.kind, WorkflowWorkKind::ReconcileAndSucceedZone);

        // First poll: zone still pending propagation
        let pend = db
            .complete_dns_zone_succession_step_guarded(
                &s3.operation_id,
                &s3.item_id,
                "device-1",
                1,
                Some(&DnsZoneScanItem {
                    domain: "biteyou.com".to_owned(),
                    zone_status: "pending".to_owned(),
                    authoritative_nameservers: vec![
                        "amy.ns.cloudflare.com".to_owned(),
                        "bob.ns.cloudflare.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "cf-v1".to_owned(),
                    external_zone_id: Some("cf-z1".to_owned()),
                }),
                Some(&[
                    "amy.ns.cloudflare.com".to_owned(),
                    "bob.ns.cloudflare.com".to_owned(),
                ]),
                "2026-12-12T00:04:00Z",
                "2026-12-12T00:03:25Z",
                || Ok(()),
            )
            .unwrap();
        assert!(matches!(
            pend,
            ZoneSuccessionOutcome::PendingPropagation { .. }
        ));

        // Second poll: zone active & matching -> ADR-0033 succession
        let done = db
            .complete_dns_zone_succession_step_guarded(
                &s3.operation_id,
                &s3.item_id,
                "device-1",
                1,
                Some(&DnsZoneScanItem {
                    domain: "biteyou.com".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "amy.ns.cloudflare.com".to_owned(),
                        "bob.ns.cloudflare.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "cf-v2".to_owned(),
                    external_zone_id: Some("cf-z1".to_owned()),
                }),
                Some(&[
                    "amy.ns.cloudflare.com".to_owned(),
                    "bob.ns.cloudflare.com".to_owned(),
                ]),
                "2026-12-12T00:04:30Z",
                "2026-12-12T00:04:05Z",
                || Ok(()),
            )
            .unwrap();
        match done {
            ZoneSuccessionOutcome::Succeeded(receipt) => {
                assert_eq!(receipt.disposition, "committed");
                assert_eq!(receipt.provider_kind, "cloudflare");
                assert_eq!(receipt.validation_status, "verified");
                assert_eq!(receipt.binding_generation, 2);
            }
            ZoneSuccessionOutcome::PendingPropagation { .. } => panic!("expected zone succession"),
        }

        let status = db
            .read_workflow_plan_status(&switch_preview.plan_id)
            .unwrap()
            .unwrap();
        assert_eq!(status.plan_phase, "completed");
        assert_eq!(status.operation_phase.as_deref(), Some("completed"));
        assert!(!has_unattested_attempt(db.store.raw_connection(), "workspace-local").unwrap());
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies rotation safety across queued steps vs outcome_unknown reconciliation"
    )]
    fn rotation_refuses_queued_step_but_allows_outcome_unknown_reconciliation_and_immediate_anchor()
    {
        let (_dir, mut db, signer) = setup_db();
        let af_id = "44444444-4444-4444-8444-444444444444";
        let fp = "a".repeat(64);
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: af_id,
                connection_incarnation_id: None,
                platform: "afternic",
                display_label: "Afternic",
                roles: &["marketplace".to_owned()],
                granted_capabilities: &[
                    "afternic:marketplace:observe".to_owned(),
                    "afternic:marketplace:write".to_owned(),
                ],
                account_fingerprint: &fp,
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();

        let intent = WorkflowIntentSpec::RepriceListings {
            targets: vec![
                MarketplaceTargetSpec {
                    entity_id: "aie.cc".to_owned(),
                    target_platforms: vec!["afternic".to_owned()],
                    terms: MarketplaceListingTermsSpec {
                        currency: "USD".to_owned(),
                        buy_now_cents: Some(500_000),
                        floor_price_cents: None,
                        min_offer_cents: None,
                        auto_accept_cents: None,
                        hidden: None,
                        lease_to_own: None,
                        lease_max_months: None,
                        for_sale: None,
                        disclosure_accepted: true,
                        extensions: None,
                    },
                },
                MarketplaceTargetSpec {
                    entity_id: "biteyou.com".to_owned(),
                    target_platforms: vec!["afternic".to_owned()],
                    terms: MarketplaceListingTermsSpec {
                        currency: "USD".to_owned(),
                        buy_now_cents: Some(600_000),
                        floor_price_cents: None,
                        min_offer_cents: None,
                        auto_accept_cents: None,
                        hidden: None,
                        lease_to_own: None,
                        lease_max_months: None,
                        for_sale: None,
                        disclosure_accepted: true,
                        extensions: None,
                    },
                },
            ],
        };
        let preview = db
            .preview_workflow_plan_guarded(
                &intent,
                "2026-12-12T00:01:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        let app = db
            .approve_workflow_plan_guarded(
                &preview.plan_id,
                &preview.plan_hash,
                false,
                &signer.ctx("2026-12-12T00:01:05Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();

        // Dispatch item 0 (aie.cc), then crash mid-flight -> cold-start moves it to outcome_unknown.
        let w0 = db
            .next_workflow_work_guarded(
                Some(&app.operation_id),
                "2026-12-12T00:01:10Z",
                true,
                &signer.ctx("2026-12-12T00:01:10Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        db.claim_workflow_step_dispatch_guarded(
            &w0.operation_id,
            &w0.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:01:12Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        assert_eq!(
            db.recover_interrupted_workflows_on_cold_start_guarded("2026-12-12T00:01:15Z", || Ok(
                ()
            ))
            .unwrap(),
            1
        );

        // Same-account in-place credential rotation increments credential_generation 1 -> 2.
        db.rotate_provider_connection_guarded(
            &RotateProviderInput {
                connection_id: af_id,
                display_label: None,
                roles: &["marketplace".to_owned()],
                granted_capabilities: &[
                    "afternic:marketplace:observe".to_owned(),
                    "afternic:marketplace:write".to_owned(),
                ],
                account_fingerprint: &fp,
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:01:20Z",
            },
            || Ok(()),
        )
        .unwrap();

        // Reconcile outcome_unknown item 0 MUST succeed even after rotation + write immediate anchor.
        let fence = db
            .open_reconciliation_read_fence(&signer.ctx("2026-12-12T00:01:25Z"))
            .unwrap();
        db.reconcile_workflow_step_guarded(
            &w0.operation_id,
            &w0.item_id,
            Some(&fence),
            WorkflowReconcileOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: None,
                immediate_anchor: Some(ImmediateListingAnchorUpdate {
                    listing_status: "active",
                    currency: Some("USD"),
                    amount: Some("5000.00"),
                    for_sale: Some(true),
                    fixed_price: Some(true),
                    observed_at: "2026-12-12T00:01:25Z",
                    provider_version_token: "af-live-1",
                    external_listing_id: Some("lst-1"),
                }),
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:01:25Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        // Queued item 1 (biteyou.com) created under generation 1 must be REFUSED with connection_changed.
        let w1 = db
            .next_workflow_work_guarded(
                Some(&app.operation_id),
                "2026-12-12T00:01:30Z",
                true,
                &signer.ctx("2026-12-12T00:01:30Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        let claim1 = db
            .claim_workflow_step_dispatch_guarded(
                &w1.operation_id,
                &w1.item_id,
                &random_id().unwrap(),
                None,
                &signer.ctx("2026-12-12T00:01:31Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        assert!(matches!(
            claim1,
            WorkflowClaimOutcome::RefusedConnectionChanged(_)
        ));

        let sales = db.read_sales(0, 10).unwrap();
        let row = sales
            .window
            .rows
            .iter()
            .find(|r| r.entity_id == "aie.cc")
            .unwrap();
        assert_eq!(
            row.listing.asking_price.as_ref().map(|p| p.amount.as_str()),
            Some("5000.00")
        );
        assert!(!has_unattested_attempt(db.store.raw_connection(), "workspace-local").unwrap());
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies parent failure DAG cascade and Cloudflare registrar ManualTask fallback"
    )]
    fn parent_step_failed_cascades_and_cloudflare_registrar_opens_manual_ns_task() {
        let (_dir, mut db, signer) = setup_db();
        let ss_id = "55555555-5555-4555-8555-555555555555";
        let cf_id = "66666666-6666-4666-8666-666666666666";

        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: ss_id,
                connection_incarnation_id: None,
                platform: "spaceship",
                display_label: "Spaceship",
                roles: &["marketplace".to_owned()],
                granted_capabilities: &[
                    "spaceship:marketplace:observe".to_owned(),
                    "spaceship:marketplace:write".to_owned(),
                ],
                account_fingerprint: &"4".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: cf_id,
                connection_incarnation_id: None,
                platform: "cloudflare",
                display_label: "Cloudflare",
                roles: &["registrar".to_owned(), "dns".to_owned()],
                granted_capabilities: &[
                    "cloudflare:registrar:observe".to_owned(),
                    "cloudflare:dns:observe".to_owned(),
                    "cloudflare:dns:write".to_owned(),
                ],
                account_fingerprint: &"5".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:01Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: cf_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:00:10Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "aie.cc".to_owned(),
                    registrar_name: Some("cloudflare".to_owned()),
                    registered_on: Some("2020-01-01".to_owned()),
                    expires_on: Some("2030-01-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(true),
                    authoritative_nameservers: vec![
                        "ns1.old-dns.net".to_owned(),
                        "ns2.old-dns.net".to_owned(),
                    ],
                    provider_version_token: "cf-r1".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        // Bind initial non-CF DNS zone on porkbun or skip -> test parent failure cascade on SellerHub + CF TXT first:
        let pb_id = "77777777-7777-4777-8777-777777777777";
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: pb_id,
                connection_incarnation_id: None,
                platform: "porkbun",
                display_label: "Porkbun",
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "porkbun:dns:observe".to_owned(),
                    "porkbun:dns:write".to_owned(),
                ],
                account_fingerprint: &"6".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:02Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: pb_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:00:20Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "aie.cc".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "curitiba.ns.porkbun.com".to_owned(),
                        "fortaleza.ns.porkbun.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "pb-aie".to_owned(),
                    external_zone_id: None,
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let pub_intent = WorkflowIntentSpec::PublishListings {
            targets: vec![MarketplaceTargetSpec {
                entity_id: "aie.cc".to_owned(),
                target_platforms: vec!["spaceship".to_owned()],
                terms: MarketplaceListingTermsSpec {
                    currency: "USD".to_owned(),
                    buy_now_cents: Some(150_000),
                    floor_price_cents: None,
                    min_offer_cents: None,
                    auto_accept_cents: None,
                    hidden: None,
                    lease_to_own: None,
                    lease_max_months: None,
                    for_sale: None,
                    disclosure_accepted: true,
                    extensions: None,
                },
            }],
        };
        let pv = db
            .preview_workflow_plan_guarded(
                &pub_intent,
                "2026-12-12T00:01:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        let app = db
            .approve_workflow_plan_guarded(
                &pv.plan_id,
                &pv.plan_hash,
                false,
                &signer.ctx("2026-12-12T00:01:05Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        // Fail parent step 0 via preflight refusal -> child step 1 must cascade to parent_step_failed!
        let w0 = db
            .next_workflow_work_guarded(
                Some(&app.operation_id),
                "2026-12-12T00:01:10Z",
                true,
                &signer.ctx("2026-12-12T00:01:10Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        db.refuse_workflow_step_preflight_guarded(
            &w0.operation_id,
            &w0.item_id,
            "already_present",
            &signer.ctx("2026-12-12T00:01:12Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let status = db.read_workflow_plan_status(&pv.plan_id).unwrap().unwrap();
        assert_eq!(status.plan_phase, "completed");
        assert_eq!(status.steps[0].effective_status, "failed_final");
        assert_eq!(status.steps[1].effective_status, "failed_final");

        // Now SwitchDnsProvider for aie.cc (Cloudflare Registrar -> manual_fallback Step 2).
        let sw_pv = db
            .preview_workflow_plan_guarded(
                &WorkflowIntentSpec::SwitchDnsProvider {
                    targets: vec![DnsSwitchTargetSpec {
                        entity_id: "aie.cc".to_owned(),
                        target_dns_platform: "cloudflare".to_owned(),
                        target_connection_label: None,
                        migrate_observed_records: false,
                    }],
                },
                "2026-12-12T00:02:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        assert_eq!(sw_pv.steps[1].mode, "manual_fallback");
        assert_eq!(
            sw_pv.steps[1].blocked_reason.as_deref(),
            Some("official_api_absent")
        );
        let sw_app = db
            .approve_workflow_plan_guarded(
                &sw_pv.plan_id,
                &sw_pv.plan_hash,
                true,
                &signer.ctx("2026-12-12T00:02:05Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        assert_eq!(sw_app.manual_tasks_opened, 0); // Step 2 stays queued until Step 1 succeeds

        let s1 = db
            .next_workflow_work_guarded(
                Some(&sw_app.operation_id),
                "2026-12-12T00:02:10Z",
                true,
                &signer.ctx("2026-12-12T00:02:10Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        db.claim_workflow_step_dispatch_guarded(
            &s1.operation_id,
            &s1.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:02:11Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        db.record_workflow_step_dispatch_result_guarded(
            &s1.operation_id,
            &s1.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: Some(&json!({
                    "newNameservers": ["nina.ns.cloudflare.com", "owen.ns.cloudflare.com"]
                })),
                immediate_anchor: None,
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:02:12Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let tasks = db.list_open_manual_tasks(10).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].task_kind, "nameserver_switch");
        assert_eq!(
            tasks[0].target_nameservers,
            vec!["nina.ns.cloudflare.com", "owen.ns.cloudflare.com"]
        );

        db.resolve_manual_task_guarded(
            &tasks[0].task_id,
            true,
            "2026-12-12T00:02:20Z",
            &signer.ctx("2026-12-12T00:02:20Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        let s3 = db
            .next_workflow_work_guarded(
                Some(&sw_app.operation_id),
                "2026-12-12T00:02:25Z",
                false,
                &signer.ctx("2026-12-12T00:02:25Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(s3.kind, WorkflowWorkKind::ReconcileAndSucceedZone);
        assert!(!has_unattested_attempt(db.store.raw_connection(), "workspace-local").unwrap());
        let _ = resolve_workflow_plan;
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies immediate delist anchor and full-scan absence without false unknown state"
    )]
    fn immediate_delist_and_full_scan_absence_clear_listing_without_unknown_ghost() {
        let (_dir, mut db, signer) = setup_db();
        let af_id = "88888888-8888-4888-8888-888888888888";
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: af_id,
                connection_incarnation_id: None,
                platform: "afternic",
                display_label: "Afternic Main",
                roles: &["marketplace".to_owned()],
                granted_capabilities: &[
                    "afternic:marketplace:observe".to_owned(),
                    "afternic:marketplace:write".to_owned(),
                ],
                account_fingerprint: &"8".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();

        let make_target = |cents: Option<u64>| MarketplaceTargetSpec {
            entity_id: "aie.cc".to_owned(),
            target_platforms: vec!["afternic".to_owned()],
            terms: MarketplaceListingTermsSpec {
                currency: "USD".to_owned(),
                buy_now_cents: cents,
                floor_price_cents: None,
                min_offer_cents: None,
                auto_accept_cents: None,
                hidden: None,
                lease_to_own: None,
                lease_max_months: None,
                for_sale: None,
                disclosure_accepted: true,
                extensions: None,
            },
        };

        // 1. Publish listing + immediate anchor -> active listing visible in read_sales().
        let pub_pv = db
            .preview_workflow_plan_guarded(
                &WorkflowIntentSpec::PublishListings {
                    targets: vec![make_target(Some(250_000))],
                },
                "2026-12-12T00:01:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        let pub_app = db
            .approve_workflow_plan_guarded(
                &pub_pv.plan_id,
                &pub_pv.plan_hash,
                true,
                &signer.ctx("2026-12-12T00:01:01Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        let w1 = db
            .next_workflow_work_guarded(
                Some(&pub_app.operation_id),
                "2026-12-12T00:01:02Z",
                true,
                &signer.ctx("2026-12-12T00:01:02Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        db.claim_workflow_step_dispatch_guarded(
            &w1.operation_id,
            &w1.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:01:03Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        db.record_workflow_step_dispatch_result_guarded(
            &w1.operation_id,
            &w1.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: Some(&json!({"status": "active"})),
                immediate_anchor: Some(ImmediateListingAnchorUpdate {
                    listing_status: "active",
                    currency: Some("USD"),
                    amount: Some("2500"),
                    for_sale: Some(true),
                    fixed_price: Some(true),
                    observed_at: "2026-12-12T00:01:04Z",
                    provider_version_token: "imm-create-1",
                    external_listing_id: Some("af-aie"),
                }),
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:01:04Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let sales1 = db.read_sales(0, 10).unwrap();
        assert_eq!(sales1.total_rows, 1);
        assert_eq!(sales1.active_listing_count, 1);
        assert_eq!(sales1.window.rows[0].listing.listing_status, "active");

        // 2. Delist listing + immediate anchor -> immediately 0 rows in read_sales (NOT Unknown ghost).
        let del_pv = db
            .preview_workflow_plan_guarded(
                &WorkflowIntentSpec::DelistListings {
                    targets: vec![make_target(Some(250_000))],
                },
                "2026-12-12T00:02:00Z",
                "2026-12-12T00:30:00Z",
                || Ok(()),
            )
            .unwrap();
        let del_app = db
            .approve_workflow_plan_guarded(
                &del_pv.plan_id,
                &del_pv.plan_hash,
                true,
                &signer.ctx("2026-12-12T00:02:01Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        let w2 = db
            .next_workflow_work_guarded(
                Some(&del_app.operation_id),
                "2026-12-12T00:02:02Z",
                true,
                &signer.ctx("2026-12-12T00:02:02Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap()
            .unwrap();
        db.claim_workflow_step_dispatch_guarded(
            &w2.operation_id,
            &w2.item_id,
            &random_id().unwrap(),
            None,
            &signer.ctx("2026-12-12T00:02:03Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();
        db.record_workflow_step_dispatch_result_guarded(
            &w2.operation_id,
            &w2.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: Some(&json!({"status": "unlisted"})),
                immediate_anchor: Some(ImmediateListingAnchorUpdate {
                    listing_status: "unlisted",
                    currency: None,
                    amount: None,
                    for_sale: Some(false),
                    fixed_price: None,
                    observed_at: "2026-12-12T00:02:04Z",
                    provider_version_token: "imm-delist-1",
                    external_listing_id: Some("af-aie"),
                }),
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:02:04Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let sales2 = db.read_sales(0, 10).unwrap();
        assert_eq!(sales2.total_rows, 0);
        assert_eq!(sales2.active_listing_count, 0);
        assert!(sales2.window.rows.is_empty());
        assert_eq!(db.read_asset_library(0, 10, "").unwrap().listing_count, 0);
        let eff_status2: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT listing_status FROM marketplace_listing_observations_read_facts
                 WHERE entity_id = 'aie.cc' AND binding_connection_id = ?1",
                params![af_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(eff_status2, "unlisted");

        // 2b. Empty succeeded Marketplace scan right after immediate delist keeps unlisted suppressed.
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: af_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:02:30Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Marketplace(vec![]),
            },
            || Ok(()),
        )
        .unwrap();
        let sales2b = db.read_sales(0, 10).unwrap();
        assert_eq!(sales2b.total_rows, 0);
        assert_eq!(sales2b.active_listing_count, 0);
        assert_eq!(db.read_asset_library(0, 10, "").unwrap().listing_count, 0);

        // 3. Relist via full Marketplace scan -> active again.
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: af_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:03:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Marketplace(vec![MarketplaceListingScanItem {
                    domain: "aie.cc".to_owned(),
                    listing_status: "active".to_owned(),
                    asking_price_currency: Some("USD".to_owned()),
                    asking_price_amount: Some("3000".to_owned()),
                    for_sale: Some(true),
                    fixed_price: Some(true),
                    availability: "available".to_owned(),
                    provider_version_token: "scan-relist-1".to_owned(),
                    external_listing_id: Some("af-aie".to_owned()),
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let sales3 = db.read_sales(0, 10).unwrap();
        assert_eq!(sales3.total_rows, 1);
        assert_eq!(sales3.active_listing_count, 1);

        // 4. Subsequent full Marketplace scan omitting aie.cc -> detached + unlisted -> 0 rows, zero Unknown ghost.
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: af_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:04:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Marketplace(vec![]),
            },
            || Ok(()),
        )
        .unwrap();

        let sales4 = db.read_sales(0, 10).unwrap();
        assert_eq!(sales4.total_rows, 0);
        assert_eq!(sales4.active_listing_count, 0);
        assert!(sales4.window.rows.is_empty());
        assert_eq!(db.read_asset_library(0, 10, "").unwrap().listing_count, 0);
        let eff_status4: String = db
            .store
            .raw_connection()
            .query_row(
                "SELECT listing_status FROM marketplace_listing_observations_read_facts
                 WHERE entity_id = 'aie.cc' AND binding_connection_id = ?1",
                params![af_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(eff_status4, "unlisted");

        // 5. Subsequent full succeeded scans (empty, and with only other.com) must NOT resurrect aie.cc as Unknown.
        for (ts, payload) in [
            ("2026-12-12T00:05:00Z", vec![]),
            (
                "2026-12-12T00:06:00Z",
                vec![MarketplaceListingScanItem {
                    domain: "other.com".to_owned(),
                    listing_status: "active".to_owned(),
                    asking_price_currency: Some("USD".to_owned()),
                    asking_price_amount: Some("1200".to_owned()),
                    for_sale: Some(true),
                    fixed_price: Some(true),
                    availability: "available".to_owned(),
                    provider_version_token: "scan-other-1".to_owned(),
                    external_listing_id: Some("af-other".to_owned()),
                }],
            ),
        ] {
            db.record_provider_role_scan_guarded(
                &RoleScanCommitInput {
                    connection_id: af_id,
                    device_id: "device-1",
                    lease_epoch: 1,
                    observed_at: ts,
                    account_scope_digest: None,
                    payload: RoleScanPayload::Marketplace(payload),
                },
                || Ok(()),
            )
            .unwrap();
            let sales_s2 = db.read_sales(0, 10).unwrap();
            assert!(
                !sales_s2.window.rows.iter().any(|r| r.entity_id == "aie.cc"),
                "aie.cc must stay suppressed on succeeded scan {ts}"
            );
        }

        // 6. A partial marketplace scan conservatively degrades the detached unlisted observation to Unknown.
        db.upsert_domain_asset(
            "wf-seed-deleted",
            "2026-12-12T00:00:00Z",
            &DomainAssetWrite {
                entity_id: "deleted.com".to_owned(),
                note: None,
                portfolio_id: None,
                tags: vec![],
                target_price: None,
            },
        )
        .unwrap();
        let del_ver = db
            .read_asset_library(0, 10, "deleted.com")
            .unwrap()
            .window
            .rows
            .into_iter()
            .find(|r| r.id == "deleted.com")
            .unwrap()
            .asset_version;
        db.delete_domain_asset(
            "wf-del-deleted",
            del_ver,
            "device-1",
            1,
            "2026-12-12T00:00:01Z",
            "deleted.com",
            true,
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: af_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:07:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Marketplace(vec![MarketplaceListingScanItem {
                    domain: "deleted.com".to_owned(),
                    listing_status: "active".to_owned(),
                    asking_price_currency: Some("USD".to_owned()),
                    asking_price_amount: Some("999".to_owned()),
                    for_sale: Some(true),
                    fixed_price: Some(true),
                    availability: "available".to_owned(),
                    provider_version_token: "scan-partial-1".to_owned(),
                    external_listing_id: Some("af-del".to_owned()),
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        let sales_partial = db.read_sales(0, 10).unwrap();
        let aie_partial = sales_partial
            .window
            .rows
            .iter()
            .find(|r| r.entity_id == "aie.cc")
            .expect("partial scan must surface conservative Unknown for unverified absence");
        assert_eq!(aie_partial.listing.listing_status, "unknown");
    }

    #[test]
    fn list_workflow_plan_statuses_clamps_limit_and_orders_newest_first() {
        let (_dir, mut db, _signer) = setup_db();
        let af_id = "11111111-1111-4111-8111-111111111111";
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: af_id,
                connection_incarnation_id: None,
                platform: "afternic",
                display_label: "Afternic",
                roles: &["marketplace".to_owned()],
                granted_capabilities: &[
                    "afternic:marketplace:observe".to_owned(),
                    "afternic:marketplace:write".to_owned(),
                ],
                account_fingerprint: &"1".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: af_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:00:01Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Marketplace(vec![MarketplaceListingScanItem {
                    domain: "aie.cc".to_owned(),
                    listing_status: "unlisted".to_owned(),
                    asking_price_currency: None,
                    asking_price_amount: None,
                    for_sale: Some(false),
                    fixed_price: None,
                    availability: "available".to_owned(),
                    provider_version_token: "v0".to_owned(),
                    external_listing_id: None,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        let intent = WorkflowIntentSpec::PublishListings {
            targets: vec![MarketplaceTargetSpec {
                entity_id: "aie.cc".to_owned(),
                target_platforms: vec!["afternic".to_owned()],
                terms: MarketplaceListingTermsSpec {
                    currency: "USD".to_owned(),
                    buy_now_cents: Some(150_000),
                    floor_price_cents: None,
                    min_offer_cents: None,
                    auto_accept_cents: None,
                    hidden: None,
                    lease_to_own: None,
                    lease_max_months: None,
                    for_sale: Some(true),
                    disclosure_accepted: true,
                    extensions: None,
                },
            }],
        };
        let p1 = db
            .preview_workflow_plan_guarded(
                &intent,
                "2026-12-12T00:01:00Z",
                "2026-12-12T00:10:00Z",
                || Ok(()),
            )
            .unwrap();
        let p2 = db
            .preview_workflow_plan_guarded(
                &intent,
                "2026-12-12T00:02:00Z",
                "2026-12-12T00:11:00Z",
                || Ok(()),
            )
            .unwrap();

        let clamped_zero = db.list_workflow_plan_statuses(0).unwrap();
        assert_eq!(clamped_zero.len(), 1);
        assert_eq!(clamped_zero[0].plan_id, p2.plan_id);

        let all = db.list_workflow_plan_statuses(100).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].plan_id, p2.plan_id);
        assert_eq!(all[1].plan_id, p1.plan_id);

        // Null intent_kind legacy/non-workflow plan rows must be excluded from list_workflow_plan_statuses.
        db.store
            .raw_connection()
            .execute(
                "UPDATE operation_plans SET intent_kind = NULL WHERE workspace_id = ?1 AND plan_id = ?2",
                params![db.workspace_id, p1.plan_id],
            )
            .unwrap();
        let filtered = db.list_workflow_plan_statuses(100).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].plan_id, p2.plan_id);
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "one scenario follows the manual TXT fallback from planning to its recorded task"
    )]
    fn manual_txt_fallback_without_bound_dns_classifies_as_dns_verification_txt_with_record() {
        let (_dir, mut db, signer) = setup_db();
        let sh_id = "22222222-2222-4222-8222-222222222222";
        let caps = [
            "spaceship:marketplace:observe".to_owned(),
            "spaceship:marketplace:write".to_owned(),
        ];
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: sh_id,
                connection_incarnation_id: None,
                platform: "spaceship",
                display_label: "Spaceship",
                roles: &["marketplace".to_owned()],
                granted_capabilities: &caps,
                account_fingerprint: &"2".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        let scan_item = MarketplaceListingScanItem {
            domain: "external-dns.com".to_owned(),
            listing_status: "unlisted".to_owned(),
            asking_price_currency: None,
            asking_price_amount: None,
            for_sale: Some(false),
            fixed_price: None,
            availability: "available".to_owned(),
            provider_version_token: "v0".to_owned(),
            external_listing_id: None,
        };
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: sh_id,
                device_id: "device-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:00:01Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Marketplace(vec![scan_item]),
            },
            || Ok(()),
        )
        .unwrap();

        let terms: MarketplaceListingTermsSpec = serde_json::from_value(json!({
            "currency": "USD", "buyNowCents": 120_000, "floorPriceCents": null,
            "minOfferCents": null, "autoAcceptCents": null, "hidden": null,
            "leaseToOwn": null, "leaseMaxMonths": null, "forSale": true,
            "disclosureAccepted": true, "extensions": null
        }))
        .unwrap();
        let intent = WorkflowIntentSpec::PublishListings {
            targets: vec![MarketplaceTargetSpec {
                entity_id: "external-dns.com".to_owned(),
                target_platforms: vec!["spaceship".to_owned()],
                terms,
            }],
        };
        let preview = db
            .preview_workflow_plan_guarded(
                &intent,
                "2026-12-12T00:01:00Z",
                "2026-12-12T00:10:00Z",
                || Ok(()),
            )
            .unwrap();
        assert_eq!(
            (
                preview.steps.len(),
                preview.steps[1].step_kind.as_str(),
                preview.steps[1].mode.as_str()
            ),
            (2, "manual_task", "manual_fallback")
        );

        let app = db
            .approve_workflow_plan_guarded(
                &preview.plan_id,
                &preview.plan_hash,
                false,
                &signer.ctx("2026-12-12T00:01:05Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        let step0 = &preview.steps[0];
        let claimed = db
            .claim_workflow_step_dispatch_guarded(
                &app.operation_id,
                &step0.item_id,
                &step0.step_id,
                None,
                &signer.ctx("2026-12-12T00:01:06Z"),
                &mut signer.signer_fn(),
                || Ok(()),
            )
            .unwrap();
        assert!(matches!(claimed, WorkflowClaimOutcome::Claimed(_)));

        let out = json!({ "verificationRecord": { "name": "_spaceship.external-dns.com", "value": "spaceship-verify-token-123" } });
        db.record_workflow_step_dispatch_result_guarded(
            &app.operation_id,
            &step0.item_id,
            WorkflowDispatchOutcome::Succeeded {
                outcome: "matched",
                reason: None,
                runtime_output: Some(&out),
                immediate_anchor: None,
                verified_txt: None,
            },
            &signer.ctx("2026-12-12T00:01:07Z"),
            &mut signer.signer_fn(),
            || Ok(()),
        )
        .unwrap();

        let tasks = db.list_open_manual_tasks(10).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].task_kind, "dns_verification_txt");
        assert_eq!(tasks[0].connection_id, None);
        assert_eq!(
            tasks[0].verification_record,
            Some(out["verificationRecord"].clone())
        );
    }
}
