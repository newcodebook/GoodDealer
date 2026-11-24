-- Permit a DNS child preview while the parent SellerHub creation is approved
-- and held by its durable DNS scope gate. The original trigger remains the
-- source for already-dispatched ownership verification attempts.
DROP TRIGGER sellerhub_dns_verification_target_scope;

CREATE TRIGGER sellerhub_dns_verification_target_scope
BEFORE INSERT ON sellerhub_dns_verification_targets
WHEN NEW.approval_authority_json IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM operation_plans p
        WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
            AND p.operation_kind='sellerhub_dns_verification' AND p.phase='awaiting_approval')
    OR NOT EXISTS(SELECT 1 FROM operation_attempts a JOIN operation_plans p USING(workspace_id,plan_id)
        WHERE a.workspace_id=NEW.workspace_id AND a.plan_id=NEW.parent_plan_id
            AND a.operation_id=NEW.parent_operation_id AND a.item_id=NEW.parent_item_id
            AND a.attempt_number=1
            AND (
                (a.status='waiting_remote' AND a.error_code='ownership_verifying')
                OR (a.status='queued' AND p.phase='approved' AND EXISTS(
                    SELECT 1 FROM sellerhub_create_dns_scope_gates gate
                    WHERE gate.workspace_id=p.workspace_id AND gate.parent_plan_id=p.plan_id
                ))
            )
            AND p.operation_kind='sellerhub_create_listing')
BEGIN
    SELECT RAISE(ABORT,'sellerhub DNS verification requires an original waiting listing');
END;
