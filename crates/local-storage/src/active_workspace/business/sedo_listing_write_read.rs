//! Redacted readback of approved Sedo listing write batches and per-domain outcomes.
use super::{
    BusinessDatabase, BusinessDatabaseError, Deserialize, DesktopSedoListingWriteTerms,
    DesktopSedoWriteAction, KIND, MAX_TARGETS, OptionalExtension, Result, Serialize, is_uuid_v4,
    params, read_plan, request_digest, storage, validate_timestamp,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSedoListingWriteStatusRequest {
    pub schema_version: u8,
    pub plan_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSedoListingWriteStatus {
    pub schema_version: u8,
    pub write_qualified: bool,
    pub write_entitled: bool,
    pub execution_available: bool,
    recent: Vec<DesktopSedoListingWritePlanSummary>,
    pub(super) plan: Option<DesktopSedoListingWritePlanStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSedoListingWritePlanSummary {
    plan_id: String,
    connection_label: String,
    action: DesktopSedoWriteAction,
    created_at: String,
    phase: String,
    count: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopSedoListingWritePlanStatus {
    plan_id: String,
    plan_hash: String,
    connection_id: String,
    action: DesktopSedoWriteAction,
    expires_at: String,
    pub(crate) state: &'static str,
    pub(crate) items: Vec<DesktopSedoListingWriteItemStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopSedoListingWriteItemStatus {
    pub(crate) terms: DesktopSedoListingWriteTerms,
    pub(crate) state: &'static str,
    pub(crate) reason: Option<&'static str>,
    pub(super) retry_at: Option<String>,
}

fn parse_action(raw: &str) -> Result<DesktopSedoWriteAction> {
    match raw {
        "domain_insert" => Ok(DesktopSedoWriteAction::DomainInsert),
        "domain_edit" => Ok(DesktopSedoWriteAction::DomainEdit),
        "domain_delete" => Ok(DesktopSedoWriteAction::DomainDelete),
        _ => Err(BusinessDatabaseError::StorageRejected),
    }
}

impl BusinessDatabase {
    pub(crate) fn read_sedo_listing_write_status(
        &self,
        request: &DesktopSedoListingWriteStatusRequest,
        at: &str,
        write_qualified: bool,
        write_entitled: bool,
        execution_available: bool,
    ) -> Result<DesktopSedoListingWriteStatus> {
        let bad = BusinessDatabaseError::StorageRejected;
        if request.schema_version != 1
            || request.plan_id.as_deref().is_some_and(|id| !is_uuid_v4(id))
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        validate_timestamp(Some(at.to_owned())).map_err(|_| BusinessDatabaseError::InvalidInput)?;
        let db = self.store.raw_connection();
        let workspace = &self.workspace_id;
        let mut stmt = db
            .prepare(
                "SELECT p.plan_id,c.display_label,json_extract(i.new_value_json,'$.action'),
                 p.created_at,
                 CASE
                   WHEN p.phase='awaiting_approval' AND p.expires_at<=?3 THEN 'expired'
                   ELSE p.phase
                 END,p.item_count
                 FROM operation_plans p
                 JOIN operation_plan_items i USING(workspace_id,plan_id)
                 JOIN local_provider_connections c
                   ON c.workspace_id=i.workspace_id AND c.connection_id=i.connection_id
                 WHERE p.workspace_id=?1 AND p.operation_kind=?2 AND i.ordinal=0
                   AND p.phase IN ('awaiting_approval','executing','completed')
                 ORDER BY p.created_at DESC,p.local_commit_sequence DESC,p.plan_id LIMIT 20",
            )
            .map_err(storage)?;
        let rows = stmt
            .query_map(params![workspace, KIND, at], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, u32>(5)?,
                ))
            })
            .map_err(storage)?;
        let mut recent = Vec::new();
        for row in rows {
            let (plan_id, connection_label, raw_action, created_at, phase, count) =
                row.map_err(storage)?;
            let action = parse_action(&raw_action)?;
            if !is_uuid_v4(&plan_id)
                || usize::try_from(count)
                    .ok()
                    .is_none_or(|n| !(1..=MAX_TARGETS).contains(&n))
                || !matches!(
                    phase.as_str(),
                    "awaiting_approval" | "expired" | "executing" | "completed"
                )
            {
                return Err(bad);
            }
            validate_timestamp(Some(created_at.clone())).map_err(|_| bad)?;
            recent.push(DesktopSedoListingWritePlanSummary {
                plan_id,
                connection_label,
                action,
                created_at,
                phase,
                count,
            });
        }
        let chosen = request
            .plan_id
            .as_deref()
            .or_else(|| recent.first().map(|row| row.plan_id.as_str()));
        let plan = chosen
            .map(|id| self.read_sedo_listing_write_plan(id, at))
            .transpose()?;
        Ok(DesktopSedoListingWriteStatus {
            schema_version: 1,
            write_qualified,
            write_entitled,
            execution_available,
            recent,
            plan,
        })
    }

    fn read_sedo_listing_write_plan(
        &self,
        id: &str,
        at: &str,
    ) -> Result<DesktopSedoListingWritePlanStatus> {
        let bad = BusinessDatabaseError::StorageRejected;
        let db = self.store.raw_connection();
        let workspace = &self.workspace_id;
        let plan = read_plan(db, workspace, id)?;
        let operation = db
            .query_row(
                "SELECT o.operation_id,o.phase FROM operations o JOIN afternic_listing_approvals a
                 USING(workspace_id,operation_id,plan_id)
                 WHERE o.workspace_id=?1 AND o.plan_id=?2 AND a.action=?3 AND a.plan_hash=?4",
                params![
                    workspace,
                    id,
                    plan.action.as_str(),
                    super::execution_evidence::hex_to_digest(&plan.hash)?
                ],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(storage)?;
        let state = match (
            plan.phase.as_str(),
            operation.as_ref().map(|(_, phase)| phase.as_str()),
        ) {
            ("awaiting_approval", None) if plan.expires_at.as_str() <= at => "expired",
            ("awaiting_approval", None) => "awaiting_approval",
            ("executing", Some("running")) => "executing",
            ("completed", Some("completed")) => "completed",
            ("completed", Some("partially_failed")) => "partially_failed",
            _ => return Err(bad),
        };
        let mut items = Vec::with_capacity(plan.targets.len());
        for item in &plan.targets {
            let (item_state, reason, retry_at) = if let Some((operation_id, _)) = &operation {
                read_item_attempt_status(
                    db,
                    workspace,
                    id,
                    operation_id,
                    &plan.connection_id,
                    plan.action,
                    &item.item_id,
                    &request_digest(&plan.connection_id, item)?,
                )?
            } else {
                (state, None, None)
            };
            items.push(DesktopSedoListingWriteItemStatus {
                terms: item.terms.clone(),
                state: item_state,
                reason,
                retry_at,
            });
        }
        Ok(DesktopSedoListingWritePlanStatus {
            plan_id: id.to_owned(),
            plan_hash: plan.hash,
            connection_id: plan.connection_id,
            action: plan.action,
            expires_at: plan.expires_at,
            state,
            items,
        })
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "reconciles attempt status against signed audit outcome for one plan item"
)]
fn read_item_attempt_status(
    db: &rusqlite::Connection,
    workspace: &str,
    plan_id: &str,
    operation_id: &str,
    _connection_id: &str,
    action: DesktopSedoWriteAction,
    item_id: &str,
    digest: &str,
) -> Result<(&'static str, Option<&'static str>, Option<String>)> {
    let bad = BusinessDatabaseError::StorageRejected;
    let (status, error, retry, reconciled_outcome): (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = db
        .query_row(
            "SELECT a.status,a.error_code,a.retry_after,(
               SELECT json_extract(d.envelope_json,'$.payloadRedacted.outcome')
               FROM operation_results r
               JOIN workspace_device_audit_outbox d
                 ON d.workspace_id=r.workspace_id
                AND d.audit_event_id=json_extract(r.result_json,'$.auditEventId')
                AND d.event_hash=r.evidence_digest
               WHERE r.workspace_id=a.workspace_id AND r.operation_id=a.operation_id
                 AND r.item_id=a.item_id AND r.attempt_number=a.attempt_number
               ORDER BY r.result_version DESC LIMIT 1
             )
             FROM operation_attempts a
             WHERE a.workspace_id=?1 AND a.plan_id=?2 AND a.operation_id=?3 AND a.item_id=?4
               AND a.attempt_number=1 AND a.request_digest=?5",
            params![workspace, plan_id, operation_id, item_id, digest],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(storage)?;
    validate_timestamp(retry.clone()).map_err(|_| bad)?;
    match (
        status.as_str(),
        error.as_deref(),
        reconciled_outcome.as_deref(),
    ) {
        ("queued", None, _) => Ok(("queued", None, retry)),
        ("queued", Some("read_failed"), _) => Ok(("queued", Some("read_failed"), retry)),
        ("running", None, _) => Ok(("reconciling", None, None)),
        ("waiting_remote", Some("postcondition_pending"), Some("pending_review"))
            if action == DesktopSedoWriteAction::DomainInsert =>
        {
            Ok(("pending_review", Some("postcondition_pending"), retry))
        }
        ("waiting_remote", Some("postcondition_pending"), Some("different")) => {
            Ok(("different", Some("postcondition_pending"), retry))
        }
        ("waiting_remote", Some("read_failed"), _) => {
            Ok(("read_failed", Some("read_failed"), retry))
        }
        ("succeeded", None, Some("matched")) => Ok(("matched", None, None)),
        ("failed_final", Some("precondition_changed"), _) => {
            Ok(("failed_final", Some("precondition_changed"), None))
        }
        ("failed_final", Some("connection_changed"), _) => {
            Ok(("failed_final", Some("connection_changed"), None))
        }
        ("failed_final", Some("provider_state_blocked"), _) => {
            Ok(("failed_final", Some("provider_state_blocked"), None))
        }
        ("failed_final", Some("provider_rejected"), Some("rejected")) => {
            Ok(("failed_final", Some("provider_rejected"), None))
        }
        _ => Err(bad),
    }
}
