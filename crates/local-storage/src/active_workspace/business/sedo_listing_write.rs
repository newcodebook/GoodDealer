//! Persistent Sedo listing write scope (`DomainInsert`, `DomainEdit`, `DomainDelete`).
use super::execution_evidence::{
    self, ApprovalTarget, EvidenceSigner, ExecutionEvidenceContext,
    marketplace_approval::{self, ApprovalPurpose},
    require_no_barrier,
};
use super::{
    BusinessDatabase, BusinessDatabaseError, DesktopSedoCurrency, afternic::random_id, hex_digest,
    is_uuid_v4, validate_domain_asset_id, validate_sha256_hex, validate_timestamp,
};
use crate::active_workspace::capability_qualification::SEDO_MARKETPLACE_WRITE;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[path = "sedo_listing_write_execution.rs"]
mod execution;
pub(crate) use execution::SedoListingWriteWorkSeed;
pub use execution::{DesktopSedoListingObservation, SedoListingWriteReadback};
#[path = "sedo_listing_write_read.rs"]
mod read;
pub use read::{DesktopSedoListingWriteStatus, DesktopSedoListingWriteStatusRequest};

const KIND: &str = "sedo_listing_write";
const MAX_TARGETS: usize = 50;
const MAX_MONEY_CENTS: u64 = 9_007_199_254_740_991;
type Result<T> = std::result::Result<T, BusinessDatabaseError>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum DesktopSedoWriteAction {
    #[serde(rename = "domain_insert")]
    DomainInsert,
    #[serde(rename = "domain_edit")]
    DomainEdit,
    #[serde(rename = "domain_delete")]
    DomainDelete,
}

impl DesktopSedoWriteAction {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::DomainInsert => "domain_insert",
            Self::DomainEdit => "domain_edit",
            Self::DomainDelete => "domain_delete",
        }
    }

    pub(in crate::active_workspace::business) const fn approval_purpose(self) -> ApprovalPurpose {
        match self {
            Self::DomainInsert => ApprovalPurpose::SedoListingWriteInsert,
            Self::DomainEdit => ApprovalPurpose::SedoListingWriteEdit,
            Self::DomainDelete => ApprovalPurpose::SedoListingWriteDelete,
        }
    }

    const fn requires_existing_listing(self) -> bool {
        match self {
            Self::DomainInsert => false,
            Self::DomainEdit | Self::DomainDelete => true,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSedoListingWritePreviewRequest {
    pub schema_version: u8,
    pub connection_id: String,
    pub action: DesktopSedoWriteAction,
    pub parking_disclosure_acknowledged: bool,
    pub items: Vec<DesktopSedoWriteItemInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSedoWriteItemInput {
    pub domain: String,
    pub for_sale: Option<bool>,
    pub fixed_price: Option<bool>,
    pub price_cents: Option<u64>,
    pub minimum_price_cents: Option<u64>,
    pub currency: Option<DesktopSedoCurrency>,
    pub domain_language: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "action", deny_unknown_fields)]
pub enum DesktopSedoListingWriteTerms {
    #[serde(rename = "domain_insert", rename_all = "camelCase")]
    DomainInsert {
        domain: String,
        for_sale: bool,
        fixed_price: bool,
        price_cents: Option<u64>,
        minimum_price_cents: Option<u64>,
        currency: DesktopSedoCurrency,
        domain_language: String,
        parking_disclosure_acknowledged: bool,
    },
    #[serde(rename = "domain_edit", rename_all = "camelCase")]
    DomainEdit {
        domain: String,
        for_sale: bool,
        fixed_price: bool,
        price_cents: Option<u64>,
        minimum_price_cents: Option<u64>,
        currency: DesktopSedoCurrency,
        domain_language: Option<String>,
    },
    #[serde(rename = "domain_delete", rename_all = "camelCase")]
    DomainDelete { domain: String },
}

impl DesktopSedoListingWriteTerms {
    #[must_use]
    pub fn action(&self) -> DesktopSedoWriteAction {
        match self {
            Self::DomainInsert { .. } => DesktopSedoWriteAction::DomainInsert,
            Self::DomainEdit { .. } => DesktopSedoWriteAction::DomainEdit,
            Self::DomainDelete { .. } => DesktopSedoWriteAction::DomainDelete,
        }
    }

    #[must_use]
    pub fn domain(&self) -> &str {
        match self {
            Self::DomainInsert { domain, .. }
            | Self::DomainEdit { domain, .. }
            | Self::DomainDelete { domain } => domain,
        }
    }

    fn validate_fields(&self, bad: BusinessDatabaseError) -> Result<()> {
        validate_domain_asset_id(self.domain()).map_err(|_| bad)?;
        match self {
            Self::DomainInsert {
                for_sale,
                fixed_price,
                price_cents,
                minimum_price_cents,
                domain_language,
                parking_disclosure_acknowledged,
                ..
            } => {
                if !*parking_disclosure_acknowledged || !valid_language(domain_language) {
                    return Err(bad);
                }
                validate_pricing(
                    *for_sale,
                    *fixed_price,
                    *price_cents,
                    *minimum_price_cents,
                    bad,
                )
            }
            Self::DomainEdit {
                for_sale,
                fixed_price,
                price_cents,
                minimum_price_cents,
                domain_language,
                ..
            } => {
                if domain_language
                    .as_deref()
                    .is_some_and(|lang| !valid_language(lang))
                {
                    return Err(bad);
                }
                validate_pricing(
                    *for_sale,
                    *fixed_price,
                    *price_cents,
                    *minimum_price_cents,
                    bad,
                )
            }
            Self::DomainDelete { .. } => Ok(()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSedoListingWritePreview {
    pub schema_version: u8,
    pub connection_id: String,
    pub action: DesktopSedoWriteAction,
    pub plan_id: String,
    pub plan_hash: String,
    pub expires_at: String,
    pub items: Vec<DesktopSedoListingWriteTerms>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSedoListingWriteApproveRequest {
    pub schema_version: u8,
    pub plan_id: String,
    pub plan_hash: String,
}

#[derive(PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrozenItem {
    item_id: String,
    connection_id: String,
    connection_incarnation_id: String,
    scan_id: String,
    asset_generation: i64,
    terms: DesktopSedoListingWriteTerms,
}

struct StoredPlan {
    connection_id: String,
    action: DesktopSedoWriteAction,
    hash: String,
    expires_at: String,
    phase: String,
    targets: Vec<FrozenItem>,
}

impl StoredPlan {
    fn into_preview(self, id: &str) -> DesktopSedoListingWritePreview {
        DesktopSedoListingWritePreview {
            schema_version: 1,
            connection_id: self.connection_id,
            action: self.action,
            plan_id: id.to_owned(),
            plan_hash: self.hash,
            expires_at: self.expires_at,
            items: self.targets.into_iter().map(|item| item.terms).collect(),
        }
    }
}

struct ScanScope {
    incarnation: String,
    scan: String,
    observation_run: Option<String>,
}

fn storage(_: rusqlite::Error) -> BusinessDatabaseError {
    BusinessDatabaseError::StorageRejected
}

fn bounded_index(value: usize) -> Result<i64> {
    i64::try_from(value).map_err(|_| BusinessDatabaseError::InvalidInput)
}

fn valid_language(value: &str) -> bool {
    value.len() == 2 && value.bytes().all(|byte| byte.is_ascii_lowercase())
}

fn validate_pricing(
    for_sale: bool,
    fixed_price: bool,
    price_cents: Option<u64>,
    minimum_price_cents: Option<u64>,
    bad: BusinessDatabaseError,
) -> Result<()> {
    if [price_cents, minimum_price_cents]
        .into_iter()
        .flatten()
        .any(|cents| !(1..=MAX_MONEY_CENTS).contains(&cents))
    {
        return Err(bad);
    }
    if !for_sale && (fixed_price || price_cents.is_some() || minimum_price_cents.is_some()) {
        return Err(bad);
    }
    if fixed_price && (!for_sale || price_cents.is_none()) {
        return Err(bad);
    }
    if let (Some(price), Some(minimum)) = (price_cents, minimum_price_cents)
        && minimum > price
    {
        return Err(bad);
    }
    Ok(())
}

fn normalize_item(
    action: DesktopSedoWriteAction,
    disclosure_acknowledged: bool,
    input: &DesktopSedoWriteItemInput,
) -> Result<DesktopSedoListingWriteTerms> {
    let invalid = BusinessDatabaseError::InvalidInput;
    validate_domain_asset_id(&input.domain).map_err(|_| invalid)?;
    let terms = match action {
        DesktopSedoWriteAction::DomainInsert => {
            if !disclosure_acknowledged {
                return Err(invalid);
            }
            DesktopSedoListingWriteTerms::DomainInsert {
                domain: input.domain.clone(),
                for_sale: input.for_sale.ok_or(invalid)?,
                fixed_price: input.fixed_price.ok_or(invalid)?,
                price_cents: input.price_cents,
                minimum_price_cents: input.minimum_price_cents,
                currency: input.currency.ok_or(invalid)?,
                domain_language: input.domain_language.clone().ok_or(invalid)?,
                parking_disclosure_acknowledged: true,
            }
        }
        DesktopSedoWriteAction::DomainEdit => {
            if disclosure_acknowledged {
                return Err(invalid);
            }
            DesktopSedoListingWriteTerms::DomainEdit {
                domain: input.domain.clone(),
                for_sale: input.for_sale.ok_or(invalid)?,
                fixed_price: input.fixed_price.ok_or(invalid)?,
                price_cents: input.price_cents,
                minimum_price_cents: input.minimum_price_cents,
                currency: input.currency.ok_or(invalid)?,
                domain_language: input.domain_language.clone(),
            }
        }
        DesktopSedoWriteAction::DomainDelete => {
            if disclosure_acknowledged
                || input.for_sale.is_some()
                || input.fixed_price.is_some()
                || input.price_cents.is_some()
                || input.minimum_price_cents.is_some()
                || input.currency.is_some()
                || input.domain_language.is_some()
            {
                return Err(invalid);
            }
            DesktopSedoListingWriteTerms::DomainDelete {
                domain: input.domain.clone(),
            }
        }
    };
    terms.validate_fields(invalid)?;
    Ok(terms)
}

fn validate_items(
    input: &DesktopSedoListingWritePreviewRequest,
) -> Result<Vec<DesktopSedoListingWriteTerms>> {
    let invalid = BusinessDatabaseError::InvalidInput;
    if input.schema_version != 1
        || !is_uuid_v4(&input.connection_id)
        || !(1..=MAX_TARGETS).contains(&input.items.len())
    {
        return Err(invalid);
    }
    let expected_disclosure = input.action == DesktopSedoWriteAction::DomainInsert;
    if input.parking_disclosure_acknowledged != expected_disclosure {
        return Err(invalid);
    }
    let mut items = BTreeMap::new();
    for item in &input.items {
        let terms = normalize_item(input.action, input.parking_disclosure_acknowledged, item)?;
        if items.insert(item.domain.as_str(), terms).is_some() {
            return Err(invalid);
        }
    }
    Ok(items.into_values().collect())
}

impl FrozenItem {
    fn validate(&self) -> Result<()> {
        let bad = BusinessDatabaseError::StorageRejected;
        self.terms.validate_fields(bad)?;
        for id in [
            &self.item_id,
            &self.connection_id,
            &self.connection_incarnation_id,
            &self.scan_id,
        ] {
            if !is_uuid_v4(id) {
                return Err(bad);
            }
        }
        if !(1..=9_007_199_254_740_991).contains(&self.asset_generation) {
            return Err(bad);
        }
        Ok(())
    }
}

fn hash_plan(
    workspace: &str,
    id: &str,
    at: &str,
    expires: &str,
    targets: &[FrozenItem],
) -> Result<String> {
    let bytes = serde_json::to_vec(&(KIND, 1, workspace, id, at, expires, targets))
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&bytes))
}

fn request_digest(connection: &str, target: &FrozenItem) -> Result<String> {
    let bytes = serde_json::to_vec(&(
        "GOODDEALER-SEDO-LISTING-WRITE-REQUEST-V1",
        connection,
        target,
    ))
    .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    Ok(hex_digest(&bytes))
}

fn current_scan(db: &Connection, workspace: &str, connection: &str) -> Result<ScanScope> {
    db.query_row(
        "SELECT s.incarnation_id,r.scan_id,r.observation_run_id
         FROM sedo_marketplace_scans r
         JOIN sedo_marketplace_connections s USING(workspace_id,connection_id)
         JOIN local_provider_connections c USING(workspace_id,connection_id)
         WHERE r.workspace_id=?1 AND r.connection_id=?2
           AND s.state='active' AND s.purged_at IS NULL AND c.deleted_at IS NULL
           AND c.revoked_at IS NULL AND c.lifecycle_status='active' AND c.validation_status='valid'
           AND c.credential_use_state='active'
           AND c.connection_incarnation_id=s.incarnation_id AND c.provider_kind='sedo'
           AND json(c.capabilities_json)='[\"marketplace\"]'
         ORDER BY r.rowid DESC LIMIT 1",
        params![workspace, connection],
        |row| {
            Ok(ScanScope {
                incarnation: row.get(0)?,
                scan: row.get(1)?,
                observation_run: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(storage)?
    .ok_or(BusinessDatabaseError::MutationStale)
}

fn current_asset_generation(db: &Connection, workspace: &str, domain: &str) -> Result<i64> {
    db.query_row(
        "SELECT a.entity_generation FROM domain_assets a
         WHERE a.workspace_id=?1 AND a.entity_id=?2 AND a.lifecycle_status='active'
           AND a.deleted_at IS NULL AND NOT EXISTS (
             SELECT 1 FROM sync_domain_asset_provisional_re_adds r
             WHERE r.workspace_id=a.workspace_id AND r.entity_id=a.entity_id
           )",
        params![workspace, domain],
        |row| row.get(0),
    )
    .optional()
    .map_err(storage)?
    .ok_or(BusinessDatabaseError::MutationStale)
}

fn scan_has_confirmed_listing(
    db: &Connection,
    workspace: &str,
    connection: &str,
    observation_run: Option<&str>,
    domain: &str,
) -> Result<bool> {
    let Some(run_id) = observation_run else {
        return Ok(false);
    };
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM marketplace_listing_observations m
         WHERE m.workspace_id=?1 AND m.entity_id=?2 AND m.observation_run_id=?3
           AND m.binding_connection_id=?4 AND m.marketplace_kind='sedo' AND m.confirmed=1)",
        params![workspace, domain, run_id, connection],
        |row| row.get(0),
    )
    .map_err(storage)
}

fn available_asset_generation(
    db: &Connection,
    workspace: &str,
    connection: &str,
    scan: &ScanScope,
    action: DesktopSedoWriteAction,
    domain: &str,
) -> Result<i64> {
    let generation = current_asset_generation(db, workspace, domain)?;
    let confirmed_present = scan_has_confirmed_listing(
        db,
        workspace,
        connection,
        scan.observation_run.as_deref(),
        domain,
    )?;
    if confirmed_present != action.requires_existing_listing() {
        return Err(BusinessDatabaseError::MutationStale);
    }
    let has_open_attempt: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM operation_attempts op
             JOIN operation_plan_items i USING(workspace_id,plan_id,item_id)
             JOIN operation_plans p USING(workspace_id,plan_id)
             WHERE i.workspace_id=?1 AND i.entity_id=?2 AND i.connection_id=?3
               AND p.operation_kind=?4
               AND op.status IN ('queued','running','outcome_unknown','waiting_remote',
                                 'manual_action_required','failed_retryable'))",
            params![workspace, domain, connection, KIND],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if has_open_attempt {
        return Err(BusinessDatabaseError::MutationStale);
    }
    Ok(generation)
}

fn read_plan(db: &Connection, workspace: &str, id: &str) -> Result<StoredPlan> {
    let bad = BusinessDatabaseError::StorageRejected;
    if !is_uuid_v4(id) {
        return Err(bad);
    }
    let (hash, at, expires, count, phase): (String, String, String, i64, String) = db
        .query_row(
            "SELECT plan_hash,created_at,expires_at,item_count,phase FROM operation_plans
             WHERE workspace_id=?1 AND plan_id=?2 AND operation_kind=?3 AND risk_level='standard'",
            params![workspace, id, KIND],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()
        .map_err(storage)?
        .ok_or(BusinessDatabaseError::MutationStale)?;
    let count = usize::try_from(count).map_err(|_| bad)?;
    if !(1..=MAX_TARGETS).contains(&count) {
        return Err(bad);
    }
    validate_timestamp(Some(at.clone())).map_err(|_| bad)?;
    validate_timestamp(Some(expires.clone())).map_err(|_| bad)?;
    let mut stmt = db
        .prepare(
            "SELECT item_id,entity_id,connection_id,ordinal,precondition_json,new_value_json,
               capability=?3 AND field_path='listing' AND risk_level='standard'
               AND execution_mode='automatic' AND inclusion_status='included'
               AND (old_value_json IS CASE WHEN json_extract(new_value_json,'$.action')='domain_insert'
                    THEN NULL ELSE json_object('provider','sedo') END)
             FROM operation_plan_items WHERE workspace_id=?1 AND plan_id=?2 ORDER BY ordinal LIMIT ?4",
        )
        .map_err(storage)?;
    let limit = bounded_index(MAX_TARGETS + 1)?;
    let mut rows = stmt
        .query(params![workspace, id, SEDO_MARKETPLACE_WRITE, limit])
        .map_err(storage)?;
    let mut targets: Vec<FrozenItem> = Vec::with_capacity(count);
    while let Some(row) = rows.next().map_err(storage)? {
        let precondition: String = row.get(4).map_err(storage)?;
        let new_value: String = row.get(5).map_err(storage)?;
        if precondition.len() > 4096
            || new_value.len() > 1024
            || !row.get::<_, bool>(6).map_err(storage)?
        {
            return Err(bad);
        }
        let target: FrozenItem = serde_json::from_str(&precondition).map_err(|_| bad)?;
        let terms: DesktopSedoListingWriteTerms =
            serde_json::from_str(&new_value).map_err(|_| bad)?;
        target.validate()?;
        if target.terms != terms
            || row.get::<_, String>(0).map_err(storage)? != target.item_id
            || row.get::<_, String>(1).map_err(storage)? != target.terms.domain()
            || row.get::<_, String>(2).map_err(storage)? != target.connection_id
            || row.get::<_, i64>(3).map_err(storage)? != bounded_index(targets.len())?
            || targets.last().is_some_and(|prior| {
                prior.terms.action() != target.terms.action()
                    || prior.terms.domain() >= target.terms.domain()
                    || prior.connection_id != target.connection_id
                    || prior.scan_id != target.scan_id
                    || prior.connection_incarnation_id != target.connection_incarnation_id
            })
        {
            return Err(bad);
        }
        targets.push(target);
    }
    if targets.len() != count || hash_plan(workspace, id, &at, &expires, &targets)? != hash {
        return Err(bad);
    }
    Ok(StoredPlan {
        connection_id: targets[0].connection_id.clone(),
        action: targets[0].terms.action(),
        hash,
        expires_at: expires,
        phase,
        targets,
    })
}

fn next_sequence(tx: &Connection, at: &str) -> Result<i64> {
    tx.query_row(
        "UPDATE active_workspace_metadata SET local_commit_sequence=local_commit_sequence+1,updated_at=?1
         WHERE singleton=1 RETURNING local_commit_sequence",
        [at],
        |row| row.get(0),
    )
    .map_err(|_| BusinessDatabaseError::SequenceExhausted)
}

impl BusinessDatabase {
    pub(crate) fn preview_sedo_listing_write<G>(
        &mut self,
        request: &DesktopSedoListingWritePreviewRequest,
        at: &str,
        trusted_at: &str,
        guard: impl FnOnce() -> Result<G>,
    ) -> Result<DesktopSedoListingWritePreview> {
        let bad = BusinessDatabaseError::InvalidInput;
        let items = validate_items(request)?;
        validate_timestamp(Some(at.to_owned())).map_err(|_| bad)?;
        validate_timestamp(Some(trusted_at.to_owned())).map_err(|_| bad)?;
        let workspace = &self.workspace_id;
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        require_no_barrier(&tx, workspace)?;
        let scan = current_scan(&tx, workspace, &request.connection_id)?;
        let mut frozen = Vec::with_capacity(items.len());
        for terms in items {
            let asset_generation = available_asset_generation(
                &tx,
                workspace,
                &request.connection_id,
                &scan,
                request.action,
                terms.domain(),
            )?;
            frozen.push(FrozenItem {
                item_id: random_id()?,
                connection_id: request.connection_id.clone(),
                connection_incarnation_id: scan.incarnation.clone(),
                scan_id: scan.scan.clone(),
                asset_generation,
                terms,
            });
        }
        let expires_at: String = tx
            .query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'+900 seconds')",
                [trusted_at],
                |row| row.get(0),
            )
            .map_err(storage)?;
        validate_timestamp(Some(expires_at.clone()))
            .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let plan_id = random_id()?;
        let plan_hash = hash_plan(workspace, &plan_id, at, &expires_at, &frozen)?;
        let sequence = next_sequence(&tx, at)?;
        tx.execute(
            "INSERT INTO operation_plans(workspace_id,plan_id,operation_kind,plan_hash,title,phase,
              risk_level,item_count,created_at,expires_at,local_commit_sequence)
             VALUES(?1,?2,?3,?4,'Sedo listing write','awaiting_approval','standard',?5,?6,?7,?8)",
            params![
                workspace,
                plan_id,
                KIND,
                plan_hash,
                bounded_index(frozen.len())?,
                at,
                expires_at,
                sequence
            ],
        )
        .map_err(storage)?;
        for (ordinal, item) in frozen.iter().enumerate() {
            let precondition_json =
                serde_json::to_string(item).map_err(|_| BusinessDatabaseError::StorageRejected)?;
            let terms_json = serde_json::to_string(&item.terms)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            let old_value_json = match item.terms.action() {
                DesktopSedoWriteAction::DomainInsert => None,
                DesktopSedoWriteAction::DomainEdit | DesktopSedoWriteAction::DomainDelete => {
                    Some(r#"{"provider":"sedo"}"#)
                }
            };
            tx.execute(
                "INSERT INTO operation_plan_items(workspace_id,plan_id,item_id,ordinal,entity_id,
                  connection_id,capability,field_path,old_value_json,new_value_json,precondition_json,
                  risk_level,execution_mode,inclusion_status)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,'listing',?8,?9,?10,'standard','automatic','included')",
                params![
                    workspace,
                    plan_id,
                    item.item_id,
                    bounded_index(ordinal)?,
                    item.terms.domain(),
                    request.connection_id,
                    SEDO_MARKETPLACE_WRITE,
                    old_value_json,
                    terms_json,
                    precondition_json
                ],
            )
            .map_err(storage)?;
        }
        let preview = read_plan(&tx, workspace, &plan_id)?;
        if preview.phase != "awaiting_approval" {
            return Err(BusinessDatabaseError::StorageRejected);
        }
        let response = preview.into_preview(&plan_id);
        let _guard = guard()?;
        tx.commit().map_err(storage)?;
        Ok(response)
    }

    pub(crate) fn approve_sedo_listing_write<G>(
        &mut self,
        request: &DesktopSedoListingWriteApproveRequest,
        at: &str,
        context: &ExecutionEvidenceContext,
        signer: &mut EvidenceSigner<'_>,
        guard: impl FnOnce(Option<&str>) -> Result<G>,
    ) -> Result<(String, bool)> {
        let bad = BusinessDatabaseError::InvalidInput;
        let stale = BusinessDatabaseError::MutationStale;
        if request.schema_version != 1 || !is_uuid_v4(&request.plan_id) {
            return Err(bad);
        }
        validate_sha256_hex(&request.plan_hash).map_err(|_| bad)?;
        validate_timestamp(Some(at.to_owned())).map_err(|_| bad)?;
        let workspace = &self.workspace_id;
        if context.workspace_id != *workspace {
            return Err(stale);
        }
        let tx = self
            .store
            .fixture_connection()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        require_no_barrier(&tx, workspace)?;
        let id = &request.plan_id;
        let plan = read_plan(&tx, workspace, id)?;
        if plan.hash != request.plan_hash {
            return Err(stale);
        }
        let (operation_id, deadline) = match plan.phase.as_str() {
            "awaiting_approval" => {
                if plan.expires_at.as_str() <= at || plan.expires_at <= context.occurred_at {
                    return Err(stale);
                }
                let scan = current_scan(&tx, workspace, &plan.connection_id)?;
                for target in &plan.targets {
                    let generation = available_asset_generation(
                        &tx,
                        workspace,
                        &plan.connection_id,
                        &scan,
                        plan.action,
                        target.terms.domain(),
                    )?;
                    if generation != target.asset_generation
                        || scan.scan != target.scan_id
                        || scan.incarnation != target.connection_incarnation_id
                    {
                        return Err(stale);
                    }
                }
                let operation_id = persist_approval(&tx, context, at, id, &plan, signer)?;
                (operation_id, Some(plan.expires_at.as_str()))
            }
            "executing" | "completed" => {
                let operation_id = tx
                    .query_row(
                        "SELECT o.operation_id FROM operations o JOIN afternic_listing_approvals a
                         USING(workspace_id,operation_id,plan_id)
                         WHERE o.workspace_id=?1 AND o.plan_id=?2 AND o.idempotency_key=o.plan_id
                           AND a.action=?3 AND a.plan_hash=?4",
                        params![
                            workspace,
                            id,
                            plan.action.as_str(),
                            execution_evidence::hex_to_digest(&plan.hash)?
                        ],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(storage)?
                    .ok_or(stale)?;
                if !is_uuid_v4(&operation_id) {
                    return Err(BusinessDatabaseError::StorageRejected);
                }
                (operation_id, None)
            }
            _ => return Err(stale),
        };
        let inserted = deadline.is_some();
        let _guard = guard(deadline)?;
        tx.commit().map_err(storage)?;
        Ok((operation_id, inserted))
    }
}

fn persist_approval(
    tx: &Connection,
    context: &ExecutionEvidenceContext,
    at: &str,
    id: &str,
    plan: &StoredPlan,
    signer: &mut EvidenceSigner<'_>,
) -> Result<String> {
    let workspace = &context.workspace_id;
    let operation = random_id()?;
    let sequence = next_sequence(tx, at)?;
    tx.execute(
        "UPDATE operation_plans SET phase='approved',approved_at=?3,local_commit_sequence=?4
         WHERE workspace_id=?1 AND plan_id=?2",
        params![workspace, id, at, sequence],
    )
    .map_err(storage)?;
    tx.execute(
        "INSERT INTO operations(workspace_id,operation_id,plan_id,idempotency_key,phase,requested_at,local_commit_sequence)
         VALUES(?1,?2,?3,?3,'queued',?4,?5)",
        params![workspace, operation, id, at, sequence],
    )
    .map_err(storage)?;
    let targets = plan
        .targets
        .iter()
        .map(|target| {
            Ok(ApprovalTarget {
                item_id: target.item_id.clone(),
                request_digest: request_digest(&plan.connection_id, target)?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    for target in &targets {
        tx.execute(
            "INSERT INTO operation_attempts(workspace_id,operation_id,plan_id,item_id,attempt_number,status,request_digest)
             VALUES(?1,?2,?3,?4,1,'queued',?5)",
            params![workspace, operation, id, target.item_id, target.request_digest],
        )
        .map_err(storage)?;
    }
    marketplace_approval::record_approval(
        plan.action.approval_purpose(),
        tx,
        context,
        id,
        &operation,
        &plan.hash,
        &targets,
        signer,
    )?;
    tx.execute(
        "UPDATE operation_plans SET phase='executing' WHERE workspace_id=?1 AND plan_id=?2",
        params![workspace, id],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE operations SET phase='running',started_at=?3 WHERE workspace_id=?1 AND operation_id=?2",
        params![workspace, operation, at],
    )
    .map_err(storage)?;
    Ok(operation)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::{LocalDatabaseKey, SedoMarketplaceInventoryCommit};
    use crate::{DesktopSedoConnectionState, DesktopSedoMarketplaceListingFact};

    const AT: &str = "2026-12-06T00:00:00Z";

    fn open_connected_sedo_db(
        context: &ExecutionEvidenceContext,
    ) -> (tempfile::TempDir, BusinessDatabase, String) {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x67; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("workspace.db"), &key, "workspace-local")
                .unwrap();
        let source = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let connection = db
            .prepare_sedo_connection("Sedo", AT, source, || Ok(()))
            .unwrap();
        db.import_sedo_inventory(
            &SedoMarketplaceInventoryCommit {
                seed: &connection,
                listings: &[],
                device_id: source.0,
                lease_epoch: source.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        (dir, db, connection.connection_id)
    }

    fn insert_asset(db: &mut BusinessDatabase, domain: &str, at: &str) {
        let tx = db.store.fixture_connection().transaction().unwrap();
        crate::active_workspace::business::assets::import_discovered_asset(
            &tx,
            "workspace-local",
            &random_id().unwrap(),
            "device-1",
            1,
            at,
            domain,
        )
        .unwrap()
        .unwrap();
        tx.commit().unwrap();
    }

    fn observation(domain: &str, price_cents: Option<u64>) -> DesktopSedoListingObservation {
        DesktopSedoListingObservation {
            domain: domain.to_owned(),
            for_sale: true,
            fixed_price: price_cents.is_some(),
            price_cents,
            minimum_price_cents: Some(5_000),
            currency: DesktopSedoCurrency::Eur,
        }
    }

    fn insert_input(domain: &str, price_cents: u64) -> DesktopSedoWriteItemInput {
        DesktopSedoWriteItemInput {
            domain: domain.to_owned(),
            for_sale: Some(true),
            fixed_price: Some(true),
            price_cents: Some(price_cents),
            minimum_price_cents: Some(5_000),
            currency: Some(DesktopSedoCurrency::Eur),
            domain_language: Some("en".to_owned()),
        }
    }

    fn delete_input(domain: &str) -> DesktopSedoWriteItemInput {
        DesktopSedoWriteItemInput {
            domain: domain.to_owned(),
            for_sale: None,
            fixed_price: None,
            price_cents: None,
            minimum_price_cents: None,
            currency: None,
            domain_language: None,
        }
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies insert/edit/delete lifecycles, single claim, readback states, refusal, and SQL trigger guards"
    )]
    fn sedo_listing_write_vertical_lifecycle_and_negative_guards() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x67; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("workspace.db"), &key, "workspace-local")
                .unwrap();
        let (context, mut signer) = execution_evidence::test_context("workspace-local", AT);
        let source = (
            context.source_device_id.as_str(),
            context.active_lease_epoch,
        );
        let connection = db
            .prepare_sedo_connection("Sedo", AT, source, || Ok(()))
            .unwrap();
        let initial_facts = [DesktopSedoMarketplaceListingFact {
            domain: "existing.test".to_owned(),
            for_sale: true,
            fixed_price: true,
            price_cents: Some(20_000),
            currency: DesktopSedoCurrency::Usd,
        }];
        db.import_sedo_inventory(
            &SedoMarketplaceInventoryCommit {
                seed: &connection,
                listings: &initial_facts,
                device_id: source.0,
                lease_epoch: source.1,
                at: AT,
            },
            || Ok(()),
        )
        .unwrap();
        let connection_id = connection.connection_id.clone();

        for domain in ["insert-ok.test", "insert-refused.test"] {
            insert_asset(&mut db, domain, AT);
        }

        // Negative input checks: missing disclosure, >50 items, bad pricing, edit without listing, insert existing
        assert_eq!(
            db.preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainInsert,
                    parking_disclosure_acknowledged: false,
                    items: vec![insert_input("insert-ok.test", 15_000)],
                },
                AT,
                AT,
                || Ok(()),
            )
            .map(|_| ()),
            Err(BusinessDatabaseError::InvalidInput)
        );
        assert_eq!(
            db.preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainInsert,
                    parking_disclosure_acknowledged: true,
                    items: (0..51)
                        .map(|i| insert_input(&format!("d{i}.test"), 15_000))
                        .collect(),
                },
                AT,
                AT,
                || Ok(()),
            )
            .map(|_| ()),
            Err(BusinessDatabaseError::InvalidInput)
        );
        assert_eq!(
            db.preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainInsert,
                    parking_disclosure_acknowledged: true,
                    items: vec![DesktopSedoWriteItemInput {
                        domain: "insert-ok.test".to_owned(),
                        for_sale: Some(false),
                        fixed_price: Some(false),
                        price_cents: Some(15_000),
                        minimum_price_cents: None,
                        currency: Some(DesktopSedoCurrency::Eur),
                        domain_language: Some("en".to_owned()),
                    }],
                },
                AT,
                AT,
                || Ok(()),
            )
            .map(|_| ()),
            Err(BusinessDatabaseError::InvalidInput)
        );
        assert_eq!(
            db.preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainEdit,
                    parking_disclosure_acknowledged: false,
                    items: vec![DesktopSedoWriteItemInput {
                        domain: "insert-ok.test".to_owned(),
                        ..insert_input("insert-ok.test", 15_000)
                    }],
                },
                AT,
                AT,
                || Ok(()),
            )
            .map(|_| ()),
            Err(BusinessDatabaseError::MutationStale)
        );
        assert_eq!(
            db.preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainDelete,
                    parking_disclosure_acknowledged: false,
                    items: vec![DesktopSedoWriteItemInput {
                        price_cents: Some(100),
                        ..delete_input("existing.test")
                    }],
                },
                AT,
                AT,
                || Ok(()),
            )
            .map(|_| ()),
            Err(BusinessDatabaseError::InvalidInput)
        );

        // DomainInsert lifecycle: defer -> claim -> PendingReview -> Matched
        let preview = db
            .preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainInsert,
                    parking_disclosure_acknowledged: true,
                    items: vec![
                        insert_input("insert-refused.test", 25_000),
                        insert_input("insert-ok.test", 15_000),
                    ],
                },
                AT,
                AT,
                || Ok(()),
            )
            .unwrap();
        assert_eq!(preview.items[0].domain(), "insert-ok.test");
        let approve = DesktopSedoListingWriteApproveRequest {
            schema_version: 1,
            plan_id: preview.plan_id.clone(),
            plan_hash: preview.plan_hash.clone(),
        };
        let (op_id, inserted) = db
            .approve_sedo_listing_write(&approve, AT, &context, &mut signer, |_| Ok(()))
            .unwrap();
        assert!(inserted);
        assert_eq!(
            db.approve_sedo_listing_write(&approve, AT, &context, &mut signer, |_| Ok(()))
                .unwrap(),
            (op_id, false)
        );

        let first = db
            .next_sedo_listing_write_work(&context, true)
            .unwrap()
            .unwrap();
        assert_eq!(first.domain(), "insert-ok.test");
        db.defer_or_refuse_sedo_listing_write(&first, None, AT, &context, &mut signer, || Ok(()))
            .unwrap();
        let after_defer =
            execution_evidence::test_context("workspace-local", "2026-12-06T00:01:05Z").0;
        let first_due = db
            .next_sedo_listing_write_work(&after_defer, true)
            .unwrap()
            .unwrap();
        let remote = [observation("existing.test", Some(20_000))];
        db.claim_sedo_listing_write(&first_due, &remote, AT, &context, &mut signer, || Ok(()))
            .unwrap();

        let claim_work = db
            .next_sedo_listing_write_work(&context, false)
            .unwrap()
            .unwrap();
        assert!(claim_work.reconciliation_only());
        // Absent after insert => PendingReview (`pending_review`, `waiting_remote`)
        db.settle_sedo_listing_write_observation(
            &claim_work,
            SedoListingWriteReadback::PendingReview,
            Some(30),
            AT,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let status_pending = db
            .read_sedo_listing_write_status(
                &DesktopSedoListingWriteStatusRequest {
                    schema_version: 1,
                    plan_id: Some(preview.plan_id.clone()),
                },
                "2026-12-06T00:00:05Z",
                true,
                true,
                true,
            )
            .unwrap();
        assert_eq!(
            status_pending.plan.as_ref().unwrap().items[0].state,
            "pending_review"
        );

        let due_ctx = execution_evidence::test_context("workspace-local", "2026-12-06T00:00:35Z").0;
        let recheck = db
            .next_sedo_listing_write_work(&due_ctx, false)
            .unwrap()
            .unwrap();
        db.settle_sedo_listing_write_observation(
            &recheck,
            SedoListingWriteReadback::Matched,
            None,
            "2026-12-06T00:00:35Z",
            &due_ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        assert!(
            db.sedo_connection(&connection_id)
                .unwrap()
                .has_scan_for(source.0, source.1)
        );

        // Second item appears remotely at preflight => refused as `precondition_changed` with no fact
        let second = db
            .next_sedo_listing_write_work(&context, true)
            .unwrap()
            .unwrap();
        assert_eq!(second.domain(), "insert-refused.test");
        db.defer_or_refuse_sedo_listing_write(
            &second,
            Some(true),
            AT,
            &context,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let finished_insert = db
            .read_sedo_listing_write_status(
                &DesktopSedoListingWriteStatusRequest {
                    schema_version: 1,
                    plan_id: Some(preview.plan_id.clone()),
                },
                "2026-12-06T00:00:36Z",
                true,
                true,
                true,
            )
            .unwrap();
        let plan = finished_insert.plan.unwrap();
        assert_eq!(plan.state, "partially_failed");
        assert_eq!(plan.items[0].state, "matched");
        assert_eq!(plan.items[1].state, "failed_final");
        assert_eq!(plan.items[1].reason, Some("precondition_changed"));

        // DomainEdit lifecycle + negative SQL guard against PendingReview on edit
        let scan_edit = db
            .queue_sedo_scan(&connection_id, source, || Ok(()))
            .unwrap();
        db.import_sedo_inventory(
            &SedoMarketplaceInventoryCommit {
                seed: &scan_edit,
                listings: &[DesktopSedoMarketplaceListingFact {
                    domain: "existing.test".to_owned(),
                    for_sale: true,
                    fixed_price: true,
                    price_cents: Some(20_000),
                    currency: DesktopSedoCurrency::Usd,
                }],
                device_id: source.0,
                lease_epoch: source.1,
                at: "2026-12-06T00:01:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        let edit_preview = db
            .preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainEdit,
                    parking_disclosure_acknowledged: false,
                    items: vec![DesktopSedoWriteItemInput {
                        domain: "existing.test".to_owned(),
                        for_sale: Some(true),
                        fixed_price: Some(true),
                        price_cents: Some(25_000),
                        minimum_price_cents: Some(10_000),
                        currency: Some(DesktopSedoCurrency::Usd),
                        domain_language: None,
                    }],
                },
                "2026-12-06T00:01:01Z",
                "2026-12-06T00:01:01Z",
                || Ok(()),
            )
            .unwrap();
        let edit_ctx =
            execution_evidence::test_context("workspace-local", "2026-12-06T00:01:01Z").0;
        db.approve_sedo_listing_write(
            &DesktopSedoListingWriteApproveRequest {
                schema_version: 1,
                plan_id: edit_preview.plan_id.clone(),
                plan_hash: edit_preview.plan_hash.clone(),
            },
            "2026-12-06T00:01:01Z",
            &edit_ctx,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let edit_work = db
            .next_sedo_listing_write_work(&edit_ctx, true)
            .unwrap()
            .unwrap();
        db.claim_sedo_listing_write(
            &edit_work,
            &[observation("existing.test", Some(20_000))],
            "2026-12-06T00:01:01Z",
            &edit_ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let edit_reconcile = db
            .next_sedo_listing_write_work(&edit_ctx, false)
            .unwrap()
            .unwrap();
        // PendingReview must fail closed on domain_edit!
        assert_eq!(
            db.settle_sedo_listing_write_observation(
                &edit_reconcile,
                SedoListingWriteReadback::PendingReview,
                Some(30),
                "2026-12-06T00:01:02Z",
                &edit_ctx,
                &mut signer,
                || Ok(()),
            ),
            Err(BusinessDatabaseError::MutationStale)
        );
        db.settle_sedo_listing_write_observation(
            &edit_reconcile,
            SedoListingWriteReadback::Different,
            Some(30),
            "2026-12-06T00:01:02Z",
            &edit_ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let edit_diff = db
            .read_sedo_listing_write_status(
                &DesktopSedoListingWriteStatusRequest {
                    schema_version: 1,
                    plan_id: Some(edit_preview.plan_id.clone()),
                },
                "2026-12-06T00:01:05Z",
                true,
                true,
                true,
            )
            .unwrap();
        assert_eq!(edit_diff.plan.unwrap().items[0].state, "different");
        let edit_due =
            execution_evidence::test_context("workspace-local", "2026-12-06T00:01:35Z").0;
        let edit_recheck = db
            .next_sedo_listing_write_work(&edit_due, false)
            .unwrap()
            .unwrap();
        db.settle_sedo_listing_write_observation(
            &edit_recheck,
            SedoListingWriteReadback::Matched,
            None,
            "2026-12-06T00:01:35Z",
            &edit_due,
            &mut signer,
            || Ok(()),
        )
        .unwrap();

        // DomainDelete lifecycle
        let scan_delete = db
            .queue_sedo_scan(&connection_id, source, || Ok(()))
            .unwrap();
        db.import_sedo_inventory(
            &SedoMarketplaceInventoryCommit {
                seed: &scan_delete,
                listings: &[DesktopSedoMarketplaceListingFact {
                    domain: "existing.test".to_owned(),
                    for_sale: true,
                    fixed_price: true,
                    price_cents: Some(25_000),
                    currency: DesktopSedoCurrency::Usd,
                }],
                device_id: source.0,
                lease_epoch: source.1,
                at: "2026-12-06T00:02:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        let del_preview = db
            .preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainDelete,
                    parking_disclosure_acknowledged: false,
                    items: vec![delete_input("existing.test")],
                },
                "2026-12-06T00:02:01Z",
                "2026-12-06T00:02:01Z",
                || Ok(()),
            )
            .unwrap();
        let del_ctx = execution_evidence::test_context("workspace-local", "2026-12-06T00:02:01Z").0;
        db.approve_sedo_listing_write(
            &DesktopSedoListingWriteApproveRequest {
                schema_version: 1,
                plan_id: del_preview.plan_id.clone(),
                plan_hash: del_preview.plan_hash.clone(),
            },
            "2026-12-06T00:02:01Z",
            &del_ctx,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let del_work = db
            .next_sedo_listing_write_work(&del_ctx, true)
            .unwrap()
            .unwrap();
        db.claim_sedo_listing_write(
            &del_work,
            &[observation("existing.test", Some(25_000))],
            "2026-12-06T00:02:01Z",
            &del_ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let del_reconcile = db
            .next_sedo_listing_write_work(&del_ctx, false)
            .unwrap()
            .unwrap();
        db.settle_sedo_listing_write_observation(
            &del_reconcile,
            SedoListingWriteReadback::Matched,
            None,
            "2026-12-06T00:02:02Z",
            &del_ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let del_status = db
            .read_sedo_listing_write_status(
                &DesktopSedoListingWriteStatusRequest {
                    schema_version: 1,
                    plan_id: Some(del_preview.plan_id),
                },
                "2026-12-06T00:02:03Z",
                true,
                true,
                true,
            )
            .unwrap();
        assert_eq!(del_status.plan.unwrap().state, "completed");

        // Connection revocation leaves no stale work and keeps Sedo connection state clean
        let revoked = db
            .revoke_sedo_connection(
                &db.sedo_connection(&connection_id).unwrap(),
                "2026-12-06T00:03:00Z",
                || Ok(()),
            )
            .unwrap();
        assert_eq!(revoked.state, DesktopSedoConnectionState::Revoked);
    }

    #[test]
    fn sedo_listing_write_provider_rejection_unblocks_domain() {
        let (ctx, mut signer) = execution_evidence::test_context("workspace-local", AT);
        let (_dir, mut db, connection_id) = open_connected_sedo_db(&ctx);
        insert_asset(&mut db, "reject.test", AT);
        let preview = db
            .preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id: connection_id.clone(),
                    action: DesktopSedoWriteAction::DomainInsert,
                    parking_disclosure_acknowledged: true,
                    items: vec![insert_input("reject.test", 15_000)],
                },
                AT,
                AT,
                || Ok(()),
            )
            .unwrap();
        db.approve_sedo_listing_write(
            &DesktopSedoListingWriteApproveRequest {
                schema_version: 1,
                plan_id: preview.plan_id.clone(),
                plan_hash: preview.plan_hash,
            },
            AT,
            &ctx,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let work = db
            .next_sedo_queued_listing_write_work(&ctx, true)
            .unwrap()
            .unwrap();
        db.claim_sedo_listing_write(&work, &[], AT, &ctx, &mut signer, || Ok(()))
            .unwrap();
        assert!(
            db.next_sedo_queued_listing_write_work(&ctx, true)
                .unwrap()
                .is_none()
        );

        let mut reconcile = work;
        reconcile.mark_reconciliation_only();
        db.settle_sedo_listing_write_observation(
            &reconcile,
            SedoListingWriteReadback::Rejected,
            None,
            "2026-12-06T00:00:02Z",
            &ctx,
            &mut signer,
            || Ok(()),
        )
        .unwrap();
        let finished = db
            .read_sedo_listing_write_status(
                &DesktopSedoListingWriteStatusRequest {
                    schema_version: 1,
                    plan_id: Some(preview.plan_id),
                },
                "2026-12-06T00:00:03Z",
                true,
                true,
                true,
            )
            .unwrap()
            .plan
            .unwrap();
        assert_eq!(finished.state, "partially_failed");
        assert_eq!(finished.items[0].state, "failed_final");
        assert_eq!(finished.items[0].reason, Some("provider_rejected"));

        let retry_preview = db.preview_sedo_listing_write(
            &DesktopSedoListingWritePreviewRequest {
                schema_version: 1,
                connection_id,
                action: DesktopSedoWriteAction::DomainInsert,
                parking_disclosure_acknowledged: true,
                items: vec![insert_input("reject.test", 15_000)],
            },
            "2026-12-06T00:00:05Z",
            "2026-12-06T00:00:05Z",
            || Ok(()),
        );
        assert!(retry_preview.is_ok());
    }

    #[test]
    fn sedo_listing_write_progressive_backoff_and_waiting_guard() {
        let (ctx, mut signer) = execution_evidence::test_context("workspace-local", AT);
        let (_dir, mut db, connection_id) = open_connected_sedo_db(&ctx);
        insert_asset(&mut db, "slow-review.test", AT);
        let preview = db
            .preview_sedo_listing_write(
                &DesktopSedoListingWritePreviewRequest {
                    schema_version: 1,
                    connection_id,
                    action: DesktopSedoWriteAction::DomainInsert,
                    parking_disclosure_acknowledged: true,
                    items: vec![insert_input("slow-review.test", 15_000)],
                },
                AT,
                AT,
                || Ok(()),
            )
            .unwrap();
        db.approve_sedo_listing_write(
            &DesktopSedoListingWriteApproveRequest {
                schema_version: 1,
                plan_id: preview.plan_id.clone(),
                plan_hash: preview.plan_hash,
            },
            AT,
            &ctx,
            &mut signer,
            |_| Ok(()),
        )
        .unwrap();
        let work = db
            .next_sedo_listing_write_work(&ctx, true)
            .unwrap()
            .unwrap();
        db.claim_sedo_listing_write(&work, &[], AT, &ctx, &mut signer, || Ok(()))
            .unwrap();

        for (now_ts, expected_due) in [
            ("2026-12-06T00:00:02Z", "2026-12-06T00:00:32Z"),
            ("2026-12-06T00:00:32Z", "2026-12-06T00:01:32Z"),
            ("2026-12-06T00:01:32Z", "2026-12-06T00:03:32Z"),
            ("2026-12-06T00:03:32Z", "2026-12-06T00:08:32Z"),
            ("2026-12-06T00:08:32Z", "2026-12-06T00:18:32Z"),
        ] {
            let poll_ctx = execution_evidence::test_context("workspace-local", now_ts).0;
            let poll_work = db
                .next_sedo_listing_write_work(&poll_ctx, false)
                .unwrap()
                .unwrap();
            if now_ts != "2026-12-06T00:00:02Z" {
                assert_eq!(
                    db.settle_sedo_listing_write_observation(
                        &poll_work,
                        SedoListingWriteReadback::Rejected,
                        None,
                        now_ts,
                        &poll_ctx,
                        &mut signer,
                        || Ok(()),
                    ),
                    Err(BusinessDatabaseError::MutationStale)
                );
            }
            db.settle_sedo_listing_write_observation(
                &poll_work,
                SedoListingWriteReadback::PendingReview,
                None,
                now_ts,
                &poll_ctx,
                &mut signer,
                || Ok(()),
            )
            .unwrap();
            let status = db
                .read_sedo_listing_write_status(
                    &DesktopSedoListingWriteStatusRequest {
                        schema_version: 1,
                        plan_id: Some(preview.plan_id.clone()),
                    },
                    now_ts,
                    true,
                    true,
                    true,
                )
                .unwrap();
            assert_eq!(
                status.plan.unwrap().items[0].retry_at.as_deref(),
                Some(expected_due)
            );
        }
    }
}
