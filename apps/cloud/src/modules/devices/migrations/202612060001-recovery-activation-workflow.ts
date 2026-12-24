import type { CloudMigration } from "../../../db/index";

/**
 * Pure-Cloud recovery without a held source Lease (ADR-0032 recovery_activation):
 * - Extends `device_switch_workflows` `mode` to permit `recovery` (`from_device_id` and
 *   `source_lease_epoch` both NULL) and relaxes `device_forced_intent_cancellations.source_lease_epoch`
 *   to NULL when cancelling a recovery intent before submission.
 * - Replaces `device_lease_allocation_reserved()` so login/refresh stays STANDBY (never auto-minting
 *   an Active Lease) when the workspace already has committed revisions (`server_revision > 0`) or an
 *   available checkpoint, preventing an empty replacement device from skipping bootstrap.
 * - Replaces `device_switch_source_epoch_guard()` so `purpose = 'recovery_activation', mode = 'recovery'`
 *   admits inserts only when no active Lease is held and workspace history exists under owner lookup.
 */
export const recoveryActivationWorkflowMigration: CloudMigration = {
  id: "202612060001-recovery-activation-workflow",
  owner: "devices",
  sql: `
DO $body$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.device_switch_workflows'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%mode%'
  LOOP
    EXECUTE format('ALTER TABLE public.device_switch_workflows DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $body$;

ALTER TABLE public.device_switch_workflows
  ADD CONSTRAINT device_switch_workflows_mode_check
  CHECK (mode IN ('normal', 'forced', 'recovery'));

ALTER TABLE public.device_forced_intent_cancellations
  ALTER COLUMN source_lease_epoch DROP NOT NULL;

CREATE FUNCTION public.device_workspace_has_history()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_account_id text;
  v_workspace_id text;
BEGIN
  IF CURRENT_USER <> 'gooddealer_cloud_owner' THEN
    RAISE EXCEPTION 'workspace history check runs only as the device owner' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.current_setting('gooddealer.capability_purpose', true) = 'devices_account' THEN
    v_account_id := identity_private.current_transaction_account(
      'devices_account'::identity_private.transaction_capability_purpose
    );
  ELSE
    v_account_id := pg_catalog.current_setting('gooddealer.account_id', true);
  END IF;
  v_workspace_id := pg_catalog.current_setting('gooddealer.workspace_id', true);
  IF v_account_id IS NULL OR v_account_id !~ '^[!-~]{1,160}$'
     OR v_workspace_id IS NULL OR v_workspace_id !~ '^[!-~]{1,160}$' THEN
    RAISE EXCEPTION 'workspace selector is unresolved' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.workspace_revisions AS r
     WHERE r.account_id = v_account_id
       AND r.workspace_id = v_workspace_id
       AND r.server_revision > 0
  ) OR EXISTS (
    SELECT 1
      FROM public.workspace_checkpoints AS c
     WHERE c.account_id = v_account_id
       AND c.workspace_id = v_workspace_id
       AND c.status = 'available'
       AND c.through_server_revision > 0
  );
END;
$function$;
ALTER FUNCTION public.device_workspace_has_history() OWNER TO gooddealer_cloud_owner;
REVOKE ALL PRIVILEGES ON FUNCTION public.device_workspace_has_history() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_workspace_has_history() TO gd_account_api, gooddealer_cloud_app;

CREATE OR REPLACE FUNCTION public.device_lease_allocation_reserved()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_account_id text;
BEGIN
  IF CURRENT_USER <> 'gooddealer_cloud_owner' THEN
    RAISE EXCEPTION 'device lease guard runs only as the device owner' USING ERRCODE = '42501';
  END IF;
  v_account_id := pg_catalog.current_setting('gooddealer.account_id', true);
  IF v_account_id IS NULL OR v_account_id !~ '^[!-~]{1,160}$' THEN
    RAISE EXCEPTION 'device account selector is unresolved' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
      SELECT 1 FROM public.device_switch_workflows AS w
       WHERE w.account_id = v_account_id
         AND w.status IN ('requested', 'draining', 'waiting_expiry', 'bootstrapping')
    )
    OR EXISTS (
      SELECT 1 FROM public.device_lease_epoch_allocations AS a
       WHERE a.account_id = v_account_id AND a.status = 'pending'
    )
    OR EXISTS (
      SELECT 1 FROM public.workspace_revisions AS r
       WHERE r.account_id = v_account_id AND r.server_revision > 0
    )
    OR EXISTS (
      SELECT 1 FROM public.workspace_checkpoints AS c
       WHERE c.account_id = v_account_id AND c.status = 'available'
         AND c.through_server_revision > 0
    );
END;
$function$;
ALTER FUNCTION public.device_lease_allocation_reserved() OWNER TO gooddealer_cloud_owner;
REVOKE ALL PRIVILEGES ON FUNCTION public.device_lease_allocation_reserved() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_lease_allocation_reserved() TO gooddealer_cloud_app;

CREATE OR REPLACE FUNCTION public.device_switch_source_epoch_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.source_lease_epoch IS DISTINCT FROM OLD.source_lease_epoch
       OR NEW.from_device_id IS DISTINCT FROM OLD.from_device_id
       OR NEW.to_device_id IS DISTINCT FROM OLD.to_device_id
       OR NEW.mode IS DISTINCT FROM OLD.mode
       OR NEW.purpose IS DISTINCT FROM OLD.purpose THEN
      RAISE EXCEPTION 'original switch identity is immutable' USING ERRCODE = '55000';
    END IF;
    IF OLD.mode IN ('forced', 'recovery') AND OLD.earliest_takeover_at IS NOT NULL AND
       (NEW.earliest_takeover_at IS NULL OR NEW.earliest_takeover_at < OLD.earliest_takeover_at) THEN
      RAISE EXCEPTION 'forced deadline cannot regress' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.purpose = 'device_switch' AND NEW.mode IN ('normal', 'forced') THEN
    IF NEW.source_lease_epoch IS NULL THEN
      IF CURRENT_USER <> 'gooddealer_cloud_owner' THEN
        RAISE EXCEPTION 'switch source epoch is required' USING ERRCODE = '42501';
      END IF;
    ELSE
      PERFORM 1 FROM public.device_account_states s JOIN public.device_active_leases l
        ON l.account_id = s.account_id AND l.lease_epoch = s.current_lease_epoch
      WHERE s.account_id = NEW.account_id AND s.current_lease_epoch = NEW.source_lease_epoch
        AND l.device_id = NEW.from_device_id AND l.released_at IS NULL
        AND (NEW.mode = 'forced' OR (clock_timestamp() >= l.issued_at AND clock_timestamp() < l.online_expires_at))
      FOR SHARE OF s, l;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'switch source epoch changed' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.mode = 'forced' AND (NEW.earliest_takeover_at IS NULL OR NEW.status <> 'waiting_expiry'
      OR NEW.source_lease_epoch IS NULL OR NEW.from_device_id = NEW.to_device_id
      OR NEW.state_deadline <> NEW.earliest_takeover_at + interval '24 hours') THEN
      RAISE EXCEPTION 'forced switch shape rejected' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.purpose = 'recovery_activation' AND NEW.mode = 'recovery' THEN
    IF NEW.from_device_id IS NOT NULL OR NEW.source_lease_epoch IS NOT NULL
       OR NEW.earliest_takeover_at IS NULL OR NEW.status <> 'waiting_expiry'
       OR NEW.state_deadline <> NEW.earliest_takeover_at + interval '24 hours' THEN
      RAISE EXCEPTION 'recovery activation shape rejected' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM public.device_account_states s
     WHERE s.account_id = NEW.account_id FOR SHARE OF s;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'recovery account missing' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.device_active_leases l
       WHERE l.account_id = NEW.account_id AND l.released_at IS NULL
    ) THEN
      RAISE EXCEPTION 'recovery activation requires no held lease' USING ERRCODE = '42501';
    END IF;
    IF NOT public.device_workspace_has_history() THEN
      RAISE EXCEPTION 'recovery activation requires workspace history' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.mode = 'recovery' OR NEW.source_lease_epoch IS NOT NULL THEN
    RAISE EXCEPTION 'source epoch or mode disagrees with workflow purpose' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
`,
};
