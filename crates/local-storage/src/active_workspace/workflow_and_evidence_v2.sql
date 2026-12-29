-- ADR-0036 Unified Workflow Engine, Causal DAG Steps, Manual Tasks & Execution Evidence v2.
-- Replaces the 9 per-platform write state machines and `afternic_listing_approvals` reuse while
-- keeping OpenBao execution evidence stream guarantees and `device_handoff_barriers` fences intact.

ALTER TABLE device_handoff_barriers ADD COLUMN source_device_id TEXT;
ALTER TABLE device_handoff_barriers ADD COLUMN frozen_unresolved_count INTEGER NOT NULL DEFAULT 0
  CHECK (frozen_unresolved_count >= 0);

CREATE TABLE execution_evidence_stream_heads (
    workspace_id TEXT NOT NULL,
    source_device_id TEXT NOT NULL,
    active_lease_epoch INTEGER NOT NULL CHECK (active_lease_epoch BETWEEN 1 AND 9007199254740991),
    stream TEXT NOT NULL CHECK (stream IN ('device_audit', 'execution_fact')),
    source_installation_digest TEXT NOT NULL CHECK (length(source_installation_digest) = 43),
    last_sequence INTEGER NOT NULL CHECK (last_sequence BETWEEN 0 AND 9007199254740991),
    rolling_digest TEXT NOT NULL CHECK (length(rolling_digest) = 43),
    audit_head_hash TEXT CHECK (audit_head_hash IS NULL OR length(audit_head_hash) = 43),
    producer_state TEXT NOT NULL CHECK (producer_state IN ('open', 'frozen', 'sealed')),
    admission_generation INTEGER NOT NULL DEFAULT 0 CHECK (admission_generation BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (workspace_id, source_device_id, active_lease_epoch, stream),
    CHECK ((stream = 'device_audit') = (audit_head_hash IS NOT NULL))
) STRICT;

CREATE TABLE workspace_device_audit_outbox (
    workspace_id TEXT NOT NULL,
    source_device_id TEXT NOT NULL,
    active_lease_epoch INTEGER NOT NULL,
    audit_sequence INTEGER NOT NULL CHECK (audit_sequence BETWEEN 1 AND 9007199254740991),
    audit_event_id TEXT NOT NULL,
    source_installation_digest TEXT NOT NULL CHECK (length(source_installation_digest) = 43),
    chain_id TEXT NOT NULL CHECK (length(chain_id) = 43),
    previous_hash TEXT NOT NULL CHECK (length(previous_hash) = 43),
    event_hash TEXT NOT NULL CHECK (length(event_hash) = 43),
    envelope_json TEXT NOT NULL CHECK (
      json_valid(envelope_json)
      AND json_type(envelope_json) = 'object'
      AND length(CAST(envelope_json AS BLOB)) <= 32768
    ),
    canonical_envelope BLOB NOT NULL CHECK (length(canonical_envelope) BETWEEN 1 AND 65536),
    envelope_digest TEXT NOT NULL CHECK (length(envelope_digest) = 43),
    PRIMARY KEY (workspace_id, source_device_id, active_lease_epoch, audit_sequence),
    UNIQUE (workspace_id, audit_event_id),
    CHECK (COALESCE(
      json_extract(envelope_json, '$.auditEventId') = audit_event_id
      AND json_extract(envelope_json, '$.auditSequence') = audit_sequence
      AND json_extract(envelope_json, '$.workspaceId') = workspace_id
      AND json_extract(envelope_json, '$.sourceDeviceId') = source_device_id
      AND json_extract(envelope_json, '$.activeLeaseEpoch') = active_lease_epoch
      AND json_extract(envelope_json, '$.eventHash') = event_hash,
      0
    ))
) STRICT;

CREATE TABLE execution_evidence_receipts (
    workspace_id TEXT NOT NULL,
    source_device_id TEXT NOT NULL,
    active_lease_epoch INTEGER NOT NULL CHECK (active_lease_epoch BETWEEN 1 AND 9007199254740991),
    stream TEXT NOT NULL CHECK (stream IN ('device_audit', 'execution_fact')),
    sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
    event_id TEXT NOT NULL,
    envelope_digest TEXT NOT NULL CHECK (length(envelope_digest) = 43),
    outcome TEXT NOT NULL CHECK (outcome IN ('accepted', 'quarantined')),
    receipt_json TEXT NOT NULL CHECK (json_valid(receipt_json) AND length(CAST(receipt_json AS BLOB)) <= 4096),
    PRIMARY KEY (workspace_id, source_device_id, active_lease_epoch, stream, sequence),
    CHECK (COALESCE(
      json_extract(receipt_json, '$.workspaceId') = workspace_id
      AND json_extract(receipt_json, '$.sourceDeviceId') = source_device_id
      AND json_extract(receipt_json, '$.activeLeaseEpoch') = active_lease_epoch
      AND json_extract(receipt_json, '$.stream') = stream
      AND json_extract(receipt_json, '$.sequence') = sequence
      AND json_extract(receipt_json, '$.eventId') = event_id
      AND json_extract(receipt_json, '$.envelopeDigest') = envelope_digest
      AND json_extract(receipt_json, '$.outcome') = outcome,
      0
    ))
) STRICT;

ALTER TABLE operation_plans ADD COLUMN intent_kind TEXT CHECK (
  intent_kind IS NULL OR intent_kind IN (
    'publish_listings',
    'reprice_listings',
    'update_listing_terms',
    'delist_listings',
    'reactivate_ownership_review',
    'switch_dns_provider'
  )
);
ALTER TABLE operation_plans ADD COLUMN primary_platform TEXT;
ALTER TABLE operation_plans ADD COLUMN workflow_risk_level TEXT
  CHECK (workflow_risk_level IS NULL OR workflow_risk_level IN ('low', 'medium', 'high'));
ALTER TABLE operation_plans ADD COLUMN required_capabilities_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(required_capabilities_json) AND json_type(required_capabilities_json) = 'array' AND length(CAST(required_capabilities_json AS BLOB)) <= 4096);
ALTER TABLE operation_plans ADD COLUMN high_risk_acknowledged INTEGER NOT NULL DEFAULT 0
  CHECK (high_risk_acknowledged IN (0, 1));

ALTER TABLE operation_attempts ADD COLUMN power_epoch INTEGER
  CHECK (power_epoch IS NULL OR power_epoch BETWEEN 0 AND 9007199254740991);
ALTER TABLE operation_attempts ADD COLUMN next_retry_at TEXT;
ALTER TABLE operation_attempts ADD COLUMN preflight_observation_digest TEXT
  CHECK (preflight_observation_digest IS NULL OR length(preflight_observation_digest) = 43);
ALTER TABLE operation_attempts ADD COLUMN reconcile_outcome TEXT
  CHECK (reconcile_outcome IS NULL OR reconcile_outcome IN (
    'matched', 'pending', 'verification_pending', 'absent',
    'different', 'rejected', 'conflict', 'read_failed'
  ));
ALTER TABLE operation_attempts ADD COLUMN reconcile_reason TEXT
  CHECK (reconcile_reason IS NULL OR reconcile_reason IN (
    'postcondition_pending', 'ownership_verifying', 'provider_rejected',
    'precondition_changed', 'connection_changed', 'provider_state_blocked',
    'still_present', 'read_failed'
  ));
ALTER TABLE operation_attempts ADD COLUMN original_execution_fact_id TEXT;
ALTER TABLE operation_attempts ADD COLUMN original_execution_fact_digest TEXT
  CHECK (original_execution_fact_digest IS NULL OR length(original_execution_fact_digest) = 43);

CREATE TABLE workflow_step_reconciliations (
    workspace_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number = 1),
    sequence INTEGER NOT NULL CHECK (sequence >= 1),
    effective_status TEXT NOT NULL CHECK (
      effective_status IN ('waiting_remote', 'outcome_unknown', 'succeeded', 'failed_final')
    ),
    reconcile_outcome TEXT CHECK (
      reconcile_outcome IS NULL OR reconcile_outcome IN (
        'matched', 'pending', 'verification_pending', 'absent',
        'different', 'rejected', 'conflict', 'read_failed'
      )
    ),
    reconcile_reason TEXT CHECK (
      reconcile_reason IS NULL OR reconcile_reason IN (
        'postcondition_pending', 'ownership_verifying', 'provider_rejected',
        'precondition_changed', 'connection_changed', 'provider_state_blocked',
        'still_present', 'read_failed'
      )
    ),
    next_retry_at TEXT,
    observed_at TEXT NOT NULL,
    audit_event_id TEXT,
    evidence_digest TEXT,
    runtime_output_json TEXT CHECK (
      runtime_output_json IS NULL OR (json_valid(runtime_output_json) AND length(CAST(runtime_output_json AS BLOB)) <= 1048576)
    ),
    PRIMARY KEY (workspace_id, operation_id, item_id, sequence),
    FOREIGN KEY (workspace_id, operation_id, item_id, attempt_number)
      REFERENCES operation_attempts(workspace_id, operation_id, item_id, attempt_number)
      ON DELETE CASCADE
) STRICT;

CREATE TRIGGER workflow_step_reconciliations_require_unknown_attempt
BEFORE INSERT ON workflow_step_reconciliations
WHEN NOT EXISTS (
  SELECT 1 FROM operation_attempts a
  WHERE a.workspace_id = NEW.workspace_id
    AND a.operation_id = NEW.operation_id
    AND a.item_id = NEW.item_id
    AND a.attempt_number = NEW.attempt_number
    AND a.status = 'outcome_unknown'
) OR NEW.sequence != (
  SELECT coalesce(max(r.sequence), 0) + 1
  FROM workflow_step_reconciliations r
  WHERE r.workspace_id = NEW.workspace_id
    AND r.operation_id = NEW.operation_id
    AND r.item_id = NEW.item_id
)
BEGIN
  SELECT RAISE(ABORT, 'workflow reconciliation requires contiguous sequence on outcome_unknown attempt');
END;

CREATE TRIGGER workflow_step_reconciliations_no_update
BEFORE UPDATE ON workflow_step_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'workflow step reconciliations are append-only');
END;

CREATE TRIGGER workflow_step_reconciliations_no_delete
BEFORE DELETE ON workflow_step_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'workflow step reconciliations are append-only');
END;

CREATE VIEW workflow_effective_attempts AS
SELECT
    a.workspace_id,
    a.operation_id,
    a.plan_id,
    a.item_id,
    a.attempt_number,
    coalesce(r.effective_status, a.status) AS effective_status,
    a.status AS raw_attempt_status,
    coalesce(r.next_retry_at, a.next_retry_at) AS effective_next_retry_at,
    coalesce(r.reconcile_outcome, a.reconcile_outcome) AS effective_reconcile_outcome,
    coalesce(r.reconcile_reason, a.reconcile_reason) AS effective_reconcile_reason,
    coalesce(r.observed_at, a.completed_at, a.started_at) AS effective_updated_at,
    a.request_digest,
    a.started_at,
    a.completed_at,
    a.provider_request_id,
    a.error_code,
    a.retry_after,
    a.power_epoch,
    a.preflight_observation_digest,
    a.original_execution_fact_id,
    a.original_execution_fact_digest
FROM operation_attempts a
LEFT JOIN workflow_step_reconciliations r
  ON r.workspace_id = a.workspace_id
 AND r.operation_id = a.operation_id
 AND r.item_id = a.item_id
 AND r.sequence = (
   SELECT max(prev.sequence)
   FROM workflow_step_reconciliations prev
   WHERE prev.workspace_id = a.workspace_id
     AND prev.operation_id = a.operation_id
     AND prev.item_id = a.item_id
 );

CREATE TABLE operation_plan_steps (
    workspace_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    depends_on_step_id TEXT,
    ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 99999),
    entity_id TEXT NOT NULL,
    connection_id TEXT,
    credential_generation INTEGER CHECK (credential_generation IS NULL OR credential_generation BETWEEN 1 AND 9007199254740991),
    platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 64),
    capability TEXT NOT NULL CHECK (length(capability) BETWEEN 1 AND 80),
    action_kind TEXT CHECK (action_kind IS NULL OR action_kind IN (
      'create_listing',
      'reprice_listing',
      'update_terms',
      'delist_listing',
      'reactivate_ownership_review',
      'dns_zone_provision',
      'dns_record_import',
      'dns_verification_txt_publish',
      'dns_zone_delete',
      'registrar_nameserver_update'
    )),
    step_kind TEXT NOT NULL CHECK (step_kind IN (
      'dns_zone_provision',
      'dns_record_import',
      'registrar_nameserver_update',
      'dns_verification_txt_publish',
      'marketplace_listing_create',
      'marketplace_listing_reprice',
      'marketplace_listing_terms_update',
      'marketplace_listing_delist',
      'marketplace_ownership_review_reactivate',
      'dns_zone_reconcile_and_succeed',
      'manual_task'
    )),
    mode TEXT NOT NULL CHECK (mode IN ('automatic', 'manual_fallback', 'blocked')),
    blocked_reason TEXT,
    manual_instruction_summary TEXT,
    target_digest TEXT NOT NULL CHECK (length(target_digest) = 43),
    terms_digest TEXT NOT NULL CHECK (length(terms_digest) = 43),
    parent_terms_digest TEXT CHECK (parent_terms_digest IS NULL OR length(parent_terms_digest) = 43),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND json_type(payload_json) = 'object' AND length(CAST(payload_json AS BLOB)) <= 1048576),
    old_nameservers_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(old_nameservers_json) AND json_type(old_nameservers_json) = 'array' AND length(CAST(old_nameservers_json AS BLOB)) <= 4096),
    new_nameservers_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(new_nameservers_json) AND json_type(new_nameservers_json) = 'array' AND length(CAST(new_nameservers_json AS BLOB)) <= 4096),
    migrated_record_count INTEGER NOT NULL DEFAULT 0 CHECK (migrated_record_count >= 0),
    unmigrated_record_count INTEGER NOT NULL DEFAULT 0 CHECK (unmigrated_record_count >= 0),
    source_observation_missing INTEGER NOT NULL DEFAULT 0 CHECK (source_observation_missing IN (0, 1)),
    unmigrated_record_warning TEXT,
    PRIMARY KEY (workspace_id, plan_id, item_id),
    UNIQUE (workspace_id, plan_id, step_id),
    UNIQUE (workspace_id, plan_id, ordinal),
    FOREIGN KEY (workspace_id, plan_id, item_id)
      REFERENCES operation_plan_items(workspace_id, plan_id, item_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT,
    CHECK (depends_on_step_id IS NULL OR depends_on_step_id != step_id),
    CHECK ((depends_on_step_id IS NULL) = (parent_terms_digest IS NULL)),
    CHECK ((mode = 'automatic' AND step_kind != 'dns_zone_reconcile_and_succeed') = (action_kind IS NOT NULL))
) STRICT;

CREATE TRIGGER operation_plan_steps_parent_in_plan
BEFORE INSERT ON operation_plan_steps
WHEN NEW.depends_on_step_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM operation_plan_steps parent
  WHERE parent.workspace_id = NEW.workspace_id
    AND parent.plan_id = NEW.plan_id
    AND parent.step_id = NEW.depends_on_step_id
    AND parent.terms_digest = NEW.parent_terms_digest
)
BEGIN
  SELECT RAISE(ABORT, 'operation plan step dependency must precede it in the same plan with matching terms');
END;

CREATE TRIGGER operation_plan_steps_no_update_after_approval
BEFORE UPDATE ON operation_plan_steps
WHEN EXISTS (
  SELECT 1 FROM operation_plans
  WHERE workspace_id = OLD.workspace_id AND plan_id = OLD.plan_id
    AND phase IN ('approved', 'executing', 'completed')
)
BEGIN
  SELECT RAISE(ABORT, 'approved operation plan steps are immutable');
END;

CREATE TRIGGER operation_plan_steps_no_insert_after_approval
BEFORE INSERT ON operation_plan_steps
WHEN EXISTS (
  SELECT 1 FROM operation_plans
  WHERE workspace_id = NEW.workspace_id AND plan_id = NEW.plan_id
    AND phase IN ('approved', 'executing', 'completed')
)
BEGIN
  SELECT RAISE(ABORT, 'approved operation plan steps are immutable');
END;

CREATE TRIGGER operation_plan_steps_no_delete_after_approval
BEFORE DELETE ON operation_plan_steps
WHEN EXISTS (
  SELECT 1 FROM operation_plans
  WHERE workspace_id = OLD.workspace_id AND plan_id = OLD.plan_id
    AND phase IN ('approved', 'executing', 'completed')
)
BEGIN
  SELECT RAISE(ABORT, 'approved operation plan steps are immutable');
END;

CREATE TRIGGER operation_plans_freeze_v2_approved_fields
BEFORE UPDATE ON operation_plans
WHEN OLD.phase IN ('approved', 'executing', 'completed') AND (
  NEW.intent_kind IS NOT OLD.intent_kind
  OR NEW.primary_platform IS NOT OLD.primary_platform
  OR NEW.workflow_risk_level IS NOT OLD.workflow_risk_level
  OR NEW.required_capabilities_json IS NOT OLD.required_capabilities_json
  OR NEW.high_risk_acknowledged IS NOT OLD.high_risk_acknowledged
)
BEGIN
  SELECT RAISE(ABORT, 'approved operation plan v2 metadata is immutable');
END;

CREATE TABLE provider_action_approvals (
    workspace_id TEXT NOT NULL,
    approved_operation_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    intent_kind TEXT NOT NULL,
    primary_platform TEXT NOT NULL,
    required_capabilities_json TEXT NOT NULL CHECK (
      json_valid(required_capabilities_json)
      AND json_type(required_capabilities_json) = 'array'
      AND length(CAST(required_capabilities_json AS BLOB)) <= 4096
    ),
    plan_hash TEXT NOT NULL CHECK (length(plan_hash) = 43),
    target_count INTEGER NOT NULL CHECK (target_count BETWEEN 1 AND 1000),
    target_set_digest TEXT NOT NULL CHECK (length(target_set_digest) = 43),
    source_device_id TEXT NOT NULL,
    active_lease_epoch INTEGER NOT NULL CHECK (active_lease_epoch BETWEEN 1 AND 9007199254740991),
    credential_epoch INTEGER NOT NULL CHECK (credential_epoch BETWEEN 1 AND 9007199254740991),
    signing_key_id TEXT NOT NULL,
    signing_key_version INTEGER NOT NULL CHECK (signing_key_version BETWEEN 1 AND 9007199254740991),
    source_installation_digest TEXT NOT NULL CHECK (length(source_installation_digest) = 43),
    approved_at TEXT NOT NULL,
    audit_event_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, approved_operation_id),
    UNIQUE (workspace_id, operation_id),
    UNIQUE (workspace_id, plan_id),
    FOREIGN KEY (workspace_id, operation_id)
      REFERENCES operations(workspace_id, operation_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, plan_id)
      REFERENCES operation_plans(workspace_id, plan_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, audit_event_id)
      REFERENCES workspace_device_audit_outbox(workspace_id, audit_event_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE provider_action_item_authorizations (
    workspace_id TEXT NOT NULL,
    approved_operation_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    attempt_number INTEGER NOT NULL CHECK (attempt_number = 1),
    attempt_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    capability TEXT NOT NULL,
    action_kind TEXT NOT NULL,
    connection_digest TEXT NOT NULL CHECK (length(connection_digest) = 43),
    target_digest TEXT NOT NULL CHECK (length(target_digest) = 43),
    terms_digest TEXT NOT NULL CHECK (length(terms_digest) = 43),
    parent_item_id TEXT,
    parent_terms_digest TEXT CHECK (parent_terms_digest IS NULL OR length(parent_terms_digest) = 43),
    envelope_json TEXT NOT NULL CHECK (
      json_valid(envelope_json)
      AND json_type(envelope_json) = 'object'
      AND length(CAST(envelope_json AS BLOB)) <= 6144
    ),
    envelope_digest TEXT NOT NULL CHECK (length(envelope_digest) = 43),
    PRIMARY KEY (workspace_id, operation_id, item_id, attempt_number),
    UNIQUE (workspace_id, attempt_id),
    FOREIGN KEY (workspace_id, approved_operation_id)
      REFERENCES provider_action_approvals(workspace_id, approved_operation_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, operation_id, plan_id, item_id, attempt_number)
      REFERENCES operation_attempts(workspace_id, operation_id, plan_id, item_id, attempt_number) ON DELETE RESTRICT,
    CHECK ((parent_item_id IS NULL) = (parent_terms_digest IS NULL)),
    CHECK (COALESCE(
      json_extract(envelope_json, '$.schemaVersion') = 2
      AND json_extract(envelope_json, '$.typ') = 'gd.provider-action-approval.v2'
      AND json_extract(envelope_json, '$.aud') = 'gooddealer-cloud/execution-evidence'
      AND json_extract(envelope_json, '$.approvedOperationId') = approved_operation_id
      AND json_extract(envelope_json, '$.operationId') = operation_id
      AND json_extract(envelope_json, '$.planId') = plan_id
      AND json_extract(envelope_json, '$.operationItemId') = item_id
      AND json_extract(envelope_json, '$.platform') = platform
      AND json_extract(envelope_json, '$.capability') = capability
      AND json_extract(envelope_json, '$.actionKind') = action_kind
      AND json_extract(envelope_json, '$.connectionDigest') = connection_digest
      AND json_extract(envelope_json, '$.targetDigest') = target_digest
      AND json_extract(envelope_json, '$.termsDigest') = terms_digest,
      0
    ))
) STRICT;

CREATE TABLE device_execution_fact_outbox (
    workspace_id TEXT NOT NULL,
    source_device_id TEXT NOT NULL,
    active_lease_epoch INTEGER NOT NULL,
    execution_fact_sequence INTEGER NOT NULL CHECK (execution_fact_sequence BETWEEN 1 AND 9007199254740991),
    execution_fact_id TEXT NOT NULL,
    source_installation_digest TEXT NOT NULL CHECK (length(source_installation_digest) = 43),
    operation_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    attempt_number INTEGER NOT NULL CHECK (attempt_number = 1),
    attempt_id TEXT NOT NULL,
    audit_event_id TEXT NOT NULL,
    envelope_json TEXT NOT NULL CHECK (
      json_valid(envelope_json)
      AND json_type(envelope_json) = 'object'
      AND length(CAST(envelope_json AS BLOB)) <= 32768
    ),
    canonical_envelope BLOB NOT NULL CHECK (length(canonical_envelope) BETWEEN 1 AND 65536),
    envelope_digest TEXT NOT NULL CHECK (length(envelope_digest) = 43),
    PRIMARY KEY (workspace_id, source_device_id, active_lease_epoch, execution_fact_sequence),
    UNIQUE (workspace_id, execution_fact_id),
    UNIQUE (workspace_id, operation_id, item_id, attempt_number),
    FOREIGN KEY (workspace_id, attempt_id)
      REFERENCES provider_action_item_authorizations(workspace_id, attempt_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, audit_event_id)
      REFERENCES workspace_device_audit_outbox(workspace_id, audit_event_id) ON DELETE RESTRICT,
    CHECK (COALESCE(
      json_extract(envelope_json, '$.executionFactId') = execution_fact_id
      AND json_extract(envelope_json, '$.executionFactSequence') = execution_fact_sequence
      AND json_extract(envelope_json, '$.workspaceId') = workspace_id
      AND json_extract(envelope_json, '$.sourceDeviceId') = source_device_id
      AND json_extract(envelope_json, '$.activeLeaseEpoch') = active_lease_epoch
      AND json_extract(envelope_json, '$.attemptId') = attempt_id
      AND json_extract(envelope_json, '$.auditEventRef') = audit_event_id,
      0
    ))
) STRICT;

CREATE TABLE manual_tasks (
    workspace_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 64),
    connection_id TEXT,
    task_kind TEXT NOT NULL CHECK (task_kind IN ('dns_verification_txt', 'nameserver_switch', 'registrar_action')),
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'cancelled')),
    instruction_summary TEXT NOT NULL CHECK (length(instruction_summary) BETWEEN 1 AND 500),
    target_nameservers_json TEXT NOT NULL DEFAULT '[]' CHECK (
      json_valid(target_nameservers_json)
      AND json_type(target_nameservers_json) = 'array'
      AND length(CAST(target_nameservers_json AS BLOB)) <= 4096
    ),
    verification_record_json TEXT CHECK (
      verification_record_json IS NULL
      OR (json_valid(verification_record_json) AND json_type(verification_record_json) = 'object' AND length(CAST(verification_record_json AS BLOB)) <= 16384)
    ),
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    PRIMARY KEY (workspace_id, task_id),
    UNIQUE (workspace_id, operation_id, item_id),
    FOREIGN KEY (workspace_id, operation_id, plan_id)
      REFERENCES operations(workspace_id, operation_id, plan_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, plan_id, item_id)
      REFERENCES operation_plan_steps(workspace_id, plan_id, item_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE CASCADE,
    CHECK ((status = 'open') = (resolved_at IS NULL))
) STRICT;

CREATE INDEX manual_tasks_open ON manual_tasks(workspace_id, status, created_at, task_id);

-- Evidence head, outbox, receipt & handoff-barrier enforcement triggers
CREATE TRIGGER execution_evidence_head_identity
BEFORE UPDATE ON execution_evidence_stream_heads
WHEN NEW.workspace_id IS NOT OLD.workspace_id
  OR NEW.source_device_id IS NOT OLD.source_device_id
  OR NEW.active_lease_epoch IS NOT OLD.active_lease_epoch
  OR NEW.stream IS NOT OLD.stream
  OR NEW.source_installation_digest IS NOT OLD.source_installation_digest
  OR NEW.last_sequence < OLD.last_sequence
  OR NEW.last_sequence > OLD.last_sequence + 1
  OR (OLD.producer_state = 'sealed' AND NEW.producer_state != 'sealed')
BEGIN
  SELECT RAISE(ABORT, 'execution evidence head cannot change identity or rewind');
END;

CREATE TRIGGER execution_evidence_admission_generation
BEFORE UPDATE ON execution_evidence_stream_heads
WHEN NEW.admission_generation < OLD.admission_generation
  OR NEW.admission_generation > OLD.admission_generation + 1
  OR (OLD.producer_state = 'frozen' AND NEW.producer_state = 'open' AND NEW.admission_generation != OLD.admission_generation + 1)
BEGIN
  SELECT RAISE(ABORT, 'execution evidence admission cannot reuse a frozen read');
END;

CREATE TRIGGER execution_evidence_head_no_delete
BEFORE DELETE ON execution_evidence_stream_heads
BEGIN
  SELECT RAISE(ABORT, 'execution evidence head is retained');
END;

CREATE TRIGGER execution_evidence_head_barrier_insert
BEFORE INSERT ON execution_evidence_stream_heads
WHEN EXISTS (SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'handoff closes execution evidence producer creation');
END;

CREATE TRIGGER execution_evidence_head_barrier_update
BEFORE UPDATE ON execution_evidence_stream_heads
WHEN NEW.producer_state = 'open'
  AND EXISTS (SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'handoff closes execution evidence producers');
END;

CREATE TRIGGER execution_evidence_audit_barrier
BEFORE INSERT ON workspace_device_audit_outbox
WHEN EXISTS (SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'handoff closes execution evidence audit append');
END;

CREATE TRIGGER execution_evidence_fact_barrier
BEFORE INSERT ON device_execution_fact_outbox
WHEN EXISTS (SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'handoff closes execution evidence fact append');
END;

CREATE TRIGGER execution_evidence_audit_append
BEFORE INSERT ON workspace_device_audit_outbox
WHEN NOT EXISTS (
  SELECT 1 FROM execution_evidence_stream_heads h
  WHERE h.workspace_id = NEW.workspace_id
    AND h.source_device_id = NEW.source_device_id
    AND h.active_lease_epoch = NEW.active_lease_epoch
    AND h.stream = 'device_audit'
    AND h.source_installation_digest = NEW.source_installation_digest
    AND h.producer_state = 'open'
    AND h.last_sequence + 1 = NEW.audit_sequence
    AND h.audit_head_hash = NEW.previous_hash
)
BEGIN
  SELECT RAISE(ABORT, 'device audit must append to the exact open source head');
END;

CREATE TRIGGER execution_evidence_fact_append
BEFORE INSERT ON device_execution_fact_outbox
WHEN NOT EXISTS (
  SELECT 1 FROM execution_evidence_stream_heads h
  WHERE h.workspace_id = NEW.workspace_id
    AND h.source_device_id = NEW.source_device_id
    AND h.active_lease_epoch = NEW.active_lease_epoch
    AND h.stream = 'execution_fact'
    AND h.source_installation_digest = NEW.source_installation_digest
    AND h.producer_state = 'open'
    AND h.last_sequence + 1 = NEW.execution_fact_sequence
) OR NOT EXISTS (
  SELECT 1 FROM provider_action_item_authorizations i
  WHERE i.workspace_id = NEW.workspace_id
    AND i.operation_id = NEW.operation_id
    AND i.item_id = NEW.item_id
    AND i.attempt_number = NEW.attempt_number
    AND i.attempt_id = NEW.attempt_id
)
BEGIN
  SELECT RAISE(ABORT, 'execution fact must append to open head for an exact authorized attempt');
END;

CREATE TRIGGER workspace_device_audit_outbox_no_update
BEFORE UPDATE ON workspace_device_audit_outbox
BEGIN
  SELECT RAISE(ABORT, 'workspace device audit outbox is immutable');
END;

CREATE TRIGGER workspace_device_audit_outbox_no_delete
BEFORE DELETE ON workspace_device_audit_outbox
BEGIN
  SELECT RAISE(ABORT, 'workspace device audit outbox is retained');
END;

CREATE TRIGGER device_execution_fact_outbox_no_update
BEFORE UPDATE ON device_execution_fact_outbox
BEGIN
  SELECT RAISE(ABORT, 'device execution fact outbox is immutable');
END;

CREATE TRIGGER device_execution_fact_outbox_no_delete
BEFORE DELETE ON device_execution_fact_outbox
BEGIN
  SELECT RAISE(ABORT, 'device execution fact outbox is retained');
END;

CREATE TRIGGER execution_evidence_receipt_exact_source
BEFORE INSERT ON execution_evidence_receipts
WHEN (
  NEW.stream = 'device_audit' AND NOT EXISTS (
    SELECT 1 FROM workspace_device_audit_outbox a
    WHERE a.workspace_id = NEW.workspace_id
      AND a.source_device_id = NEW.source_device_id
      AND a.active_lease_epoch = NEW.active_lease_epoch
      AND a.audit_sequence = NEW.sequence
      AND a.audit_event_id = NEW.event_id
      AND a.envelope_digest = NEW.envelope_digest
  )
) OR (
  NEW.stream = 'execution_fact' AND NOT EXISTS (
    SELECT 1 FROM device_execution_fact_outbox f
    WHERE f.workspace_id = NEW.workspace_id
      AND f.source_device_id = NEW.source_device_id
      AND f.active_lease_epoch = NEW.active_lease_epoch
      AND f.execution_fact_sequence = NEW.sequence
      AND f.execution_fact_id = NEW.event_id
      AND f.envelope_digest = NEW.envelope_digest
  )
)
BEGIN
  SELECT RAISE(ABORT, 'receipt must match its exact immutable source');
END;

CREATE TRIGGER execution_evidence_receipts_no_update
BEFORE UPDATE ON execution_evidence_receipts
BEGIN
  SELECT RAISE(ABORT, 'execution evidence receipt is immutable');
END;

CREATE TRIGGER execution_evidence_receipts_no_delete
BEFORE DELETE ON execution_evidence_receipts
BEGIN
  SELECT RAISE(ABORT, 'execution evidence receipt is retained');
END;
