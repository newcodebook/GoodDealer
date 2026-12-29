import type { CloudMigration } from "../../../db/index";

/**
 * A Grant's commercial capabilities are the licensing entitlements intersected with the release's
 * capability catalog. A release that learns a new capability would otherwise widen a Grant under
 * an unchanged entitlement revision and digest, which every Desktop authorization floor refuses
 * as equivocation. This ledger gives each distinct (licensing revision, snapshot digest,
 * capabilities) triple its own strictly increasing Grant revision; licensing state is untouched.
 */
export const grantCommercialRevisionMigration: CloudMigration = {
  id: "202611260001-grant-commercial-revision", owner: "devices", sql: `
CREATE TABLE public.device_grant_commercial_revisions (
 account_id text PRIMARY KEY REFERENCES public.device_account_states(account_id) ON DELETE CASCADE,
 authority_revision bigint NOT NULL CHECK(authority_revision BETWEEN 1 AND 9007199254740991),
 snapshot_digest text NOT NULL CHECK(snapshot_digest ~ '^[0-9a-f]{64}$'),
 capabilities text[] NOT NULL CHECK(cardinality(capabilities) <= 64),
 grant_revision bigint NOT NULL CHECK(grant_revision BETWEEN 1 AND 9007199254740991 AND grant_revision >= authority_revision),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.device_grant_commercial_revisions OWNER TO gooddealer_cloud_owner;
ALTER TABLE public.device_grant_commercial_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_grant_commercial_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY device_grant_commercial_revisions_owner_only ON public.device_grant_commercial_revisions
 USING(CURRENT_USER='gooddealer_cloud_owner') WITH CHECK(CURRENT_USER='gooddealer_cloud_owner');
REVOKE ALL ON public.device_grant_commercial_revisions FROM PUBLIC,gooddealer_cloud_app;

-- Returns the Grant revision for the caller's account. The first record starts one above the
-- licensing revision because a Grant issued before this ledger may already carry that number
-- with a different capability set; any later change advances past both counters. A licensing
-- revision older than the recorded one is stale and refused.
CREATE FUNCTION public.device_grant_commercial_revision(
 p_authority_revision bigint,p_snapshot_digest text,p_capabilities text[]
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE
 v_account text;
 v_row public.device_grant_commercial_revisions;
 v_next bigint;
BEGIN
 v_account:=identity_private.current_transaction_account('devices_account'::identity_private.transaction_capability_purpose);
 IF v_account IS NULL OR current_setting('gooddealer.capability_purpose',true) IS DISTINCT FROM 'devices_account'
  OR p_authority_revision IS NULL OR p_authority_revision < 1 OR p_authority_revision >= 9007199254740991
  OR p_snapshot_digest IS NULL OR p_snapshot_digest !~ '^[0-9a-f]{64}$'
  OR p_capabilities IS NULL OR cardinality(p_capabilities) > 64 OR array_position(p_capabilities,NULL) IS NOT NULL THEN
  RAISE EXCEPTION 'grant commercial revision rejected' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v_row FROM public.device_grant_commercial_revisions WHERE account_id=v_account FOR UPDATE;
 IF NOT FOUND THEN
  INSERT INTO public.device_grant_commercial_revisions(account_id,authority_revision,snapshot_digest,capabilities,grant_revision)
   VALUES(v_account,p_authority_revision,p_snapshot_digest,p_capabilities,p_authority_revision+1);
  RETURN p_authority_revision+1;
 END IF;
 IF p_authority_revision < v_row.authority_revision THEN
  RAISE EXCEPTION 'grant commercial revision is stale' USING ERRCODE='42501';
 END IF;
 IF p_authority_revision=v_row.authority_revision AND p_snapshot_digest=v_row.snapshot_digest
  AND p_capabilities=v_row.capabilities THEN
  RETURN v_row.grant_revision;
 END IF;
 v_next:=greatest(v_row.grant_revision+1,p_authority_revision+1);
 IF v_next > 9007199254740991 THEN RAISE EXCEPTION 'grant commercial revision exhausted' USING ERRCODE='22003'; END IF;
 UPDATE public.device_grant_commercial_revisions SET authority_revision=p_authority_revision,snapshot_digest=p_snapshot_digest,
  capabilities=p_capabilities,grant_revision=v_next,updated_at=clock_timestamp() WHERE account_id=v_account;
 RETURN v_next;
END;
$function$;
ALTER FUNCTION public.device_grant_commercial_revision(bigint,text,text[]) OWNER TO gooddealer_cloud_owner;
REVOKE ALL ON FUNCTION public.device_grant_commercial_revision(bigint,text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_grant_commercial_revision(bigint,text,text[]) TO gd_account_api;
` };
