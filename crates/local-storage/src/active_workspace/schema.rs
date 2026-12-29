pub(crate) const ACTIVE_SCHEMA_MIGRATION_ID: i64 = 202_608_280_001;
pub(crate) const ACTIVE_SCHEMA_MIGRATION_OWNER: &str = "active-workspace/schema";
pub(crate) const ACTIVE_SCHEMA_MIGRATION_SQL: &str = include_str!("schema.sql");

pub(crate) const SYNC_V2_MIGRATION_ID: i64 = 202_609_140_001;
pub(crate) const SYNC_V2_MIGRATION_OWNER: &str = "active-workspace/sync";
pub(crate) const SYNC_V2_MIGRATION_SQL: &str = include_str!("sync_v2.sql");

pub(crate) const SYNC_V3_MIGRATION_ID: i64 = 202_609_150_002;
pub(crate) const SYNC_V3_MIGRATION_OWNER: &str = "active-workspace/conflict-recovery";
pub(crate) const SYNC_V3_MIGRATION_SQL: &str = include_str!("sync_v3.sql");

pub(crate) const SYNC_V4_MIGRATION_ID: i64 = 202_609_150_003;
pub(crate) const SYNC_V4_MIGRATION_OWNER: &str = "active-workspace/rebootstrap-provenance";
pub(crate) const SYNC_V4_MIGRATION_SQL: &str = include_str!("sync_v4.sql");

pub(crate) const CLOUDFLARE_V2_MIGRATION_ID: i64 = 202_609_150_005;
pub(crate) const CLOUDFLARE_V2_MIGRATION_OWNER: &str = "active-workspace/cloudflare-observation";
pub(crate) const CLOUDFLARE_V2_MIGRATION_SQL: &str = include_str!("cloudflare_v2.sql");

pub(crate) const SYNC_V5_MIGRATION_ID: i64 = 202_609_160_001;
pub(crate) const SYNC_V5_MIGRATION_OWNER: &str = "active-workspace/native-cloud-checkpoint";
pub(crate) const SYNC_V5_MIGRATION_SQL: &str = include_str!("sync_v5.sql");

pub(crate) const DOMAIN_PROVIDER_BINDING_MIGRATION_ID: i64 = 202_609_290_001;
pub(crate) const DOMAIN_PROVIDER_BINDING_MIGRATION_OWNER: &str =
    "active-workspace/domain-provider-binding";
pub(crate) const DOMAIN_PROVIDER_BINDING_MIGRATION_SQL: &str =
    include_str!("domain_provider_binding.sql");

pub(crate) const STORAGE_INTEGRITY_MIGRATION_ID: i64 = 202_611_050_001;
pub(crate) const STORAGE_INTEGRITY_MIGRATION_OWNER: &str = "active-workspace/storage-integrity";
pub(crate) const STORAGE_INTEGRITY_MIGRATION_SQL: &str = include_str!("storage_integrity.sql");

pub(crate) const OUTBOX_INTEGRITY_MIGRATION_ID: i64 = 202_611_060_001;
pub(crate) const OUTBOX_INTEGRITY_MIGRATION_OWNER: &str = "active-workspace/outbox-integrity";
pub(crate) const OUTBOX_INTEGRITY_MIGRATION_SQL: &str = include_str!("outbox_integrity.sql");

pub(crate) const OUTBOX_LOCAL_CREATIONS_MIGRATION_ID: i64 = 202_611_060_002;
pub(crate) const OUTBOX_LOCAL_CREATIONS_MIGRATION_OWNER: &str =
    "active-workspace/outbox-local-creations";
pub(crate) const OUTBOX_LOCAL_CREATIONS_MIGRATION_SQL: &str =
    include_str!("outbox_local_creations.sql");

pub(crate) const SALES_LISTING_GENERATION_MIGRATION_ID: i64 = 202_611_080_001;
pub(crate) const SALES_LISTING_GENERATION_MIGRATION_OWNER: &str =
    "active-workspace/sales-listing-generation";
pub(crate) const SALES_LISTING_GENERATION_MIGRATION_SQL: &str =
    include_str!("sales_listing_generation.sql");

pub(crate) const SALES_LISTING_CONFIRMATION_MIGRATION_ID: i64 = 202_611_130_003;
pub(crate) const SALES_LISTING_CONFIRMATION_MIGRATION_OWNER: &str =
    "active-workspace/sales-listing-confirmation";
pub(crate) const SALES_LISTING_CONFIRMATION_MIGRATION_SQL: &str =
    include_str!("sales_listing_confirmation.sql");

pub(crate) const ENTITY_GENERATION_MIGRATION_ID: i64 = 202_611_140_001;
pub(crate) const ENTITY_GENERATION_MIGRATION_OWNER: &str = "active-workspace/entity-generation";
pub(crate) const ENTITY_GENERATION_MIGRATION_SQL: &str = include_str!("entity_generation.sql");

pub(crate) const CHECKPOINT_TOMBSTONE_PROVENANCE_MIGRATION_ID: i64 = 202_611_140_002;
pub(crate) const CHECKPOINT_TOMBSTONE_PROVENANCE_MIGRATION_OWNER: &str =
    "active-workspace/checkpoint-tombstone-provenance";
pub(crate) const CHECKPOINT_TOMBSTONE_PROVENANCE_MIGRATION_SQL: &str =
    include_str!("checkpoint_tombstone_provenance.sql");

pub(crate) const SYNC_WIRE_V3_MIGRATION_ID: i64 = 202_611_140_003;
pub(crate) const SYNC_WIRE_V3_MIGRATION_OWNER: &str = "active-workspace/sync-wire-v3";
pub(crate) const SYNC_WIRE_V3_MIGRATION_SQL: &str = include_str!("sync_wire_v3.sql");

pub(crate) const INBOX_RE_ADD_MIGRATION_ID: i64 = 202_611_140_004;
pub(crate) const INBOX_RE_ADD_MIGRATION_OWNER: &str = "active-workspace/inbox-re-add";
pub(crate) const INBOX_RE_ADD_MIGRATION_SQL: &str = include_str!("inbox_re_add.sql");

pub(crate) const LOCAL_RE_ADD_MIGRATION_ID: i64 = 202_611_140_005;
pub(crate) const LOCAL_RE_ADD_MIGRATION_OWNER: &str = "active-workspace/local-re-add";
pub(crate) const LOCAL_RE_ADD_MIGRATION_SQL: &str = include_str!("local_re_add.sql");

pub(crate) const REJECTED_LOCAL_DELETE_MIGRATION_ID: i64 = 202_611_140_006;
pub(crate) const REJECTED_LOCAL_DELETE_MIGRATION_OWNER: &str =
    "active-workspace/rejected-local-delete";
pub(crate) const REJECTED_LOCAL_DELETE_MIGRATION_SQL: &str =
    include_str!("rejected_local_delete.sql");

pub(crate) const CHECKPOINT_GENERATION_ADVANCE_MIGRATION_ID: i64 = 202_611_160_001;
pub(crate) const CHECKPOINT_GENERATION_ADVANCE_MIGRATION_OWNER: &str =
    "active-workspace/checkpoint-generation-advance";
pub(crate) const CHECKPOINT_GENERATION_ADVANCE_MIGRATION_SQL: &str =
    include_str!("checkpoint_generation_advance.sql");

pub(crate) const STORAGE_REPAIR_MIGRATION_ID: i64 = 202_611_160_002;
pub(crate) const STORAGE_REPAIR_MIGRATION_OWNER: &str = "active-workspace/storage-repair";
pub(crate) const STORAGE_REPAIR_MIGRATION_SQL: &str = include_str!("storage_repair.sql");

pub(crate) const OUTBOX_COMMIT_TIME_MARKS_MIGRATION_ID: i64 = 202_611_160_003;
pub(crate) const OUTBOX_COMMIT_TIME_MARKS_MIGRATION_OWNER: &str =
    "active-workspace/outbox-commit-time-marks";
pub(crate) const OUTBOX_COMMIT_TIME_MARKS_MIGRATION_SQL: &str =
    include_str!("outbox_commit_time_marks.sql");

pub(crate) const DEVICE_HANDOFF_BARRIER_MIGRATION_ID: i64 = 202_611_170_001;
pub(crate) const DEVICE_HANDOFF_BARRIER_MIGRATION_OWNER: &str =
    "active-workspace/device-handoff-barrier";
pub(crate) const DEVICE_HANDOFF_BARRIER_MIGRATION_SQL: &str =
    include_str!("device_handoff_barrier.sql");

pub(crate) const OUTBOX_CLOUD_WIRE_VERSIONS_MIGRATION_ID: i64 = 202_611_170_002;
pub(crate) const OUTBOX_CLOUD_WIRE_VERSIONS_MIGRATION_OWNER: &str =
    "active-workspace/outbox-cloud-wire-versions";
pub(crate) const OUTBOX_CLOUD_WIRE_VERSIONS_MIGRATION_SQL: &str =
    include_str!("outbox_cloud_wire_versions.sql");

pub(crate) const DEVICE_HANDOFF_BARRIER_EPOCH_MIGRATION_ID: i64 = 202_611_170_003;
pub(crate) const DEVICE_HANDOFF_BARRIER_EPOCH_MIGRATION_OWNER: &str =
    "active-workspace/device-handoff-barrier-epoch";
pub(crate) const DEVICE_HANDOFF_BARRIER_EPOCH_MIGRATION_SQL: &str =
    include_str!("device_handoff_barrier_epoch.sql");

pub(crate) const LISTING_PROVIDER_BINDING_MIGRATION_ID: i64 = 202_611_180_001;
pub(crate) const LISTING_PROVIDER_BINDING_MIGRATION_OWNER: &str =
    "active-workspace/listing-provider-binding";
pub(crate) const LISTING_PROVIDER_BINDING_MIGRATION_SQL: &str =
    include_str!("listing_provider_binding.sql");

pub(crate) const NORMAL_HANDOFF_RECEIPT_MIGRATION_ID: i64 = 202_611_180_002;
pub(crate) const NORMAL_HANDOFF_RECEIPT_MIGRATION_OWNER: &str =
    "active-workspace/normal-handoff-receipt";
pub(crate) const NORMAL_HANDOFF_RECEIPT_MIGRATION_SQL: &str =
    include_str!("normal_handoff_receipt.sql");

pub(crate) const NORMAL_HANDOFF_REQUEST_MIGRATION_ID: i64 = 202_611_190_004;
pub(crate) const NORMAL_HANDOFF_REQUEST_MIGRATION_OWNER: &str =
    "active-workspace/normal-handoff-request";
pub(crate) const NORMAL_HANDOFF_REQUEST_MIGRATION_SQL: &str =
    include_str!("normal_handoff_request.sql");

pub(crate) const INITIAL_REPLICA_INSTALLATION_MIGRATION_ID: i64 = 202_611_190_005;
pub(crate) const INITIAL_REPLICA_INSTALLATION_MIGRATION_OWNER: &str =
    "active-workspace/initial-replica-installation";
pub(crate) const INITIAL_REPLICA_INSTALLATION_MIGRATION_SQL: &str =
    include_str!("initial_replica_installation.sql");

pub(crate) const ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_ID: i64 = 202_612_060_001;
pub(crate) const ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_OWNER: &str =
    "active-workspace/zone-provider-binding-succession";
pub(crate) const ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_SQL: &str =
    include_str!("zone_provider_binding_succession.sql");

pub(crate) const PROVIDER_PLATFORM_V2_MIGRATION_ID: i64 = 202_612_120_001;
pub(crate) const PROVIDER_PLATFORM_V2_MIGRATION_OWNER: &str =
    "active-workspace/provider-platform-v2";
pub(crate) const PROVIDER_PLATFORM_V2_MIGRATION_SQL: &str =
    include_str!("provider_platform_v2.sql");

pub(crate) const WORKFLOW_AND_EVIDENCE_V2_MIGRATION_ID: i64 = 202_612_120_002;
pub(crate) const WORKFLOW_AND_EVIDENCE_V2_MIGRATION_OWNER: &str =
    "active-workspace/workflow-and-evidence-v2";
pub(crate) const WORKFLOW_AND_EVIDENCE_V2_MIGRATION_SQL: &str =
    include_str!("workflow_and_evidence_v2.sql");

/// Legacy pre-v2 credential schema migration ID that triggers explicit rebuild rejection when found.
pub(crate) const LEGACY_CLOUDFLARE_V1_MIGRATION_ID: i64 = 202_609_150_004;

#[cfg(test)]
pub(crate) const ACTIVE_TABLE_MANIFEST: &[(&str, &[&str])] = &[
    (
        "active_workspace_metadata",
        &[
            "singleton",
            "storage_domain",
            "workspace_id",
            "workspace_schema_version",
            "applied_through_server_revision",
            "last_replication_activity_at",
            "last_successful_provider_observation_at",
            "local_commit_sequence",
            "next_device_mutation_sequence",
            "created_at",
            "updated_at",
            "last_backup_at",
        ],
    ),
    (
        "asset_valuation_observations",
        &[
            "workspace_id",
            "valuation_id",
            "observation_run_id",
            "entity_id",
            "valuation_kind",
            "amount_currency",
            "amount_value",
            "confidence_basis",
            "observed_at",
        ],
    ),
    (
        "business_history_events",
        &[
            "workspace_id",
            "event_sequence",
            "event_id",
            "aggregate_kind",
            "aggregate_id",
            "event_kind",
            "actor_kind",
            "event_payload_json",
            "event_payload_sha256",
            "occurred_at",
            "local_commit_sequence",
        ],
    ),
    (
        "cloudflare_dns_projection_heads",
        &[
            "workspace_id",
            "entity_id",
            "lease_epoch",
            "source_sequence",
            "observation_id",
            "observed_at",
            "projection_digest",
            "updated_at",
        ],
    ),
    (
        "cloudflare_dns_projection_outbox",
        &[
            "workspace_id",
            "observation_id",
            "entity_id",
            "lease_epoch",
            "source_sequence",
            "observed_at",
            "projection_json",
            "canonical_request_digest",
            "state",
            "delivery_owner",
            "delivery_lease_expires_at",
            "delivery_attempt_fence",
            "next_attempt_at",
            "last_error_code",
            "observation_sequence",
            "disposition",
            "acknowledged_at",
        ],
    ),
    (
        "cloudflare_dns_source_heads",
        &[
            "workspace_id",
            "entity_id",
            "lease_epoch",
            "source_sequence",
            "updated_at",
        ],
    ),
    (
        "device_execution_fact_outbox",
        &[
            "workspace_id",
            "source_device_id",
            "active_lease_epoch",
            "execution_fact_sequence",
            "execution_fact_id",
            "source_installation_digest",
            "operation_id",
            "item_id",
            "attempt_number",
            "attempt_id",
            "audit_event_id",
            "envelope_json",
            "canonical_envelope",
            "envelope_digest",
        ],
    ),
    (
        "device_handoff_barriers",
        &[
            "workspace_id",
            "device_switch_request_id",
            "began_at",
            "active_lease_epoch",
            "source_device_id",
            "frozen_unresolved_count",
        ],
    ),
    (
        "dns_record_observations",
        &[
            "workspace_id",
            "zone_observation_id",
            "record_key",
            "record_type",
            "owner_name_ascii",
            "ttl_seconds",
            "priority",
            "canonical_value",
            "proxied",
        ],
    ),
    (
        "dns_verification_txt_digests",
        &[
            "workspace_id",
            "entity_id",
            "platform",
            "connection_id",
            "record_name_ascii",
            "value_sha256",
            "purpose",
            "created_at",
        ],
    ),
    (
        "dns_zone_observations",
        &[
            "workspace_id",
            "zone_observation_id",
            "observation_run_id",
            "entity_id",
            "zone_name_ascii",
            "authoritative_nameservers_json",
            "dnssec_status",
            "observation_availability",
            "evidence_status",
            "observed_at",
            "provider_version_token",
            "normalized_evidence_sha256",
            "cloudflare_zone_status",
        ],
    ),
    (
        "domain_asset_desired_state",
        &[
            "workspace_id",
            "entity_id",
            "portfolio_id",
            "note",
            "target_price_currency",
            "target_price_amount",
            "desired_sale_status",
            "desired_nameservers_json",
            "local_commit_sequence",
            "updated_at",
        ],
    ),
    (
        "domain_asset_field_versions",
        &[
            "workspace_id",
            "entity_id",
            "field_path",
            "server_revision",
            "local_commit_sequence",
            "sync_state",
            "updated_at",
            "provenance",
            "freshness",
        ],
    ),
    (
        "domain_asset_provider_bindings",
        &[
            "workspace_id",
            "entity_id",
            "connection_id",
            "provider_kind",
            "resource_kind",
            "resource_binding_digest",
            "observation_digest",
            "resource_label",
            "binding_generation",
            "local_commit_sequence",
            "validation_status",
            "verified_at",
            "last_observed_at",
            "created_at",
            "updated_at",
        ],
    ),
    (
        "domain_asset_tags",
        &["workspace_id", "entity_id", "tag", "local_commit_sequence"],
    ),
    (
        "domain_assets",
        &[
            "workspace_id",
            "entity_id",
            "lifecycle_status",
            "acquired_on",
            "expires_on",
            "acquisition_cost_currency",
            "acquisition_cost_amount",
            "auto_renew",
            "registrar_lock",
            "created_at",
            "updated_at",
            "deleted_at",
            "local_commit_sequence",
            "entity_generation",
        ],
    ),
    (
        "execution_evidence_receipts",
        &[
            "workspace_id",
            "source_device_id",
            "active_lease_epoch",
            "stream",
            "sequence",
            "event_id",
            "envelope_digest",
            "outcome",
            "receipt_json",
        ],
    ),
    (
        "execution_evidence_stream_heads",
        &[
            "workspace_id",
            "source_device_id",
            "active_lease_epoch",
            "stream",
            "source_installation_digest",
            "last_sequence",
            "rolling_digest",
            "audit_head_hash",
            "producer_state",
            "admission_generation",
        ],
    ),
    (
        "gooddealer_active_migrations",
        &["id", "owner", "checksum", "applied_at"],
    ),
    (
        "initial_replica_installation_receipts",
        &[
            "workspace_id",
            "workflow_id",
            "target_device_id",
            "target_server_revision",
            "workspace_schema_version",
            "replica_digest",
            "installed_at",
        ],
    ),
    (
        "local_backup_catalog",
        &[
            "workspace_id",
            "backup_id",
            "backup_class",
            "workspace_schema_version",
            "through_local_commit_sequence",
            "through_server_revision",
            "manifest_digest",
            "crypto_profile",
            "storage_locator_digest",
            "status",
            "created_at",
            "verified_at",
            "deleted_at",
            "retention_until",
            "purge_after",
        ],
    ),
    (
        "local_provider_connections",
        &[
            "workspace_id",
            "connection_id",
            "provider_kind",
            "display_label",
            "active_credential_changed_at",
            "lifecycle_status",
            "capabilities_json",
            "created_at",
            "last_validated_at",
            "validation_status",
            "revoked_at",
            "deleted_at",
            "connection_incarnation_id",
            "credential_generation",
            "credential_use_state",
            "account_fingerprint",
            "credential_proof",
            "granted_capabilities_json",
            "purged_at",
        ],
    ),
    (
        "manual_tasks",
        &[
            "workspace_id",
            "task_id",
            "plan_id",
            "operation_id",
            "item_id",
            "step_id",
            "entity_id",
            "platform",
            "connection_id",
            "task_kind",
            "status",
            "instruction_summary",
            "target_nameservers_json",
            "verification_record_json",
            "created_at",
            "resolved_at",
        ],
    ),
    (
        "marketplace_immediate_anchors",
        &[
            "workspace_id",
            "platform",
            "observation_run_id",
            "connection_id",
            "anchor_scan_rowid",
            "created_at",
        ],
    ),
    (
        "marketplace_listing_observations",
        &[
            "workspace_id",
            "listing_observation_id",
            "observation_run_id",
            "entity_id",
            "marketplace_kind",
            "listing_status",
            "asking_price_currency",
            "asking_price_amount",
            "observed_at",
            "provider_version_token",
            "observation_availability",
            "evidence_status",
            "confirmed",
            "binding_connection_id",
            "binding_resource_digest",
            "binding_generation",
            "observed_asset_generation",
            "for_sale",
            "fixed_price",
        ],
    ),
    (
        "native_cloud_checkpoint_state",
        &[
            "workspace_id",
            "checkpoint_due",
            "checkpoint_id",
            "checkpoint_schema_version",
            "through_server_revision",
            "workspace_schema_version",
            "checkpoint_digest",
            "checked_at",
        ],
    ),
    (
        "normal_handoff_attempts",
        &[
            "workspace_id",
            "request_id",
            "source_device_id",
            "target_device_id",
            "source_lease_epoch",
            "proof_id",
            "proof_digest",
            "issued_at",
            "expires_at",
        ],
    ),
    (
        "normal_handoff_receipts",
        &["workspace_id", "request_id", "released_at"],
    ),
    (
        "normal_handoff_refusals",
        &["workspace_id", "request_id", "code"],
    ),
    (
        "normal_handoff_requests",
        &[
            "workspace_id",
            "source_device_id",
            "source_lease_epoch",
            "idempotency_key",
            "target_device_id",
            "request_json",
            "created_at",
            "answer_json",
            "answered_at",
        ],
    ),
    (
        "operation_attempts",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "status",
            "request_digest",
            "started_at",
            "completed_at",
            "provider_request_id",
            "error_code",
            "retry_after",
            "power_epoch",
            "next_retry_at",
            "preflight_observation_digest",
            "reconcile_outcome",
            "reconcile_reason",
            "original_execution_fact_id",
            "original_execution_fact_digest",
        ],
    ),
    (
        "operation_plan_items",
        &[
            "workspace_id",
            "plan_id",
            "item_id",
            "ordinal",
            "entity_id",
            "connection_id",
            "capability",
            "field_path",
            "old_value_json",
            "new_value_json",
            "precondition_json",
            "risk_level",
            "execution_mode",
            "inclusion_status",
        ],
    ),
    (
        "operation_plan_steps",
        &[
            "workspace_id",
            "plan_id",
            "item_id",
            "step_id",
            "depends_on_step_id",
            "ordinal",
            "entity_id",
            "connection_id",
            "credential_generation",
            "platform",
            "capability",
            "action_kind",
            "step_kind",
            "mode",
            "blocked_reason",
            "manual_instruction_summary",
            "target_digest",
            "terms_digest",
            "parent_terms_digest",
            "payload_json",
            "old_nameservers_json",
            "new_nameservers_json",
            "migrated_record_count",
            "unmigrated_record_count",
            "source_observation_missing",
            "unmigrated_record_warning",
        ],
    ),
    (
        "operation_plans",
        &[
            "workspace_id",
            "plan_id",
            "operation_kind",
            "plan_hash",
            "title",
            "phase",
            "risk_level",
            "item_count",
            "created_at",
            "expires_at",
            "approved_at",
            "cancelled_at",
            "local_commit_sequence",
            "intent_kind",
            "primary_platform",
            "workflow_risk_level",
            "required_capabilities_json",
            "high_risk_acknowledged",
        ],
    ),
    (
        "operation_results",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "result_version",
            "outcome",
            "result_json",
            "evidence_digest",
            "observed_at",
        ],
    ),
    (
        "operations",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "idempotency_key",
            "phase",
            "requested_at",
            "started_at",
            "completed_at",
            "local_commit_sequence",
        ],
    ),
    (
        "portfolio_domain_assets",
        &[
            "workspace_id",
            "entity_id",
            "note",
            "portfolio_id",
            "tags_json",
            "target_price_currency",
            "target_price_amount",
            "note_server_revision",
            "portfolio_id_server_revision",
            "tags_server_revision",
            "target_price_server_revision",
        ],
    ),
    (
        "portfolios",
        &[
            "workspace_id",
            "portfolio_id",
            "name",
            "color_token",
            "sort_order",
            "created_at",
            "updated_at",
            "deleted_at",
            "local_commit_sequence",
        ],
    ),
    (
        "provider_action_approvals",
        &[
            "workspace_id",
            "approved_operation_id",
            "operation_id",
            "plan_id",
            "intent_kind",
            "primary_platform",
            "required_capabilities_json",
            "plan_hash",
            "target_count",
            "target_set_digest",
            "source_device_id",
            "active_lease_epoch",
            "credential_epoch",
            "signing_key_id",
            "signing_key_version",
            "source_installation_digest",
            "approved_at",
            "audit_event_id",
        ],
    ),
    (
        "provider_action_item_authorizations",
        &[
            "workspace_id",
            "approved_operation_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "attempt_id",
            "platform",
            "capability",
            "action_kind",
            "connection_digest",
            "target_digest",
            "terms_digest",
            "parent_item_id",
            "parent_terms_digest",
            "envelope_json",
            "envelope_digest",
        ],
    ),
    (
        "provider_dns_zones",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "platform",
            "entity_id",
            "zone_observation_id",
            "zone_digest",
            "observation_digest",
            "zone_name_ascii",
            "zone_status",
            "authoritative_nameservers_json",
            "observed_at",
        ],
    ),
    (
        "provider_observation_runs",
        &[
            "workspace_id",
            "observation_run_id",
            "connection_id",
            "observation_capability",
            "started_at",
            "completed_at",
            "status",
            "connector_version",
            "error_code",
        ],
    ),
    (
        "provider_observation_targets",
        &[
            "workspace_id",
            "observation_run_id",
            "entity_id",
            "ordinal",
            "status",
            "error_code",
            "requested_at",
            "completed_at",
        ],
    ),
    (
        "provider_role_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "platform",
            "role",
            "scan_scope",
            "credential_generation",
            "connection_incarnation_id",
            "observation_run_id",
            "request_device_id",
            "request_lease_epoch",
            "account_scope_digest",
            "observed_count",
            "imported_count",
            "skipped_count",
            "scan_status",
            "pending_since",
            "completed_at",
            "error_code",
        ],
    ),
    (
        "registrar_delegation_observations",
        &[
            "workspace_id",
            "delegation_observation_id",
            "entity_id",
            "connection_id",
            "nameservers_json",
            "observed_at",
        ],
    ),
    (
        "registrar_observations",
        &[
            "workspace_id",
            "observation_id",
            "observation_run_id",
            "entity_id",
            "registrar_name",
            "registered_on",
            "expires_on",
            "auto_renew",
            "registrar_lock",
            "observation_availability",
            "evidence_status",
            "observed_at",
            "provider_version_token",
            "normalized_evidence_sha256",
            "observed_asset_generation",
        ],
    ),
    ("sales_listing_generation", &["singleton", "generation"]),
    (
        "storage_repair_receipts",
        &[
            "workspace_id",
            "repair_kind",
            "row_key",
            "prior_value_sha256",
            "repaired_at",
        ],
    ),
    (
        "sync_asset_provenance",
        &[
            "workspace_id",
            "entity_id",
            "root_provenance",
            "replicated_server_revision",
            "freshness",
            "updated_at",
        ],
    ),
    (
        "sync_conflict_capacity",
        &["workspace_id", "open_count", "open_bytes"],
    ),
    (
        "sync_conflicts",
        &[
            "workspace_id",
            "conflict_id",
            "entity_kind",
            "entity_id",
            "field_path",
            "local_value_json",
            "remote_value_json",
            "local_commit_sequence",
            "remote_server_revision",
            "status",
            "created_at",
            "resolved_at",
            "resolution_value_json",
            "candidate_version",
            "parent_candidate_version",
            "remote_source_device_id",
            "remote_mutation_digest",
            "remote_order_server_revision",
            "remote_order_source_device_id",
            "remote_order_mutation_id",
            "local_value_hash",
            "remote_value_hash",
            "resolution_id",
            "choice_digest",
            "gc_eligible_at",
        ],
    ),
    (
        "sync_domain_asset_checkpoint_advances",
        &[
            "workspace_id",
            "entity_id",
            "from_generation",
            "to_generation",
            "checkpoint_server_revision",
            "local_commit_sequence",
        ],
    ),
    (
        "sync_domain_asset_provisional_re_adds",
        &[
            "workspace_id",
            "entity_id",
            "deleted_generation",
            "deleted_server_revision",
            "mutation_id",
        ],
    ),
    (
        "sync_domain_asset_re_adds",
        &[
            "workspace_id",
            "entity_id",
            "deleted_generation",
            "deleted_server_revision",
            "re_add_mutation_id",
            "re_add_server_revision",
            "origin",
            "local_commit_sequence",
        ],
    ),
    (
        "sync_inbox",
        &[
            "workspace_id",
            "server_revision",
            "mutation_id",
            "workspace_schema_version",
            "entity_kind",
            "entity_id",
            "operation_kind",
            "source_device_id",
            "base_server_revision",
            "mutation_payload_json",
            "mutation_payload_sha256",
            "state",
            "received_at",
            "applied_at",
            "rejection_code",
            "wire_schema_version",
            "wire_mutation_digest",
        ],
    ),
    (
        "sync_outbox",
        &[
            "workspace_id",
            "mutation_id",
            "entity_kind",
            "entity_id",
            "mutation_payload_json",
            "created_at",
            "acknowledged_at",
            "workspace_schema_version",
            "operation_kind",
            "base_server_revision",
            "local_commit_sequence",
            "source_device_id",
            "active_lease_epoch",
            "device_mutation_sequence",
            "payload_schema_version",
            "mutation_payload_sha256",
            "state",
            "attempt_count",
            "next_attempt_at",
            "last_error_code",
            "server_revision",
            "delivery_owner",
            "delivery_lease_expires_at",
            "delivery_attempt_fence",
            "wire_schema_version",
            "wire_mutation_digest",
            "entity_generation",
            "re_adds_deleted_revision",
        ],
    ),
    (
        "sync_outbox_cloud_wire_versions",
        &[
            "workspace_id",
            "mutation_id",
            "wire_schema_version",
            "wire_mutation_digest",
            "recorded_at",
        ],
    ),
    (
        "sync_outbox_commit_time_marks",
        &[
            "workspace_id",
            "mutation_id",
            "prior_value_sha256",
            "marked_at",
        ],
    ),
    (
        "sync_outbox_fields",
        &[
            "workspace_id",
            "mutation_id",
            "ordinal",
            "field_path",
            "field_value_json",
            "field_value_sha256",
        ],
    ),
    (
        "sync_outbox_local_creations",
        &["workspace_id", "mutation_id"],
    ),
    (
        "sync_reader_state",
        &[
            "workspace_id",
            "device_id",
            "cursor_generation",
            "read_through_server_revision",
            "pinned_target_server_revision",
            "continuation_token",
            "checkpoint_id",
            "checkpoint_through_server_revision",
            "status",
            "updated_at",
            "confirmation_token",
            "last_page_digest",
            "anti_rollback_server_revision_floor",
            "anti_rollback_schema_version_floor",
            "row_version",
        ],
    ),
    (
        "sync_rebootstrap_journal",
        &[
            "workspace_id",
            "journal_id",
            "slot_id",
            "publication_sequence",
            "manifest_digest",
            "authority_digest",
            "floor_digest",
            "binding_digest",
            "state",
            "failure_code",
            "created_at",
            "updated_at",
        ],
    ),
    (
        "sync_resolution_receipts",
        &[
            "workspace_id",
            "resolution_id",
            "conflict_id",
            "candidate_version",
            "choice",
            "choice_digest",
            "outbox_mutation_id",
            "resolved_at",
            "candidate_set_version",
            "remote_server_revision",
            "current_value_hash",
        ],
    ),
    (
        "sync_tombstones",
        &[
            "workspace_id",
            "entity_kind",
            "entity_id",
            "deleted_local_commit_sequence",
            "deleted_server_revision",
            "deleted_at",
            "purge_after",
            "state",
            "barrier_state",
            "order_server_revision",
            "order_source_device_id",
            "order_mutation_id",
            "entity_generation",
            "order_provenance",
        ],
    ),
    (
        "workflow_step_reconciliations",
        &[
            "workspace_id",
            "operation_id",
            "item_id",
            "attempt_number",
            "sequence",
            "effective_status",
            "reconcile_outcome",
            "reconcile_reason",
            "next_retry_at",
            "observed_at",
            "audit_event_id",
            "evidence_digest",
            "runtime_output_json",
        ],
    ),
    (
        "workspace_device_audit_outbox",
        &[
            "workspace_id",
            "source_device_id",
            "active_lease_epoch",
            "audit_sequence",
            "audit_event_id",
            "source_installation_digest",
            "chain_id",
            "previous_hash",
            "event_hash",
            "envelope_json",
            "canonical_envelope",
            "envelope_digest",
        ],
    ),
];
