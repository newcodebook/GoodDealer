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
pub(crate) const CLOUDFLARE_V1_MIGRATION_ID: i64 = 202_609_150_004;
pub(crate) const CLOUDFLARE_V1_MIGRATION_OWNER: &str = "active-workspace/cloudflare-credential";
pub(crate) const CLOUDFLARE_V1_MIGRATION_SQL: &str = include_str!("cloudflare_v1.sql");
pub(crate) const CLOUDFLARE_CREDENTIAL_SCHEMA_EPOCH: &str = "P0_07_CREDENTIAL_SCHEMA_V5";
pub(crate) const CLOUDFLARE_CREDENTIAL_SCHEMA_FINGERPRINT: &str =
    "d35d58df1f5f7d7de787372e88284d75ecae75a381eb02ff7d6acba13aae196a";
#[cfg(test)]
pub(crate) const CLOUDFLARE_CREDENTIAL_TRIGGER_MANIFEST: &[&str] = &[
    "cloudflare_credential_intent_immutable",
    "cloudflare_credential_intent_phase_edges",
    "cloudflare_credential_ledger_no_delete",
    "cloudflare_credential_ledger_no_update",
    "cloudflare_credential_retirement_blocks_intent_insert",
    "cloudflare_credential_retirement_blocks_intent_update",
    "cloudflare_credential_retirement_insert_shape",
    "cloudflare_credential_retirement_monotonic",
    "cloudflare_credential_retirement_no_delete",
    "cloudflare_credential_retirement_no_live_intent",
];
pub(crate) const CLOUDFLARE_V2_MIGRATION_ID: i64 = 202_609_150_005;
pub(crate) const CLOUDFLARE_V2_MIGRATION_OWNER: &str = "active-workspace/cloudflare-observation";
pub(crate) const CLOUDFLARE_V2_MIGRATION_SQL: &str = include_str!("cloudflare_v2.sql");
#[cfg(test)]
pub(crate) const ACTIVE_TABLE_MANIFEST: &[(&str, &[&str])] = &[
    (
        "spaceship_sellerhub_immediate_anchors",
        &[
            "workspace_id",
            "observation_run_id",
            "connection_id",
            "anchor_scan_rowid",
        ],
    ),
    (
        "cloudflare_registrar_account_slots",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "request_id",
            "request_device_id",
            "request_lease_epoch",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "cloudflare_registrar_account_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "account_scope_digest",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "cloudflare_account_dns_slots",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "state",
            "request_id",
            "request_device_id",
            "request_lease_epoch",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "cloudflare_account_dns_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "account_scope_digest",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "cloudflare_account_dns_zones",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "entity_id",
            "zone_observation_id",
            "zone_digest",
            "observation_digest",
            "zone_name_ascii",
            "cloudflare_zone_status",
            "authoritative_nameservers_json",
            "observed_at",
        ],
    ),
    (
        "spaceship_registrar_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "scan_pending",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "spaceship_registrar_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "spaceship_sellerhub_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "spaceship_sellerhub_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "spaceship_sellerhub_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "sellerhub_dns_verification_targets",
        &[
            "workspace_id",
            "plan_id",
            "parent_plan_id",
            "parent_operation_id",
            "parent_item_id",
            "parent_attempt_number",
            "target_json",
            "approval_authority_json",
        ],
    ),
    (
        "sellerhub_create_dns_scope_gates",
        &["workspace_id", "parent_plan_id", "created_at"],
    ),
    (
        "sedo_marketplace_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "sedo_marketplace_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "sedo_marketplace_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "aliyun_registrar_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "scan_pending",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "godaddy_registrar_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "scan_pending",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "porkbun_registrar_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "scan_pending",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "aliyun_registrar_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "godaddy_registrar_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "porkbun_registrar_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "atom_marketplace_connections",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "credential_proof",
            "state",
            "scan_pending",
            "created_at",
            "purged_at",
        ],
    ),
    (
        "atom_marketplace_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
            "standard_observed_count",
        ],
    ),
    (
        "atom_marketplace_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "spaceship_registrar_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "aliyun_registrar_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "godaddy_registrar_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "porkbun_registrar_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "incarnation_id",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "porkbun_dns_reads",
        &[
            "workspace_id",
            "observation_run_id",
            "connection_id",
            "entity_id",
            "record_count",
            "answered_elsewhere",
            "completed_at",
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
        "afternic_ownership_review_preflights",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "sequence",
            "outcome",
            "reason",
            "observed_at",
            "next_read_at",
            "listing_observation_id",
            "audit_event_id",
        ],
    ),
    (
        "afternic_ownership_review_items",
        &[
            "workspace_id",
            "plan_id",
            "item_id",
            "domain",
            "connection_id",
            "connection_incarnation_id",
            "credential_generation",
            "credential_public_proof",
            "entity_generation",
            "parent_item_id",
            "parent_request_digest",
            "binding_digest",
            "binding_generation",
        ],
    ),
    (
        "afternic_ownership_review_claims",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "attempt_id",
            "domain",
            "connection_id",
            "resource_binding_digest",
            "binding_generation",
            "resource_binding_evidence_digest",
            "preflight_observation_evidence_digest",
            "listing_observation_id",
            "preflight_observation_digest",
            "preflight_observed_at",
            "claimed_at",
            "retry_not_before",
            "execution_fact_id",
            "audit_event_id",
        ],
    ),
    (
        "afternic_ownership_review_reconciliations",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "sequence",
            "outcome",
            "reason",
            "observed_at",
            "next_read_at",
            "listing_observation_id",
            "audit_event_id",
        ],
    ),
    (
        "afternic_controlled_acceptance_runs",
        &[
            "run_id",
            "workspace_id",
            "account_id",
            "device_id",
            "active_lease_epoch",
            "credential_epoch",
            "connection_id",
            "connection_incarnation_id",
            "credential_generation",
            "credential_public_proof",
            "expires_at",
            "bound_at",
        ],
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
    (
        "afternic_listing_approvals",
        &[
            "workspace_id",
            "approved_operation_id",
            "operation_id",
            "plan_id",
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
            "action",
        ],
    ),
    (
        "afternic_listing_item_authorizations",
        &[
            "workspace_id",
            "approved_operation_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "attempt_id",
            "workflow_node_id",
            "request_digest",
            "envelope_json",
            "envelope_digest",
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
        "afternic_delist_reconciliations",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "sequence",
            "request_digest",
            "stage",
            "outcome",
            "reason",
            "observed_at",
            "next_read_at",
            "observation_json",
            "observation_digest",
            "listing_observation_id",
            "audit_event_id",
        ],
    ),
    (
        "afternic_listing_write_reconciliations",
        &[
            "workspace_id",
            "operation_id",
            "plan_id",
            "item_id",
            "attempt_number",
            "sequence",
            "request_digest",
            "stage",
            "outcome",
            "reason",
            "item_state",
            "fields_matched",
            "observed_at",
            "next_read_at",
            "observation_json",
            "observation_digest",
            "listing_observation_id",
            "audit_event_id",
        ],
    ),
    (
        "cloudflare_registrar_pending_scans",
        &[
            "workspace_id",
            "connection_id",
            "connection_incarnation_id",
            "credential_generation",
            "device_id",
            "lease_epoch",
            "request_id",
        ],
    ),
    (
        "cloudflare_registrar_inventory_scans",
        &[
            "workspace_id",
            "scan_id",
            "observation_run_id",
            "connection_id",
            "connection_incarnation_id",
            "credential_generation",
            "account_scope_digest",
            "observed_count",
            "imported_count",
            "skipped_count",
            "completed_at",
        ],
    ),
    (
        "afternic_inventory_scans",
        &[
            "workspace_id",
            "scan_id",
            "connection_id",
            "credential_generation",
            "observation_run_id",
            "observed_count",
            "imported_count",
            "skipped_deleted_json",
            "completed_at",
            "freshness_anchor_run_id",
        ],
    ),
    (
        "afternic_listing_details",
        &[
            "workspace_id",
            "listing_observation_id",
            "provider_status",
            "buynow_price",
            "floor_price",
            "minbid_price",
            "hidden",
            "provider_created_at",
            "provider_updated_at",
        ],
    ),
    (
        "afternic_connection_publications",
        &[
            "workspace_id",
            "connection_id",
            "credential_generation",
            "connection_incarnation_id",
            "credential_public_proof",
            "authority_snapshot_digest",
            "publication_state",
            "created_at",
            "updated_at",
            "purged_at",
        ],
    ),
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
        "gooddealer_active_migrations",
        &["id", "owner", "checksum", "applied_at"],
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
            "active_credential_generation",
            "active_credential_scope_digest",
            "active_credential_zone_digest",
            "active_credential_public_proof",
            "credential_use_state",
        ],
    ),
    (
        "cloudflare_credential_schema_guard",
        &["singleton", "schema_epoch", "schema_fingerprint"],
    ),
    (
        "cloudflare_credential_roots",
        &[
            "workspace_id",
            "connection_incarnation_id",
            "logical_connection_id",
            "highest_resolved_generation",
            "head_ledger_generation",
            "known_envelope_kind",
            "known_envelope_generation",
            "known_scope_digest",
            "known_zone_digest",
            "known_public_proof",
            "retired_at",
            "updated_at",
            "retirement_requested_at",
        ],
    ),
    (
        "cloudflare_credential_generation_ledger",
        &[
            "workspace_id",
            "connection_incarnation_id",
            "generation",
            "result",
            "operation_kind",
            "target_envelope_kind",
            "scope_digest",
            "zone_digest",
            "target_public_proof",
            "source_intent_id",
            "burn_reason",
            "created_at",
        ],
    ),
    (
        "cloudflare_credential_intents",
        &[
            "workspace_id",
            "connection_incarnation_id",
            "intent_id",
            "operation_kind",
            "expected_head_generation",
            "target_generation",
            "target_envelope_kind",
            "scope_digest",
            "zone_digest",
            "target_public_proof",
            "prepared_authority_snapshot_digest",
            "staged_batch_id",
            "staged_observation_digest",
            "marker_base_recorded",
            "marker_base_envelope_kind",
            "marker_base_generation",
            "marker_base_scope_digest",
            "marker_base_zone_digest",
            "marker_base_public_proof",
            "phase",
            "terminal_reason",
            "created_at",
            "updated_at",
        ],
    ),
    (
        "cloudflare_dns_staged_batches",
        &[
            "workspace_id",
            "connection_incarnation_id",
            "staged_batch_id",
            "source_intent_id",
            "observation_id",
            "observation_run_id",
            "entity_id",
            "lease_epoch",
            "scope_digest",
            "zone_digest",
            "observation_digest",
            "observed_at",
            "zone_name_ascii",
            "authoritative_nameservers_json",
            "dnssec_status",
            "observation_availability",
            "cloudflare_zone_status",
            "provider_version_token",
            "visibility",
            "created_at",
            "updated_at",
        ],
    ),
    (
        "cloudflare_dns_staged_records",
        &[
            "workspace_id",
            "staged_batch_id",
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
            "atom_standard_asset_generation",
            "sellerhub_asset_generation",
            "sedo_asset_generation",
            "sedo_for_sale",
            "sedo_fixed_price",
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
    ("sales_listing_generation", &["singleton", "generation"]),
    (
        "sync_outbox_local_creations",
        &["workspace_id", "mutation_id"],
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
        "sync_outbox_commit_time_marks",
        &[
            "workspace_id",
            "mutation_id",
            "prior_value_sha256",
            "marked_at",
        ],
    ),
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
        "normal_handoff_refusals",
        &["workspace_id", "request_id", "code"],
    ),
    (
        "normal_handoff_receipts",
        &["workspace_id", "request_id", "released_at"],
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
        "sync_outbox_cloud_wire_versions",
        &[
            "workspace_id",
            "mutation_id",
            "wire_schema_version",
            "wire_mutation_digest",
            "recorded_at",
        ],
    ),
];

pub(crate) const CLOUDFLARE_REVOKE_RETRY_MIGRATION_ID: i64 = 202_611_130_001;
pub(crate) const CLOUDFLARE_REVOKE_RETRY_MIGRATION_OWNER: &str =
    "active-workspace/cloudflare-revoke-retry";
pub(crate) const CLOUDFLARE_REVOKE_RETRY_MIGRATION_SQL: &str =
    include_str!("cloudflare_revoke_retry.sql");

pub(crate) const CLOUDFLARE_RETIREMENT_MIGRATION_ID: i64 = 202_611_130_002;
pub(crate) const CLOUDFLARE_RETIREMENT_MIGRATION_OWNER: &str =
    "active-workspace/cloudflare-retirement";
pub(crate) const CLOUDFLARE_RETIREMENT_MIGRATION_SQL: &str =
    include_str!("cloudflare_retirement.sql");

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

// Listing identity evolves through a forward migration; applied SQL remains immutable.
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

pub(crate) const AFTERNIC_LISTING_MIGRATION_ID: i64 = 202_611_180_003;
pub(crate) const AFTERNIC_LISTING_MIGRATION_OWNER: &str = "active-workspace/afternic-listing";
pub(crate) const AFTERNIC_LISTING_MIGRATION_SQL: &str = include_str!("afternic_listing.sql");

pub(crate) const AFTERNIC_DELIST_MIGRATION_ID: i64 = 202_611_180_004;
pub(crate) const AFTERNIC_DELIST_MIGRATION_OWNER: &str = "active-workspace/afternic-delist";
pub(crate) const AFTERNIC_DELIST_MIGRATION_SQL: &str = include_str!("afternic_delist.sql");

pub(crate) const EXECUTION_EVIDENCE_MIGRATION_ID: i64 = 202_611_190_001;
pub(crate) const EXECUTION_EVIDENCE_MIGRATION_OWNER: &str = "active-workspace/execution-evidence";
pub(crate) const EXECUTION_EVIDENCE_MIGRATION_SQL: &str = include_str!("execution_evidence.sql");

pub(crate) const EXECUTION_EVIDENCE_RESULTS_MIGRATION_ID: i64 = 202_611_190_002;
pub(crate) const EXECUTION_EVIDENCE_RESULTS_MIGRATION_OWNER: &str =
    "active-workspace/execution-evidence-results";
pub(crate) const EXECUTION_EVIDENCE_RESULTS_MIGRATION_SQL: &str =
    include_str!("execution_evidence_results.sql");

pub(crate) const EXECUTION_EVIDENCE_DELIVERY_MIGRATION_ID: i64 = 202_611_190_003;
pub(crate) const EXECUTION_EVIDENCE_DELIVERY_MIGRATION_OWNER: &str =
    "active-workspace/execution-evidence-delivery";
pub(crate) const EXECUTION_EVIDENCE_DELIVERY_MIGRATION_SQL: &str =
    include_str!("execution_evidence_delivery.sql");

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

pub(crate) const AFTERNIC_LISTING_WRITE_MIGRATION_ID: i64 = 202_611_190_006;
pub(crate) const AFTERNIC_LISTING_WRITE_MIGRATION_OWNER: &str =
    "active-workspace/afternic-listing-write";
pub(crate) const AFTERNIC_LISTING_WRITE_MIGRATION_SQL: &str =
    include_str!("afternic_listing_write.sql");

/// Codex's `SellerHub` DNS migrations were first numbered before the Porkbun and Spaceship
/// migrations but merged after them; the positional ledger only accepts appends, so they follow
/// `202611250001` here. No release used the earlier numbers; a development database created by
/// the unmerged branch must be rebuilt.
pub(crate) const SELLERHUB_DNS_VERIFICATION_MIGRATION_ID: i64 = 202_611_250_002;
pub(crate) const SELLERHUB_CREATE_DNS_SCOPE_MIGRATION_ID: i64 = 202_611_250_003;
pub(crate) const SELLERHUB_CREATE_DNS_SCOPE_MIGRATION_OWNER: &str =
    "active-workspace/spaceship-sellerhub-create-dns-scope";
pub(crate) const SELLERHUB_CREATE_DNS_SCOPE_MIGRATION_SQL: &str =
    include_str!("spaceship_sellerhub_create_dns_scope.sql");
pub(crate) const SELLERHUB_DNS_PARENT_GATE_MIGRATION_ID: i64 = 202_611_250_004;
pub(crate) const SELLERHUB_DNS_PARENT_GATE_MIGRATION_OWNER: &str =
    "active-workspace/spaceship-sellerhub-dns-parent-gate";
pub(crate) const SELLERHUB_DNS_PARENT_GATE_MIGRATION_SQL: &str =
    include_str!("spaceship_sellerhub_dns_parent_gate.sql");

// ADR-0033: Zone binding succession evolves through a forward migration; listing_provider_binding.sql stays immutable.
pub(crate) const ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_ID: i64 = 202_612_060_001;
pub(crate) const ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_OWNER: &str =
    "active-workspace/zone-provider-binding-succession";
pub(crate) const ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_SQL: &str =
    include_str!("zone_provider_binding_succession.sql");

pub(crate) const ATOM_STANDARD_LISTING_APPROVAL_MIGRATION_ID: i64 = 202_612_060_002;
pub(crate) const ATOM_STANDARD_LISTING_APPROVAL_MIGRATION_OWNER: &str =
    "active-workspace/atom-standard-listing-approval";
pub(crate) const ATOM_STANDARD_LISTING_APPROVAL_MIGRATION_SQL: &str =
    include_str!("atom_standard_listing_approval.sql");

pub(crate) const SEDO_LISTING_WRITE_APPROVAL_MIGRATION_ID: i64 = 202_612_060_003;
pub(crate) const SEDO_LISTING_WRITE_APPROVAL_MIGRATION_OWNER: &str =
    "active-workspace/sedo-listing-write-approval";
pub(crate) const SEDO_LISTING_WRITE_APPROVAL_MIGRATION_SQL: &str =
    include_str!("sedo_listing_write_approval.sql");

pub(crate) const SEDO_LISTING_WRITE_REJECTION_MIGRATION_ID: i64 = 202_612_070_001;
pub(crate) const SEDO_LISTING_WRITE_REJECTION_MIGRATION_OWNER: &str =
    "active-workspace/sedo-listing-write-rejection";
pub(crate) const SEDO_LISTING_WRITE_REJECTION_MIGRATION_SQL: &str =
    include_str!("sedo_listing_write_rejection.sql");

pub(crate) const SELLERHUB_BIN_PRICE_REJECTION_MIGRATION_ID: i64 = 202_612_070_002;
pub(crate) const SELLERHUB_BIN_PRICE_REJECTION_MIGRATION_OWNER: &str =
    "active-workspace/spaceship-sellerhub-bin-rejection";
pub(crate) const SELLERHUB_BIN_PRICE_REJECTION_MIGRATION_SQL: &str =
    include_str!("spaceship_sellerhub_bin_rejection.sql");

pub(crate) const SELLERHUB_BIN_PRICE_READ_FAILED_TERMINAL_MIGRATION_ID: i64 = 202_612_080_001;
pub(crate) const SELLERHUB_BIN_PRICE_READ_FAILED_TERMINAL_MIGRATION_OWNER: &str =
    "active-workspace/spaceship-sellerhub-bin-read-failed-terminal";
pub(crate) const SELLERHUB_BIN_PRICE_READ_FAILED_TERMINAL_MIGRATION_SQL: &str =
    include_str!("spaceship_sellerhub_bin_read_failed_terminal.sql");

pub(crate) const CLOUDFLARE_SHARED_ACCOUNT_MIGRATION_ID: i64 = 202_612_090_001;
pub(crate) const CLOUDFLARE_SHARED_ACCOUNT_MIGRATION_OWNER: &str =
    "active-workspace/cloudflare-shared-account";
pub(crate) const CLOUDFLARE_SHARED_ACCOUNT_MIGRATION_SQL: &str =
    include_str!("cloudflare_shared_account.sql");

pub(crate) const SELLERHUB_BIN_IMMEDIATE_PROJECTION_MIGRATION_ID: i64 = 202_612_100_001;
pub(crate) const SELLERHUB_BIN_IMMEDIATE_PROJECTION_MIGRATION_OWNER: &str =
    "active-workspace/spaceship-sellerhub-bin-immediate-projection";
pub(crate) const SELLERHUB_BIN_IMMEDIATE_PROJECTION_MIGRATION_SQL: &str =
    include_str!("spaceship_sellerhub_bin_immediate_projection.sql");

pub(crate) const SELLERHUB_CREATE_IMMEDIATE_PROJECTION_MIGRATION_ID: i64 = 202_612_100_002;
pub(crate) const SELLERHUB_CREATE_IMMEDIATE_PROJECTION_MIGRATION_OWNER: &str =
    "active-workspace/spaceship-sellerhub-create-immediate-projection";
pub(crate) const SELLERHUB_CREATE_IMMEDIATE_PROJECTION_MIGRATION_SQL: &str =
    include_str!("spaceship_sellerhub_create_immediate_projection.sql");
