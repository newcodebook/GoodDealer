DROP TRIGGER sellerhub_bin_price_terminal_guard;

CREATE TRIGGER sellerhub_bin_price_terminal_guard BEFORE UPDATE OF status ON operation_attempts
WHEN OLD.status!=NEW.status AND NEW.status!='running'
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sellerhub_bin_price')
 AND NOT EXISTS(
  SELECT 1 FROM workspace_device_audit_outbox d
  JOIN afternic_listing_item_authorizations i ON i.workspace_id=d.workspace_id AND i.operation_id=NEW.operation_id
    AND i.item_id=NEW.item_id AND i.attempt_number=NEW.attempt_number
  WHERE d.workspace_id=NEW.workspace_id AND json_extract(d.envelope_json,'$.targetType')='sellerhub_bin_price_attempt'
   AND json_extract(d.envelope_json,'$.payloadRedacted.action')='set_bin_price'
   AND json_extract(d.envelope_json,'$.payloadRedacted.attemptId')=i.attempt_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=i.operation_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=i.item_id
   AND ((OLD.status='queued' AND NEW.status='failed_final'
      AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='preflight_refused'
      AND json_extract(d.envelope_json,'$.payloadRedacted.reason')=NEW.error_code)
    OR (OLD.status='running' AND NEW.status='succeeded'
      AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='reconciled'
      AND json_extract(d.envelope_json,'$.payloadRedacted.outcome')='matched'
      AND EXISTS(SELECT 1 FROM device_execution_fact_outbox f
        WHERE f.workspace_id=i.workspace_id AND f.attempt_id=i.attempt_id
         AND f.execution_fact_id=json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactId')
         AND f.envelope_digest=json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactDigest')
         AND f.source_device_id=json_extract(d.envelope_json,'$.payloadRedacted.originalSourceDeviceId')
         AND f.active_lease_epoch=json_extract(d.envelope_json,'$.payloadRedacted.originalActiveLeaseEpoch')))
    OR (OLD.status='running' AND NEW.status='failed_final'
      AND NEW.error_code IN ('provider_rejected','reconciliation_expired')
      AND NEW.completed_at IS NOT NULL
      AND NEW.retry_after IS NULL
      AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='reconciled'
      AND ((json_extract(d.envelope_json,'$.payloadRedacted.outcome')='different'
            AND json_extract(d.envelope_json,'$.payloadRedacted.reason')='postcondition_pending')
        OR (json_extract(d.envelope_json,'$.payloadRedacted.outcome')='read_failed'
            AND json_extract(d.envelope_json,'$.payloadRedacted.reason')='read_failed'))
      AND EXISTS(SELECT 1 FROM device_execution_fact_outbox f
        WHERE f.workspace_id=i.workspace_id AND f.attempt_id=i.attempt_id
         AND f.execution_fact_id=json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactId')
         AND f.envelope_digest=json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactDigest')
         AND f.source_device_id=json_extract(d.envelope_json,'$.payloadRedacted.originalSourceDeviceId')
         AND f.active_lease_epoch=json_extract(d.envelope_json,'$.payloadRedacted.originalActiveLeaseEpoch')))))
BEGIN SELECT RAISE(ABORT,'SellerHub terminal attempt requires exact signed observation'); END;
