//! Redacted readback of approved Atom Standard listing batches and per-domain outcomes.
use super::{
    ACTION, BusinessDatabase, BusinessDatabaseError, Deserialize, KIND, OptionalExtension, Result,
    Serialize, is_uuid_v4, params, read_plan, request_digest, storage, validate_timestamp,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopAtomStandardListingStatusRequest {
    pub schema_version: u8,
    pub plan_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAtomStandardListingStatus {
    pub schema_version: u8,
    pub write_qualified: bool,
    pub write_entitled: bool,
    pub execution_available: bool,
    recent: Vec<DesktopAtomStandardListingPlanSummary>,
    plan: Option<DesktopAtomStandardListingPlanStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopAtomStandardListingPlanSummary {
    plan_id: String,
    connection_label: String,
    created_at: String,
    phase: String,
    count: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopAtomStandardListingPlanStatus {
    plan_id: String,
    plan_hash: String,
    connection_id: String,
    expires_at: String,
    state: &'static str,
    items: Vec<DesktopAtomStandardListingItemStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopAtomStandardListingItemStatus {
    domain: String,
    price_whole_usd: u64,
    state: &'static str,
    reason: Option<&'static str>,
    retry_at: Option<String>,
}

impl BusinessDatabase {
    pub(crate) fn read_atom_standard_listing_status(
        &self,
        request: &DesktopAtomStandardListingStatusRequest,
        at: &str,
        write_qualified: bool,
        write_entitled: bool,
        execution_available: bool,
    ) -> Result<DesktopAtomStandardListingStatus> {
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
                "SELECT p.plan_id,c.display_label,p.created_at,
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
                Ok(DesktopAtomStandardListingPlanSummary {
                    plan_id: row.get(0)?,
                    connection_label: row.get(1)?,
                    created_at: row.get(2)?,
                    phase: row.get(3)?,
                    count: row.get(4)?,
                })
            })
            .map_err(storage)?;
        let recent = rows
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(storage)?;
        for entry in &recent {
            if !is_uuid_v4(&entry.plan_id)
                || !(1..=500).contains(&entry.count)
                || !matches!(
                    entry.phase.as_str(),
                    "awaiting_approval" | "expired" | "executing" | "completed"
                )
            {
                return Err(bad);
            }
            validate_timestamp(Some(entry.created_at.clone())).map_err(|_| bad)?;
        }
        let chosen = request
            .plan_id
            .as_deref()
            .or_else(|| recent.first().map(|row| row.plan_id.as_str()));
        let plan = chosen
            .map(|id| self.read_atom_standard_listing_plan(id, at))
            .transpose()?;
        Ok(DesktopAtomStandardListingStatus {
            schema_version: 1,
            write_qualified,
            write_entitled,
            execution_available,
            recent,
            plan,
        })
    }

    fn read_atom_standard_listing_plan(
        &self,
        id: &str,
        at: &str,
    ) -> Result<DesktopAtomStandardListingPlanStatus> {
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
                    ACTION,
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
                let (status, error, retry): (String, Option<String>, Option<String>) = db
                    .query_row(
                        "SELECT status,error_code,retry_after FROM operation_attempts
                         WHERE workspace_id=?1 AND plan_id=?2 AND operation_id=?3 AND item_id=?4
                          AND attempt_number=1 AND request_digest=?5",
                        params![
                            workspace,
                            id,
                            operation_id,
                            item.item_id,
                            request_digest(&plan.connection_id, item)?
                        ],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .map_err(storage)?;
                validate_timestamp(retry.clone()).map_err(|_| bad)?;
                match (status.as_str(), error.as_deref()) {
                    ("queued", None) => ("queued", None, retry),
                    ("queued", Some("read_failed")) => ("queued", Some("read_failed"), retry),
                    ("running", None) => ("reconciling", None, None),
                    ("waiting_remote", Some("ownership_verifying")) => {
                        ("verification_pending", Some("ownership_verifying"), retry)
                    }
                    ("waiting_remote", Some("postcondition_pending")) => {
                        ("terms_unconfirmed", Some("postcondition_pending"), retry)
                    }
                    ("waiting_remote", Some("not_on_sale")) => {
                        ("state_blocked", Some("not_on_sale"), retry)
                    }
                    ("waiting_remote", Some("read_failed")) => {
                        ("read_failed", Some("read_failed"), retry)
                    }
                    ("succeeded", None) => ("listed", None, None),
                    ("failed_final", Some("precondition_changed")) => {
                        ("failed_final", Some("precondition_changed"), None)
                    }
                    ("failed_final", Some("connection_changed")) => {
                        ("failed_final", Some("connection_changed"), None)
                    }
                    ("failed_final", Some("provider_state_blocked")) => {
                        ("failed_final", Some("provider_state_blocked"), None)
                    }
                    _ => return Err(bad),
                }
            } else {
                (state, None, None)
            };
            items.push(DesktopAtomStandardListingItemStatus {
                domain: item.terms.domain.clone(),
                price_whole_usd: item.terms.price_whole_usd,
                state: item_state,
                reason,
                retry_at,
            });
        }
        Ok(DesktopAtomStandardListingPlanStatus {
            plan_id: id.to_owned(),
            plan_hash: plan.hash,
            connection_id: plan.connection_id,
            expires_at: plan.expires_at,
            state,
            items,
        })
    }
}
