import type { CloudMigration } from "../../../db/index";

/**
 * Unified v2 provider execution fact ingestion (ADR-0036). Replaces all per-platform claim
 * verification branches with a single signed `gd.provider-action-approval.v2` verifier.
 */
export const executionProviderActionEvidenceV2Migration: CloudMigration = {
  id: "202612120002-execution-provider-action-evidence-v2",
  owner: "execution-ledger",
  sql: `
CREATE OR REPLACE FUNCTION public.execution_fact_evidence_append(
 p_event jsonb,p_bytes bytea,p_reason text,p_signature_verified boolean,p_pending text
) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE s record;r record;h record;receipt jsonb;sealed boolean;why text:=p_reason;violated_constraint text;
 epoch bigint:=(p_event->>'activeLeaseEpoch')::bigint;
 sequence bigint:=(p_event->>'executionFactSequence')::bigint;
 payload jsonb:=p_event->'payloadRedacted';
 action_kind text:=payload->>'actionKind';
 expected_role text;
 allowed text[];digest_keys text[];field text;
 evidence jsonb;approval jsonb;approval_json json;approval_bytes bytea;approval_digest text;
 original_event jsonb;paired_event jsonb;
 v_event_id text:=p_event->>'executionFactId';
 digest bytea:=sha256(p_bytes);
 canonical bytea;
BEGIN
 SELECT * INTO STRICT s FROM public.execution_fact_evidence_source();
 canonical:=public.execution_fact_evidence_frame('d',convert_to('GOODDEALER-EXECUTION-FACT-V1','UTF8'))
 ||public.execution_fact_evidence_frame('v',public.execution_fact_evidence_value(p_event-'deviceSignature',0))
 ||int4send(octet_length(convert_to(p_event->>'deviceSignature','UTF8')))||convert_to(p_event->>'deviceSignature','UTF8');
 IF p_event->>'schemaVersion' IS DISTINCT FROM '1'
  OR p_event->>'workspaceId' IS DISTINCT FROM s.workspace_id
  OR p_event->>'sourceDeviceId' IS DISTINCT FROM s.device_id
  OR epoch IS NULL OR epoch NOT BETWEEN 1 AND 9007199254740991
  OR sequence IS NULL OR sequence NOT BETWEEN 1 AND 9007199254740991
  OR v_event_id IS NULL OR v_event_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  OR p_bytes IS NULL OR octet_length(p_bytes) NOT BETWEEN 1 AND 32768 OR canonical IS DISTINCT FROM p_bytes
  OR p_signature_verified IS NULL OR (p_reason IS NULL AND NOT p_signature_verified)
  OR (p_pending IS NOT NULL AND p_pending NOT IN ('PREDECESSOR_MISSING','PAIRED_AUDIT_MISSING','APPROVAL_AUDIT_MISSING','ORIGINAL_FACT_MISSING')) THEN
  RAISE EXCEPTION 'execution evidence envelope rejected' USING ERRCODE='42501';
 END IF;
 IF (p_event-ARRAY['schemaVersion','executionFactId','operationId','operationItemId','workflowNodeId','attemptId','attemptNo','approvedOperationId','planHash','idempotencyKeyHash','sourceDeviceId','workspaceId','activeLeaseEpoch','executionFactSequence','eventType','evidenceLevel','occurredAt','signingKeyId','signingKeyVersion','credentialEpoch','trustedTimeAnchorId','monotonicDeltaMs','requestStartBoundary','authorizationHash','executionAuthorizationEvidence','signatureTranscriptVersion','payloadRedacted','auditEventRef','auditEventHash','deviceSignature'])<>'{}'::jsonb
  OR p_event->>'signatureTranscriptVersion' IS DISTINCT FROM '1'
  OR p_event->>'deviceSignature' IS NULL OR p_event->>'deviceSignature' !~ '^[A-Za-z0-9_-]{85}[AQgw]$'
  OR jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION 'execution evidence shape rejected' USING ERRCODE='42501';
 END IF;

 expected_role:=CASE
  WHEN action_kind IN ('create_listing','reprice_listing','update_terms','delist_listing','reactivate_ownership_review') THEN 'marketplace'
  WHEN action_kind IN ('dns_zone_provision','dns_record_import','dns_verification_txt_publish','dns_zone_delete') THEN 'dns'
  WHEN action_kind='registrar_nameserver_update' THEN 'registrar'
  ELSE NULL
 END;
 allowed:=ARRAY['schemaVersion','stage','platform','capability','actionKind','dispatchSemantics','deduplicationScope','connectionDigest','targetDigest','termsDigest','approvalEnvelopeDigest','preflightObservationDigest'];
 digest_keys:=ARRAY['connectionDigest','targetDigest','termsDigest','approvalEnvelopeDigest'];
 IF jsonb_typeof(payload->'schemaVersion') IS DISTINCT FROM 'number'
  OR payload->'schemaVersion' IS DISTINCT FROM '2'::jsonb
  OR payload->>'stage' IS DISTINCT FROM 'dispatch_claimed'
  OR expected_role IS NULL
  OR payload->>'platform' NOT IN ('22cn','afternic','aliyun','atom','cloudflare','dynadot','ename','godaddy','namecheap','porkbun','sedo','spaceship')
  OR payload->>'capability' IS DISTINCT FROM ((payload->>'platform')||':'||expected_role||':write')
  OR NOT payload ?& allowed OR (payload-allowed)<>'{}'::jsonb
  OR payload->>'dispatchSemantics' IS DISTINCT FROM 'local_claim_only'
  OR payload->>'deduplicationScope' IS DISTINCT FROM 'local_only'
  OR p_event->>'evidenceLevel' IS DISTINCT FROM 'durable_local_claim'
  OR p_event->'attemptNo' IS DISTINCT FROM '1'::jsonb
  OR p_event->>'eventType' IS DISTINCT FROM 'provider_action_dispatch_claimed'
  OR (payload->'preflightObservationDigest'<>'null'::jsonb AND (jsonb_typeof(payload->'preflightObservationDigest') IS DISTINCT FROM 'string' OR (payload->>'preflightObservationDigest' ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$') IS NOT TRUE)) THEN
  RAISE EXCEPTION 'provider action fact purpose or shape rejected' USING ERRCODE='42501';
 END IF;
 FOREACH field IN ARRAY digest_keys LOOP
  IF jsonb_typeof(payload->field) IS DISTINCT FROM 'string'
   OR (payload->>field ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$') IS NOT TRUE THEN
   RAISE EXCEPTION 'provider action fact digest rejected' USING ERRCODE='42501';
  END IF;
 END LOOP;

 evidence:=p_event->'executionAuthorizationEvidence';
 allowed:=ARRAY['approvedOperationDigest','approvedOperationEnvelope','signingKeyId','signingKeyVersion','credentialEpoch','signatureTranscriptVersion'];
 IF jsonb_typeof(evidence) IS DISTINCT FROM 'object' OR NOT evidence ?& allowed OR (evidence-allowed)<>'{}'::jsonb
  OR length(evidence->>'approvedOperationEnvelope') NOT BETWEEN 1 AND 8192
  OR (evidence->>'approvedOperationEnvelope' ~ '^[A-Za-z0-9_-]+$') IS NOT TRUE THEN
  RAISE EXCEPTION 'provider action evidence shape rejected' USING ERRCODE='42501';
 END IF;

 IF p_reason IS NULL THEN
  approval_bytes:=decode(translate(evidence->>'approvedOperationEnvelope','-_','+/')||repeat('=',(4-length(evidence->>'approvedOperationEnvelope')%4)%4),'base64');
  IF octet_length(approval_bytes) NOT BETWEEN 1 AND 6144
   OR rtrim(translate(encode(approval_bytes,'base64'),E'+/\n','-_'),'=') IS DISTINCT FROM evidence->>'approvedOperationEnvelope' THEN
   RAISE EXCEPTION 'provider action approval encoding rejected' USING ERRCODE='42501';
  END IF;
  approval_json:=convert_from(approval_bytes,'UTF8')::json;
  IF json_typeof(approval_json) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'provider action approval rejected' USING ERRCODE='42501';
  END IF;
  IF (SELECT count(*) FROM json_each(approval_json))<>(SELECT count(DISTINCT key) FROM json_each(approval_json)) THEN
   RAISE EXCEPTION 'duplicate provider action approval field' USING ERRCODE='42501';
  END IF;
  approval:=approval_json::jsonb;
  allowed:=ARRAY['schemaVersion','typ','aud','approvedOperationId','operationId','planId','planHash','targetCount','targetSetDigest','operationItemId','platform','capability','actionKind','connectionDigest','targetDigest','termsDigest','parentItemId','parentTermsDigest','accountId','workspaceId','sourceDeviceId','activeLeaseEpoch','credentialEpoch','signingKeyId','signingKeyVersion','authorizationHash','trustedTimeAnchorId','monotonicDeltaMs','approvedAt','signatureTranscriptVersion','deviceSignature'];
  IF NOT approval ?& allowed OR (approval-allowed)<>'{}'::jsonb
   OR jsonb_typeof(approval->'schemaVersion') IS DISTINCT FROM 'number'
   OR approval->'schemaVersion' IS DISTINCT FROM '2'::jsonb
   OR approval->>'typ' IS DISTINCT FROM 'gd.provider-action-approval.v2'
   OR approval->>'aud' IS DISTINCT FROM 'gooddealer-cloud/execution-evidence'
   OR approval->'signatureTranscriptVersion' IS DISTINCT FROM '1'::jsonb
   OR (approval->>'deviceSignature' ~ '^[A-Za-z0-9_-]{85}[AQgw]$') IS NOT TRUE
   OR jsonb_typeof(approval->'targetCount') IS DISTINCT FROM 'number'
   OR (approval->>'targetCount' ~ '^([1-9][0-9]{0,2}|1000)$') IS NOT TRUE THEN
   RAISE EXCEPTION 'provider action item approval rejected' USING ERRCODE='42501';
  END IF;
  FOREACH field IN ARRAY ARRAY['approvedOperationId','operationId','planId','operationItemId'] LOOP
   IF jsonb_typeof(approval->field) IS DISTINCT FROM 'string'
    OR (approval->>field ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'provider action approval identifier rejected' USING ERRCODE='42501';
   END IF;
  END LOOP;
  FOREACH field IN ARRAY ARRAY['planHash','targetSetDigest','connectionDigest','targetDigest','termsDigest','authorizationHash','trustedTimeAnchorId'] LOOP
   IF jsonb_typeof(approval->field) IS DISTINCT FROM 'string'
    OR (approval->>field ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$') IS NOT TRUE THEN
    RAISE EXCEPTION 'provider action approval digest rejected' USING ERRCODE='42501';
   END IF;
  END LOOP;
  FOREACH field IN ARRAY ARRAY['accountId','workspaceId','sourceDeviceId','signingKeyId'] LOOP
   IF jsonb_typeof(approval->field) IS DISTINCT FROM 'string'
    OR (approval->>field ~ '^[!-~]{1,160}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'provider action approval identity rejected' USING ERRCODE='42501';
   END IF;
  END LOOP;
  FOREACH field IN ARRAY ARRAY['activeLeaseEpoch','credentialEpoch','signingKeyVersion','monotonicDeltaMs'] LOOP
   IF jsonb_typeof(approval->field) IS DISTINCT FROM 'number'
    OR (approval->>field ~ '^(0|[1-9][0-9]{0,15})$') IS NOT TRUE THEN
    RAISE EXCEPTION 'provider action approval number rejected' USING ERRCODE='42501';
   END IF;
   IF (approval->>field)::numeric>9007199254740991 OR (field<>'monotonicDeltaMs' AND (approval->>field)::numeric<1) THEN
    RAISE EXCEPTION 'provider action approval integer bound rejected' USING ERRCODE='42501';
   END IF;
  END LOOP;
  IF jsonb_typeof(approval->'approvedAt') IS DISTINCT FROM 'string'
   OR (approval->>'approvedAt' ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$') IS NOT TRUE
   OR to_char((approval->>'approvedAt')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') IS DISTINCT FROM approval->>'approvedAt'
   OR approval->>'approvedAt'>p_event->>'occurredAt'
   OR p_event->'requestStartBoundary' IS DISTINCT FROM p_event->'occurredAt' THEN
   RAISE EXCEPTION 'provider action approval timestamp rejected' USING ERRCODE='42501';
  END IF;
  IF (approval->'parentItemId'='null'::jsonb) IS DISTINCT FROM (approval->'parentTermsDigest'='null'::jsonb)
   OR (approval->'parentItemId'<>'null'::jsonb AND (
    (approval->>'parentItemId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') IS NOT TRUE
    OR (approval->>'parentTermsDigest' ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$') IS NOT TRUE
    OR approval->>'parentItemId'=approval->>'operationItemId')) THEN
   RAISE EXCEPTION 'provider action approval parent rejected' USING ERRCODE='42501';
  END IF;
  approval_digest:=rtrim(translate(encode(sha256(public.execution_fact_evidence_frame('d',convert_to('GOODDEALER-PROVIDER-ACTION-APPROVAL-ENVELOPE-V2','UTF8'))||public.execution_fact_evidence_frame('v',public.execution_fact_evidence_value(approval,0))),'base64'),E'+/\n','-_'),'=');
  IF rtrim(translate(encode(sha256(public.execution_fact_evidence_frame('d',convert_to('GOODDEALER-PROVIDER-ACTION-DISPATCH-KEY-V2','UTF8'))||public.execution_fact_evidence_frame('v',public.execution_fact_evidence_value(jsonb_build_object('schemaVersion',2,'operationId',approval->'operationId','operationItemId',approval->'operationItemId','attemptNo',1,'localOperationKey',approval->'planId'),0))),'base64'),E'+/\n','-_'),'=') IS DISTINCT FROM p_event->>'idempotencyKeyHash' THEN
   RAISE EXCEPTION 'provider action dispatch identity rejected' USING ERRCODE='42501';
  END IF;
  IF approval->>'platform' IS DISTINCT FROM payload->>'platform'
   OR approval->>'capability' IS DISTINCT FROM payload->>'capability'
   OR approval->>'actionKind' IS DISTINCT FROM action_kind
   OR approval->>'connectionDigest' IS DISTINCT FROM payload->>'connectionDigest'
   OR approval->>'targetDigest' IS DISTINCT FROM payload->>'targetDigest'
   OR approval->>'termsDigest' IS DISTINCT FROM payload->>'termsDigest'
   OR approval->>'accountId' IS DISTINCT FROM s.account_id
   OR approval->>'workspaceId' IS DISTINCT FROM s.workspace_id
   OR approval->>'sourceDeviceId' IS DISTINCT FROM s.device_id
   OR approval->'activeLeaseEpoch' IS DISTINCT FROM p_event->'activeLeaseEpoch'
   OR approval->'credentialEpoch' IS DISTINCT FROM p_event->'credentialEpoch'
   OR approval->'signingKeyId' IS DISTINCT FROM p_event->'signingKeyId'
   OR approval->'signingKeyVersion' IS DISTINCT FROM p_event->'signingKeyVersion'
   OR approval->'operationId' IS DISTINCT FROM p_event->'operationId'
   OR approval->'operationItemId' IS DISTINCT FROM p_event->'operationItemId'
   OR approval->'approvedOperationId' IS DISTINCT FROM p_event->'approvedOperationId'
   OR approval->'planHash' IS DISTINCT FROM p_event->'planHash'
   OR evidence->>'approvedOperationDigest' IS DISTINCT FROM approval_digest
   OR payload->>'approvalEnvelopeDigest' IS DISTINCT FROM approval_digest
   OR evidence->'signingKeyId' IS DISTINCT FROM approval->'signingKeyId'
   OR evidence->'signingKeyVersion' IS DISTINCT FROM approval->'signingKeyVersion'
   OR evidence->'credentialEpoch' IS DISTINCT FROM approval->'credentialEpoch'
   OR evidence->'signatureTranscriptVersion' IS DISTINCT FROM '1'::jsonb THEN
   RAISE EXCEPTION 'provider action item scope rejected' USING ERRCODE='42501';
  END IF;
 END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('gooddealer:provider-action-v2:'||s.account_id||':'||s.workspace_id||':'||(p_event->>'operationId')||':'||(p_event->>'operationItemId'),0));
 SELECT * INTO h FROM public.execution_fact_drain_recompute_head(s.device_id,epoch);
 receipt:=public.execution_fact_evidence_receipt(epoch,sequence,v_event_id,digest);
 IF receipt->>'outcome'='accepted' THEN RETURN jsonb_build_object('schemaVersion',1,'outcome','accepted','receipt',receipt);END IF;
 SELECT EXISTS(SELECT 1 FROM public.execution_fact_drain_seals x WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.source_device_id=s.device_id AND x.active_lease_epoch=epoch) INTO sealed;
 IF receipt IS NOT NULL THEN RETURN jsonb_build_object('schemaVersion',1,'outcome','quarantined','receipt',receipt);END IF;
 IF EXISTS(SELECT 1 FROM public.execution_fact_drain_records x WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.source_device_id=s.device_id AND x.active_lease_epoch=epoch AND (x.execution_fact_sequence=sequence OR x.event_id=v_event_id)) THEN why:='sequence_replay';
 ELSIF EXISTS(SELECT 1 FROM public.execution_fact_drain_records x WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.source_device_id=s.device_id AND x.signed_event IS NOT NULL AND (x.signed_event->>'attemptId'=p_event->>'attemptId' OR x.signed_event->>'auditEventRef'=p_event->>'auditEventRef' OR x.event_id=v_event_id)) THEN why:='sequence_replay';
 ELSIF sealed THEN why:='drain_seal_violation';END IF;

 IF why IS NULL AND (
  EXISTS(SELECT 1 FROM public.workspace_device_audit_drain_records x
   WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.quarantine_reason IS NULL
    AND x.signed_event->'payloadRedacted'->>'operationId'=p_event->>'operationId'
    AND x.signed_event->'payloadRedacted'->>'operationItemId'=p_event->>'operationItemId'
    AND x.signed_event->'payloadRedacted'->>'stage' IN ('preflight_refused','preflight_satisfied'))
  OR EXISTS(SELECT 1 FROM public.execution_fact_drain_records x
   WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.quarantine_reason IS NULL
    AND x.signed_event->>'operationId'=p_event->>'operationId'
    AND x.signed_event->>'operationItemId'=p_event->>'operationItemId')) THEN
  why:='authorization';
 END IF;

 IF why IS NULL THEN
  SELECT x.signed_event INTO original_event FROM public.workspace_device_audit_drain_records x
   WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.source_device_id=s.device_id AND x.active_lease_epoch=epoch
    AND x.quarantine_reason IS NULL
    AND x.signed_event->'payloadRedacted'->>'stage'='approved'
    AND x.signed_event->'payloadRedacted'->>'approvedOperationId'=p_event->>'approvedOperationId';
  IF original_event IS NULL THEN p_pending:='APPROVAL_AUDIT_MISSING';
  ELSE
   IF original_event->'payloadRedacted'->'schemaVersion' IS DISTINCT FROM '2'::jsonb
    OR NOT ((original_event->'payloadRedacted'->'requiredCapabilities') ? (approval->>'capability'))
    OR original_event->'payloadRedacted'->'planId' IS DISTINCT FROM approval->'planId'
    OR original_event->'payloadRedacted'->'planHash' IS DISTINCT FROM approval->'planHash'
    OR original_event->'payloadRedacted'->'operationId' IS DISTINCT FROM approval->'operationId'
    OR original_event->'payloadRedacted'->'targetCount' IS DISTINCT FROM approval->'targetCount'
    OR original_event->'payloadRedacted'->'targetSetDigest' IS DISTINCT FROM approval->'targetSetDigest'
    OR original_event->'occurredAt' IS DISTINCT FROM approval->'approvedAt'
    OR original_event->'authorizationContextHash' IS DISTINCT FROM approval->'authorizationHash'
    OR original_event->'trustedTimeAnchorId' IS DISTINCT FROM approval->'trustedTimeAnchorId'
    OR original_event->'monotonicDeltaMs' IS DISTINCT FROM approval->'monotonicDeltaMs'
    OR original_event->'credentialEpoch' IS DISTINCT FROM approval->'credentialEpoch'
    OR original_event->'signingKeyId' IS DISTINCT FROM approval->'signingKeyId'
    OR original_event->'signingKeyVersion' IS DISTINCT FROM approval->'signingKeyVersion' THEN
    why:='authorization';
   END IF;
   SELECT x.signed_event INTO paired_event FROM public.workspace_device_audit_drain_records x
    WHERE x.account_id=s.account_id AND x.workspace_id=s.workspace_id AND x.source_device_id=s.device_id AND x.active_lease_epoch=epoch
     AND x.quarantine_reason IS NULL AND x.event_id=p_event->>'auditEventRef';
   IF paired_event IS NULL THEN p_pending:='PAIRED_AUDIT_MISSING';
   ELSIF paired_event->'payloadRedacted'->>'stage' IS DISTINCT FROM 'dispatch_claimed'
    OR paired_event->'payloadRedacted'->'schemaVersion' IS DISTINCT FROM '2'::jsonb
    OR paired_event->'payloadRedacted'->'platform' IS DISTINCT FROM payload->'platform'
    OR paired_event->'payloadRedacted'->'capability' IS DISTINCT FROM payload->'capability'
    OR paired_event->'payloadRedacted'->'actionKind' IS DISTINCT FROM payload->'actionKind'
    OR paired_event->'eventHash' IS DISTINCT FROM p_event->'auditEventHash'
    OR paired_event->'occurredAt' IS DISTINCT FROM p_event->'occurredAt'
    OR paired_event->'monotonicDeltaMs' IS DISTINCT FROM p_event->'monotonicDeltaMs'
    OR paired_event->'trustedTimeAnchorId' IS DISTINCT FROM p_event->'trustedTimeAnchorId'
    OR paired_event->'authorizationContextHash' IS DISTINCT FROM p_event->'authorizationHash'
    OR paired_event->'signingKeyId' IS DISTINCT FROM p_event->'signingKeyId'
    OR paired_event->'signingKeyVersion' IS DISTINCT FROM p_event->'signingKeyVersion'
    OR paired_event->'credentialEpoch' IS DISTINCT FROM p_event->'credentialEpoch'
    OR paired_event->'payloadRedacted'->'approvedOperationId' IS DISTINCT FROM p_event->'approvedOperationId'
    OR paired_event->'payloadRedacted'->'operationId' IS DISTINCT FROM p_event->'operationId'
    OR paired_event->'payloadRedacted'->'operationItemId' IS DISTINCT FROM p_event->'operationItemId'
    OR paired_event->'payloadRedacted'->'attemptId' IS DISTINCT FROM p_event->'attemptId'
    OR paired_event->'payloadRedacted'->'attemptNo' IS DISTINCT FROM p_event->'attemptNo'
    OR paired_event->'payloadRedacted'->'planHash' IS DISTINCT FROM p_event->'planHash'
    OR paired_event->'payloadRedacted'->'connectionDigest' IS DISTINCT FROM payload->'connectionDigest'
    OR paired_event->'payloadRedacted'->'targetDigest' IS DISTINCT FROM payload->'targetDigest'
    OR paired_event->'payloadRedacted'->'termsDigest' IS DISTINCT FROM payload->'termsDigest'
    OR paired_event->'payloadRedacted'->'approvalEnvelopeDigest' IS DISTINCT FROM payload->'approvalEnvelopeDigest'
    OR paired_event->'payloadRedacted'->'preflightObservationDigest' IS DISTINCT FROM payload->'preflightObservationDigest' THEN
    why:='authorization';
   END IF;
  END IF;
 END IF;

 IF why IS NULL AND sequence>h.contiguous_received_through+1 THEN RETURN jsonb_build_object('schemaVersion',1,'outcome','pending','code','PREDECESSOR_MISSING');END IF;
 IF why IS NULL AND p_pending IS NOT NULL THEN RETURN jsonb_build_object('schemaVersion',1,'outcome','pending','code',p_pending);END IF;

 IF why IS NOT NULL THEN
  INSERT INTO public.execution_fact_evidence_quarantines(account_id,workspace_id,source_device_id,active_lease_epoch,sequence,event_id,envelope_digest,reason,domain_blocking)
  VALUES(s.account_id,s.workspace_id,s.device_id,epoch,sequence,v_event_id,digest,why,p_signature_verified AND NOT sealed) ON CONFLICT DO NOTHING;
 ELSE
  BEGIN
   INSERT INTO public.execution_fact_drain_records(account_id,workspace_id,source_device_id,active_lease_epoch,execution_fact_sequence,canonical_envelope,envelope_digest,classification,event_id,signed_event,received_at)
   VALUES(s.account_id,s.workspace_id,s.device_id,epoch,sequence,p_bytes,digest,CASE WHEN epoch=s.current_epoch THEN 'current' ELSE 'late' END,v_event_id,p_event,clock_timestamp());
   PERFORM * FROM public.execution_fact_drain_recompute_head(s.device_id,epoch);
  EXCEPTION WHEN unique_violation THEN
   GET STACKED DIAGNOSTICS violated_constraint = CONSTRAINT_NAME;
   IF violated_constraint NOT IN ('execution_fact_evidence_attempt_once','execution_fact_evidence_audit_once','execution_fact_evidence_event_once') THEN RAISE;END IF;
   INSERT INTO public.execution_fact_evidence_quarantines(account_id,workspace_id,source_device_id,active_lease_epoch,sequence,event_id,envelope_digest,reason,domain_blocking)
   VALUES(s.account_id,s.workspace_id,s.device_id,epoch,sequence,v_event_id,digest,'sequence_replay',p_signature_verified AND NOT sealed) ON CONFLICT DO NOTHING;
  END;
 END IF;
 receipt:=public.execution_fact_evidence_receipt(epoch,sequence,v_event_id,digest);
 RETURN jsonb_build_object('schemaVersion',1,'outcome',receipt->>'outcome','receipt',receipt);
END;
$function$;
`,
};
