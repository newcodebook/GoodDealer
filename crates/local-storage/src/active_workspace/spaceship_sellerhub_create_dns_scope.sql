-- A fixed-price SellerHub creation can have an approved marketplace operation
-- whose dispatch is held until the user approves the exact Cloudflare TXT scope.
-- The gate is separate from operation_plans so the original plan CHECK and its
-- approval transition remain unchanged. The business read surface exposes the
-- held state as `awaiting_dns_scope` while this row exists.
CREATE TABLE sellerhub_create_dns_scope_gates (
    workspace_id TEXT NOT NULL,
    parent_plan_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id, parent_plan_id),
    FOREIGN KEY(workspace_id, parent_plan_id)
        REFERENCES operation_plans(workspace_id, plan_id) ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER sellerhub_create_dns_scope_gate_scope
BEFORE INSERT ON sellerhub_create_dns_scope_gates
WHEN NOT EXISTS (
    SELECT 1 FROM operation_plans
    WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.parent_plan_id
      AND operation_kind='sellerhub_create_listing' AND phase='approved'
      AND approved_at IS NOT NULL
)
BEGIN
    SELECT RAISE(ABORT,'SellerHub DNS scope gate requires an approved creation plan');
END;

CREATE TRIGGER sellerhub_create_dns_scope_gate_identity
BEFORE UPDATE ON sellerhub_create_dns_scope_gates
BEGIN
    SELECT RAISE(ABORT,'SellerHub DNS scope gate is immutable');
END;
