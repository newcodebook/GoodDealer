DROP TRIGGER sedo_listing_write_result_edges;
DROP TRIGGER sedo_listing_write_refusal_guard;

CREATE TRIGGER sedo_listing_write_result_edges
BEFORE UPDATE OF status ON operation_attempts
WHEN OLD.status!=NEW.status
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sedo_listing_write')
 AND NOT ((OLD.status='queued' AND NEW.status IN ('running','failed_final'))
      OR (OLD.status='running' AND NEW.status IN ('waiting_remote','succeeded','failed_final'))
      OR (OLD.status='waiting_remote' AND NEW.status IN ('waiting_remote','succeeded')))
BEGIN SELECT RAISE(ABORT,'Sedo listing write cannot repeat a claimed write'); END;

CREATE TRIGGER sedo_listing_write_refusal_guard
BEFORE UPDATE OF status ON operation_attempts
WHEN OLD.status!=NEW.status AND NEW.status='failed_final'
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sedo_listing_write')
 AND NOT (
  (OLD.status='queued'
   AND NOT EXISTS(SELECT 1 FROM device_execution_fact_outbox f WHERE f.workspace_id=NEW.workspace_id
     AND f.operation_id=NEW.operation_id AND f.item_id=NEW.item_id AND f.attempt_number=OLD.attempt_number)
   AND EXISTS(SELECT 1 FROM workspace_device_audit_outbox d
    JOIN afternic_listing_item_authorizations i ON i.workspace_id=d.workspace_id AND i.operation_id=NEW.operation_id
      AND i.item_id=NEW.item_id AND i.attempt_number=NEW.attempt_number
    WHERE d.workspace_id=NEW.workspace_id AND json_extract(d.envelope_json,'$.targetType')='sedo_listing_write_attempt'
      AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='sedo'
      AND json_extract(d.envelope_json,'$.payloadRedacted.action')=json_extract(i.envelope_json,'$.action')
      AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='preflight_refused'
      AND json_extract(d.envelope_json,'$.payloadRedacted.attemptId')=i.attempt_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=i.operation_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=i.item_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
      AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
      AND json_extract(d.envelope_json,'$.payloadRedacted.reason')=NEW.error_code))
  OR
  (OLD.status='running'
   AND NEW.error_code='provider_rejected'
   AND NEW.completed_at IS NOT NULL
   AND NEW.retry_after IS NULL
   AND EXISTS(SELECT 1 FROM device_execution_fact_outbox f
    JOIN workspace_device_audit_outbox d ON d.workspace_id=f.workspace_id
    WHERE f.workspace_id=NEW.workspace_id AND f.operation_id=NEW.operation_id AND f.item_id=NEW.item_id
      AND f.attempt_number=NEW.attempt_number
      AND json_extract(f.envelope_json,'$.eventType')='sedo_listing_write_dispatch_claimed'
      AND json_extract(d.envelope_json,'$.targetType')='sedo_listing_write_attempt'
      AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='sedo'
      AND json_extract(d.envelope_json,'$.payloadRedacted.action')=json_extract(f.envelope_json,'$.payloadRedacted.action')
      AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='reconciled'
      AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=f.operation_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=f.item_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.attemptId')=f.attempt_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactId')=f.execution_fact_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactDigest')=f.envelope_digest
      AND json_extract(d.envelope_json,'$.payloadRedacted.originalSourceDeviceId')=f.source_device_id
      AND json_extract(d.envelope_json,'$.payloadRedacted.originalActiveLeaseEpoch')=f.active_lease_epoch
      AND json_extract(d.envelope_json,'$.payloadRedacted.outcome')='rejected'
      AND json_extract(d.envelope_json,'$.payloadRedacted.reason')='provider_rejected')))
BEGIN SELECT RAISE(ABORT,'Sedo listing write refusal requires signed preflight or rejection evidence'); END;
