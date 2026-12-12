-- Forward migration: admit signed SellerHub delisting (`remove_listing` / `sellerhub_delist_listing`)
-- through the approval, authorization, execution-fact, and attempt guards, and project verified
-- fixed-price SellerHub creation (`spaceship-sellerhub-create-v1`) and confirmed SellerHub delisting
-- (`spaceship-sellerhub-delist-v1`) into read views immediately.

DROP TRIGGER afternic_listing_approval_action;
DROP TRIGGER afternic_listing_authorization_action;
DROP TRIGGER afternic_listing_write_reconciliation_audit;
DROP TRIGGER afternic_listing_fact_action;
CREATE TABLE afternic_listing_approvals_next (
 workspace_id TEXT NOT NULL,
 approved_operation_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 plan_id TEXT NOT NULL,
 plan_hash TEXT NOT NULL CHECK(length(plan_hash)=43),
 target_count INTEGER NOT NULL CHECK(target_count BETWEEN 1 AND 1000),
 target_set_digest TEXT NOT NULL CHECK(length(target_set_digest)=43),
 source_device_id TEXT NOT NULL,
 active_lease_epoch INTEGER NOT NULL CHECK(active_lease_epoch BETWEEN 1 AND 9007199254740991),
 credential_epoch INTEGER NOT NULL CHECK(credential_epoch BETWEEN 1 AND 9007199254740991),
 signing_key_id TEXT NOT NULL,
 signing_key_version INTEGER NOT NULL CHECK(signing_key_version BETWEEN 1 AND 9007199254740991),
 source_installation_digest TEXT NOT NULL CHECK(length(source_installation_digest)=43),
 approved_at TEXT NOT NULL,
 audit_event_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('remove','create','update','listing_plan_v2','set_bin_price','remove_standard','remove_listing','create_listing','publish_verification_txt','add_standard','domain_insert','domain_edit','domain_delete')),
 CHECK(action='listing_plan_v2' OR target_count<=500),
 CHECK(action!='publish_verification_txt' OR target_count<=10),
 CHECK(action NOT IN ('domain_insert','domain_edit','domain_delete') OR target_count<=50),
 PRIMARY KEY(workspace_id,approved_operation_id),
 UNIQUE(workspace_id,operation_id), UNIQUE(workspace_id,plan_id),
 FOREIGN KEY(workspace_id,operation_id) REFERENCES operations(workspace_id,operation_id) ON DELETE RESTRICT,
 FOREIGN KEY(workspace_id,plan_id) REFERENCES operation_plans(workspace_id,plan_id) ON DELETE RESTRICT,
 FOREIGN KEY(workspace_id,audit_event_id) REFERENCES workspace_device_audit_outbox(workspace_id,audit_event_id) ON DELETE RESTRICT
) STRICT;
INSERT INTO afternic_listing_approvals_next SELECT * FROM afternic_listing_approvals;
DROP TABLE afternic_listing_approvals;
ALTER TABLE afternic_listing_approvals_next RENAME TO afternic_listing_approvals;
CREATE TRIGGER afternic_delist_approvals_no_update BEFORE UPDATE ON afternic_listing_approvals
BEGIN SELECT RAISE(ABORT,'execution source evidence is immutable'); END;
CREATE TRIGGER afternic_delist_approvals_no_delete BEFORE DELETE ON afternic_listing_approvals
BEGIN SELECT RAISE(ABORT,'execution source evidence is immutable'); END;
CREATE TRIGGER afternic_listing_approval_action BEFORE INSERT ON afternic_listing_approvals
WHEN NOT EXISTS(SELECT 1 FROM operation_plans p JOIN workspace_device_audit_outbox a ON a.workspace_id=p.workspace_id AND a.audit_event_id=NEW.audit_event_id
 WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.action')=NEW.action
 AND ((NEW.action='remove' AND p.operation_kind='afternic_delist') OR (NEW.action IN ('create','update') AND p.operation_kind='afternic_listing_write')
 OR (NEW.action='set_bin_price' AND p.operation_kind='sellerhub_bin_price' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='sellerhub_bin_price_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='spaceship'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action='remove_listing' AND p.operation_kind='sellerhub_delist_listing' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='sellerhub_delist_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='spaceship'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action='create_listing' AND p.operation_kind='sellerhub_create_listing' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='sellerhub_create_listing_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='spaceship'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action='publish_verification_txt' AND p.operation_kind='sellerhub_dns_verification' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='sellerhub_dns_verification_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='cloudflare'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action='remove_standard' AND p.operation_kind='atom_standard_delist' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='atom_standard_delist_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='atom'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action='add_standard' AND p.operation_kind='atom_standard_listing' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='atom_standard_listing_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='atom'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action IN ('domain_insert','domain_edit','domain_delete') AND p.operation_kind='sedo_listing_write' AND p.item_count=NEW.target_count
 AND a.source_device_id=NEW.source_device_id AND a.active_lease_epoch=NEW.active_lease_epoch
 AND a.source_installation_digest=NEW.source_installation_digest
 AND json_extract(a.envelope_json,'$.targetType')='sedo_listing_write_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.provider')='sedo'
 AND json_extract(a.envelope_json,'$.payloadRedacted.stage')='approved'
 AND json_extract(a.envelope_json,'$.payloadRedacted.approvedOperationId')=NEW.approved_operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planId')=NEW.plan_id
 AND json_extract(a.envelope_json,'$.payloadRedacted.planHash')=NEW.plan_hash
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetCount')=NEW.target_count
 AND json_extract(a.envelope_json,'$.payloadRedacted.targetSetDigest')=NEW.target_set_digest)
 OR (NEW.action='listing_plan_v2' AND p.operation_kind='afternic_listing_write' AND p.item_count=NEW.target_count
 AND json_extract(a.envelope_json,'$.targetType')='afternic_listing_plan_v2_approval'
 AND json_extract(a.envelope_json,'$.payloadRedacted.schemaVersion')=2)))
 OR (NEW.action IN ('remove','create','update') AND EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id AND json_extract(i.new_value_json,'$.action') IS NOT NEW.action))
 OR (NEW.action='set_bin_price' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='spaceship:marketplace:write' OR i.field_path!='binPrice' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL OR i.entity_id IS NULL))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='remove_listing' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='spaceship:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL OR i.entity_id IS NULL
       OR i.old_value_json IS NOT json_object('listingState','onSale')
       OR i.new_value_json IS NOT json_object('action','remove_listing')))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='create_listing' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='spaceship:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL
       OR i.entity_id IS NULL OR i.old_value_json IS NOT NULL
       OR i.new_value_json IS NOT json_extract(i.precondition_json,'$.terms')
       OR i.entity_id IS NOT json_extract(i.new_value_json,'$.domain')
       OR json_extract(i.new_value_json,'$.currency') IS NOT 'USD'
       OR json_type(i.new_value_json,'$.priceCents') IS NOT 'integer'
       OR json_extract(i.new_value_json,'$.priceCents') NOT BETWEEN 1 AND 9007199254740991
       OR json_type(i.new_value_json,'$.binPriceEnabled') IS NOT 'true'
       OR json_type(i.new_value_json,'$.minPriceEnabled') IS NOT 'false'
       OR (SELECT count(*) FROM json_each(i.new_value_json))!=5))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='publish_verification_txt' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i JOIN sellerhub_dns_verification_targets t USING(workspace_id,plan_id)
 WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='cloudflare:dns:write' OR i.field_path!='dns.txt.ownership' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included'
       OR i.connection_id IS NOT json_extract(t.target_json,'$.dnsConnection')
       OR i.entity_id IS NOT json_extract(t.target_json,'$.domain')
       OR json_type(i.new_value_json,'$.owner') IS NOT 'text'
       OR json_type(i.new_value_json,'$.digest') IS NOT 'text'
       OR length(json_extract(i.new_value_json,'$.digest'))!=64
       OR (SELECT count(*) FROM json_each(i.new_value_json))!=2))
 OR NOT EXISTS(SELECT 1 FROM sellerhub_dns_verification_targets t
  WHERE t.workspace_id=NEW.workspace_id AND t.plan_id=NEW.plan_id
    AND json_extract(t.approval_authority_json,'$.device')=NEW.source_device_id
    AND json_extract(t.approval_authority_json,'$.installation')=NEW.source_installation_digest
    AND json_extract(t.approval_authority_json,'$.lease')=NEW.active_lease_epoch
    AND json_extract(t.approval_authority_json,'$.credentialEpoch')=NEW.credential_epoch
    AND json_extract(t.approval_authority_json,'$.signingKey')=NEW.signing_key_id
    AND json_extract(t.approval_authority_json,'$.signingVersion')=NEW.signing_key_version)))
 OR (NEW.action='remove_standard' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='atom:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL OR i.entity_id IS NULL
       OR i.old_value_json IS NOT json_object('listingType','standard')
       OR i.new_value_json IS NOT json_object('action','remove_standard')))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='add_standard' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='atom:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL
       OR i.entity_id IS NULL OR i.old_value_json IS NOT NULL
       OR i.new_value_json IS NOT json_extract(i.precondition_json,'$.terms')
       OR i.entity_id IS NOT json_extract(i.new_value_json,'$.domain')
       OR json_extract(i.new_value_json,'$.action') IS NOT 'add_standard'
       OR json_extract(i.new_value_json,'$.listingType') IS NOT 'standard'
       OR json_extract(i.new_value_json,'$.currency') IS NOT 'USD'
       OR json_type(i.new_value_json,'$.priceWholeUsd') IS NOT 'integer'
       OR json_extract(i.new_value_json,'$.priceWholeUsd') NOT BETWEEN 1 AND 49999999
       OR (SELECT count(*) FROM json_each(i.new_value_json))!=5))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='domain_insert' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='sedo:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL
       OR i.entity_id IS NULL OR i.old_value_json IS NOT NULL
       OR i.new_value_json IS NOT json_extract(i.precondition_json,'$.terms')
       OR i.entity_id IS NOT json_extract(i.new_value_json,'$.domain')
       OR json_extract(i.new_value_json,'$.action') IS NOT 'domain_insert'
       OR json_type(i.new_value_json,'$.forSale') NOT IN ('true','false')
       OR json_type(i.new_value_json,'$.fixedPrice') NOT IN ('true','false')
       OR json_type(i.new_value_json,'$.priceCents') NOT IN ('integer','null')
       OR (json_type(i.new_value_json,'$.priceCents')='integer' AND json_extract(i.new_value_json,'$.priceCents') NOT BETWEEN 1 AND 9007199254740991)
       OR json_type(i.new_value_json,'$.minimumPriceCents') NOT IN ('integer','null')
       OR (json_type(i.new_value_json,'$.minimumPriceCents')='integer' AND json_extract(i.new_value_json,'$.minimumPriceCents') NOT BETWEEN 1 AND 9007199254740991)
       OR (json_type(i.new_value_json,'$.forSale')='false' AND (json_type(i.new_value_json,'$.fixedPrice')='true' OR json_type(i.new_value_json,'$.priceCents')!='null' OR json_type(i.new_value_json,'$.minimumPriceCents')!='null'))
       OR (json_type(i.new_value_json,'$.fixedPrice')='true' AND (json_type(i.new_value_json,'$.forSale')!='true' OR json_type(i.new_value_json,'$.priceCents')!='integer'))
       OR (json_type(i.new_value_json,'$.priceCents')='integer' AND json_type(i.new_value_json,'$.minimumPriceCents')='integer' AND json_extract(i.new_value_json,'$.minimumPriceCents')>json_extract(i.new_value_json,'$.priceCents'))
       OR json_extract(i.new_value_json,'$.currency') NOT IN ('EUR','USD','GBP')
       OR json_type(i.new_value_json,'$.domainLanguage') IS NOT 'text'
       OR length(json_extract(i.new_value_json,'$.domainLanguage'))!=2
       OR json_type(i.new_value_json,'$.parkingDisclosureAcknowledged') IS NOT 'true'
       OR (SELECT count(*) FROM json_each(i.new_value_json))!=9))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='domain_edit' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='sedo:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL
       OR i.entity_id IS NULL OR i.old_value_json IS NOT json_object('provider','sedo')
       OR i.new_value_json IS NOT json_extract(i.precondition_json,'$.terms')
       OR i.entity_id IS NOT json_extract(i.new_value_json,'$.domain')
       OR json_extract(i.new_value_json,'$.action') IS NOT 'domain_edit'
       OR json_type(i.new_value_json,'$.forSale') NOT IN ('true','false')
       OR json_type(i.new_value_json,'$.fixedPrice') NOT IN ('true','false')
       OR json_type(i.new_value_json,'$.priceCents') NOT IN ('integer','null')
       OR (json_type(i.new_value_json,'$.priceCents')='integer' AND json_extract(i.new_value_json,'$.priceCents') NOT BETWEEN 1 AND 9007199254740991)
       OR json_type(i.new_value_json,'$.minimumPriceCents') NOT IN ('integer','null')
       OR (json_type(i.new_value_json,'$.minimumPriceCents')='integer' AND json_extract(i.new_value_json,'$.minimumPriceCents') NOT BETWEEN 1 AND 9007199254740991)
       OR (json_type(i.new_value_json,'$.forSale')='false' AND (json_type(i.new_value_json,'$.fixedPrice')='true' OR json_type(i.new_value_json,'$.priceCents')!='null' OR json_type(i.new_value_json,'$.minimumPriceCents')!='null'))
       OR (json_type(i.new_value_json,'$.fixedPrice')='true' AND (json_type(i.new_value_json,'$.forSale')!='true' OR json_type(i.new_value_json,'$.priceCents')!='integer'))
       OR (json_type(i.new_value_json,'$.priceCents')='integer' AND json_type(i.new_value_json,'$.minimumPriceCents')='integer' AND json_extract(i.new_value_json,'$.minimumPriceCents')>json_extract(i.new_value_json,'$.priceCents'))
       OR json_extract(i.new_value_json,'$.currency') NOT IN ('EUR','USD','GBP')
       OR json_type(i.new_value_json,'$.domainLanguage') NOT IN ('text','null')
       OR (json_type(i.new_value_json,'$.domainLanguage')='text' AND length(json_extract(i.new_value_json,'$.domainLanguage'))!=2)
       OR (SELECT count(*) FROM json_each(i.new_value_json))!=8))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='domain_delete' AND (
 EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
  AND (i.capability!='sedo:marketplace:write' OR i.field_path!='listing' OR i.risk_level!='standard'
       OR i.execution_mode!='automatic' OR i.inclusion_status!='included' OR i.connection_id IS NULL
       OR i.entity_id IS NULL OR i.old_value_json IS NOT json_object('provider','sedo')
       OR i.new_value_json IS NOT json_extract(i.precondition_json,'$.terms')
       OR i.entity_id IS NOT json_extract(i.new_value_json,'$.domain')
       OR json_extract(i.new_value_json,'$.action') IS NOT 'domain_delete'
       OR (SELECT count(*) FROM json_each(i.new_value_json))!=2))
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=NEW.target_count))
 OR (NEW.action='listing_plan_v2' AND (EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id AND
 (json_extract(i.precondition_json,'$.schemaVersion') IS NOT 2 OR (json_extract(i.new_value_json,'$.action') IN ('create','update','reactivate_ownership_review')) IS NOT TRUE
 OR i.entity_id IS NULL OR i.connection_id IS NULL))
 OR (SELECT count(DISTINCT entity_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)>500
 OR (SELECT count(DISTINCT connection_id) FROM operation_plan_items WHERE workspace_id=NEW.workspace_id AND plan_id=NEW.plan_id)!=1))
 OR (NEW.action='listing_plan_v2' AND EXISTS(SELECT 1 FROM afternic_controlled_acceptance_runs r JOIN operation_plan_items i ON i.workspace_id=r.workspace_id AND i.connection_id=r.connection_id WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id AND json_extract(i.precondition_json,'$.connectionIncarnationId')=r.connection_incarnation_id AND json_extract(i.precondition_json,'$.credentialGeneration')=r.credential_generation))
BEGIN SELECT RAISE(ABORT,'Marketplace approval action must match its exact targets and audit'); END;

CREATE TRIGGER afternic_listing_authorization_action BEFORE INSERT ON afternic_listing_item_authorizations
WHEN NOT EXISTS(SELECT 1 FROM afternic_listing_approvals a JOIN operation_plan_items p ON p.workspace_id=a.workspace_id AND p.plan_id=a.plan_id AND p.item_id=NEW.item_id
 WHERE a.workspace_id=NEW.workspace_id AND a.approved_operation_id=NEW.approved_operation_id AND a.operation_id=NEW.operation_id AND a.plan_id=NEW.plan_id
 AND ((a.action IN ('remove','create','update') AND json_extract(NEW.envelope_json,'$.action')=a.action
 AND json_extract(NEW.envelope_json,'$.typ')=CASE a.action WHEN 'remove' THEN 'gd.afternic-delist-item-approval.v1' ELSE 'gd.afternic-listing-write-item-approval.v1' END)
 OR (a.action='set_bin_price'
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.sellerhub-bin-price-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')=p.capability
 AND json_extract(NEW.envelope_json,'$.action')='set_bin_price'
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action='remove_listing'
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.sellerhub-delist-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')='spaceship:marketplace:write'
 AND p.capability='spaceship:marketplace:write'
 AND json_extract(NEW.envelope_json,'$.action')='remove_listing'
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action='create_listing'
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.sellerhub-create-listing-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')=p.capability
 AND json_extract(NEW.envelope_json,'$.action')='create_listing'
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action='publish_verification_txt'
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.sellerhub-dns-verification-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')=p.capability
 AND json_extract(NEW.envelope_json,'$.action')='publish_verification_txt'
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action='remove_standard'
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.atom-standard-delist-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')='atom:marketplace:write'
 AND p.capability='atom:marketplace:write'
 AND json_extract(NEW.envelope_json,'$.action')='remove_standard'
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action='add_standard'
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.atom-standard-listing-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')='atom:marketplace:write'
 AND p.capability='atom:marketplace:write'
 AND json_extract(NEW.envelope_json,'$.action')='add_standard'
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action IN ('domain_insert','domain_edit','domain_delete')
 AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND json_extract(NEW.envelope_json,'$.typ')='gd.sedo-listing-write-item-approval.v1'
 AND json_extract(NEW.envelope_json,'$.capability')='sedo:marketplace:write'
 AND p.capability='sedo:marketplace:write'
 AND json_extract(NEW.envelope_json,'$.action')=a.action
 AND json_extract(NEW.envelope_json,'$.planHash')=a.plan_hash
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count
 AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND json_extract(NEW.envelope_json,'$.sourceDeviceId')=a.source_device_id
 AND json_extract(NEW.envelope_json,'$.activeLeaseEpoch')=a.active_lease_epoch
 AND json_extract(NEW.envelope_json,'$.credentialEpoch')=a.credential_epoch
 AND json_extract(NEW.envelope_json,'$.signingKeyId')=a.signing_key_id
 AND json_extract(NEW.envelope_json,'$.signingKeyVersion')=a.signing_key_version)
 OR (a.action='listing_plan_v2' AND json_extract(NEW.envelope_json,'$.action')=json_extract(p.new_value_json,'$.action')
 AND json_extract(NEW.envelope_json,'$.targetCount')=a.target_count AND json_extract(NEW.envelope_json,'$.targetSetDigest')=a.target_set_digest
 AND ((json_extract(NEW.envelope_json,'$.action') IN ('create','update') AND json_extract(NEW.envelope_json,'$.typ')='gd.afternic-listing-plan-item-approval.v2' AND json_extract(NEW.envelope_json,'$.schemaVersion')=2
 AND json_type(NEW.envelope_json,'$.parentItemId')='null' AND json_type(NEW.envelope_json,'$.parentRequestDigest')='null')
 OR (json_extract(NEW.envelope_json,'$.action')='reactivate_ownership_review' AND json_extract(NEW.envelope_json,'$.typ')='gd.afternic-ownership-review-item-approval.v1' AND json_extract(NEW.envelope_json,'$.schemaVersion')=1
 AND EXISTS(SELECT 1 FROM afternic_ownership_review_items r WHERE r.workspace_id=NEW.workspace_id AND r.plan_id=NEW.plan_id AND r.item_id=NEW.item_id
 AND json_extract(NEW.envelope_json,'$.parentItemId') IS r.parent_item_id
 AND json_type(NEW.envelope_json,'$.parentItemId') IN ('null','text') AND json_type(NEW.envelope_json,'$.parentRequestDigest') IN ('null','text')
 AND ((r.parent_item_id IS NULL AND json_type(NEW.envelope_json,'$.parentRequestDigest')='null') OR EXISTS(SELECT 1 FROM afternic_listing_item_authorizations parent JOIN operation_attempts pa ON pa.workspace_id=parent.workspace_id AND pa.operation_id=parent.operation_id AND pa.item_id=parent.item_id WHERE parent.workspace_id=NEW.workspace_id AND parent.operation_id=NEW.operation_id AND parent.plan_id=NEW.plan_id AND parent.item_id=r.parent_item_id AND parent.request_digest=json_extract(NEW.envelope_json,'$.parentRequestDigest') AND pa.request_digest=r.parent_request_digest AND json_extract(parent.envelope_json,'$.action') IN ('create','update')))))))))
BEGIN SELECT RAISE(ABORT,'Marketplace authorization must match the exact typed item'); END;

CREATE TRIGGER afternic_listing_write_reconciliation_audit BEFORE INSERT ON afternic_listing_write_reconciliations
WHEN (NEW.audit_event_id IS NULL AND (NEW.stage='reconcile' OR NEW.outcome!='read_failed'))
 OR (NEW.audit_event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM workspace_device_audit_outbox d JOIN afternic_listing_approvals a ON a.workspace_id=d.workspace_id AND a.operation_id=NEW.operation_id
 WHERE d.workspace_id=NEW.workspace_id AND d.audit_event_id=NEW.audit_event_id
 AND json_extract(d.envelope_json,'$.targetType')=CASE a.action WHEN 'listing_plan_v2' THEN 'afternic_listing_plan_v2_attempt' ELSE 'afternic_listing_write_attempt' END
 AND ((a.action!='listing_plan_v2' AND json_extract(d.envelope_json,'$.payloadRedacted.action')=a.action) OR (a.action='listing_plan_v2' AND EXISTS(SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=a.workspace_id AND i.plan_id=a.plan_id AND i.item_id=NEW.item_id AND json_extract(d.envelope_json,'$.payloadRedacted.action')=json_extract(i.new_value_json,'$.action'))))
 AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
 AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
 AND json_extract(d.envelope_json,'$.payloadRedacted.reason') IS NEW.reason
 AND ((NEW.stage='preflight' AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='preflight_refused') OR (NEW.stage='reconcile' AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='reconciled' AND json_extract(d.envelope_json,'$.payloadRedacted.outcome')=NEW.outcome))))
BEGIN SELECT RAISE(ABORT,'Afternic write result requires exact signed audit'); END;

CREATE TRIGGER afternic_listing_fact_action BEFORE INSERT ON device_execution_fact_outbox
WHEN NOT EXISTS(SELECT 1 FROM afternic_listing_item_authorizations i JOIN afternic_listing_approvals a USING(workspace_id,approved_operation_id)
 JOIN workspace_device_audit_outbox d ON d.workspace_id=a.workspace_id AND d.audit_event_id=NEW.audit_event_id
 WHERE i.workspace_id=NEW.workspace_id AND i.operation_id=NEW.operation_id AND i.item_id=NEW.item_id AND i.attempt_id=NEW.attempt_id
 AND json_extract(NEW.envelope_json,'$.payloadRedacted.action')=json_extract(i.envelope_json,'$.action')
 AND json_extract(d.envelope_json,'$.payloadRedacted.action')=json_extract(i.envelope_json,'$.action')
 AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='dispatch_claimed'
 AND json_extract(d.envelope_json,'$.payloadRedacted.attemptId')=NEW.attempt_id
 AND (a.action!='set_bin_price' OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='sellerhub_bin_price_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='spaceship'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='spaceship'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND (a.action!='remove_listing' OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='sellerhub_delist_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='spaceship'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='spaceship'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND (a.action!='create_listing' OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='sellerhub_create_listing_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='spaceship'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='spaceship'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND (a.action!='publish_verification_txt' OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='sellerhub_dns_verification_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='cloudflare'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='cloudflare'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND (a.action!='remove_standard' OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='atom_standard_delist_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='atom'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='atom'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND (a.action!='add_standard' OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='atom_standard_listing_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='atom'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='atom'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND (a.action NOT IN ('domain_insert','domain_edit','domain_delete') OR (
  NEW.source_device_id=a.source_device_id AND NEW.active_lease_epoch=a.active_lease_epoch
  AND NEW.source_installation_digest=a.source_installation_digest
  AND d.source_device_id=NEW.source_device_id AND d.active_lease_epoch=NEW.active_lease_epoch
  AND d.source_installation_digest=NEW.source_installation_digest
  AND json_extract(d.envelope_json,'$.targetType')='sedo_listing_write_attempt'
  AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='sedo'
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=NEW.operation_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=NEW.item_id
  AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.provider')='sedo'
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
  AND json_extract(NEW.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest))
 AND json_extract(NEW.envelope_json,'$.eventType')=CASE WHEN a.action='set_bin_price' THEN 'sellerhub_bin_price_dispatch_claimed'
 WHEN a.action='remove_listing' THEN 'sellerhub_delist_dispatch_claimed'
 WHEN a.action='create_listing' THEN 'sellerhub_create_listing_dispatch_claimed'
 WHEN a.action='publish_verification_txt' THEN 'sellerhub_dns_verification_dispatch_claimed'
 WHEN a.action='remove_standard' THEN 'atom_standard_delist_dispatch_claimed'
 WHEN a.action='add_standard' THEN 'atom_standard_listing_dispatch_claimed'
 WHEN a.action IN ('domain_insert','domain_edit','domain_delete') THEN 'sedo_listing_write_dispatch_claimed'
 WHEN a.action='remove' THEN 'afternic_delist_dispatch_claimed'
 WHEN a.action IN ('create','update') THEN 'afternic_listing_write_dispatch_claimed'
 WHEN json_extract(i.envelope_json,'$.action')='reactivate_ownership_review' THEN 'afternic_ownership_review_dispatch_claimed' ELSE 'afternic_listing_plan_v2_dispatch_claimed' END)
BEGIN SELECT RAISE(ABORT,'Execution fact must match its typed approval and paired audit'); END;

CREATE TRIGGER sellerhub_delist_attempt_scope BEFORE INSERT ON operation_attempts
WHEN EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
 AND p.operation_kind='sellerhub_delist_listing')
 AND (NEW.attempt_number!=1 OR NEW.status!='queued' OR NEW.provider_request_id IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM operation_plan_items i WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id
   AND i.item_id=NEW.item_id AND i.capability='spaceship:marketplace:write' AND i.field_path='listing'
   AND i.risk_level='standard' AND i.execution_mode='automatic' AND i.inclusion_status='included'
   AND i.entity_id IS NOT NULL AND i.connection_id IS NOT NULL
   AND i.old_value_json IS json_object('listingState','onSale')
   AND i.new_value_json IS json_object('action','remove_listing')))
BEGIN SELECT RAISE(ABORT,'SellerHub delist attempt requires an approved onSale removal'); END;

CREATE TRIGGER sellerhub_delist_claim_guard BEFORE UPDATE OF status ON operation_attempts
WHEN OLD.status!=NEW.status AND NEW.status='running'
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sellerhub_delist_listing')
 AND (OLD.status!='queued' OR NOT EXISTS(SELECT 1 FROM device_execution_fact_outbox f
  WHERE f.workspace_id=NEW.workspace_id AND f.operation_id=NEW.operation_id
   AND f.item_id=NEW.item_id AND f.attempt_number=NEW.attempt_number
   AND json_extract(f.envelope_json,'$.eventType')='sellerhub_delist_dispatch_claimed'))
BEGIN SELECT RAISE(ABORT,'SellerHub delist running attempt requires a durable dispatch claim'); END;

CREATE TRIGGER sellerhub_delist_reconcile_guard
BEFORE UPDATE OF status,completed_at,error_code,retry_after ON operation_attempts
WHEN NEW.status IN ('waiting_remote','succeeded')
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sellerhub_delist_listing')
 AND (OLD.status NOT IN ('running','waiting_remote') OR NOT EXISTS(
  SELECT 1 FROM device_execution_fact_outbox f JOIN workspace_device_audit_outbox d ON d.workspace_id=f.workspace_id
  WHERE f.workspace_id=NEW.workspace_id AND f.operation_id=NEW.operation_id AND f.item_id=NEW.item_id
   AND f.attempt_number=NEW.attempt_number
   AND json_extract(f.envelope_json,'$.eventType')='sellerhub_delist_dispatch_claimed'
   AND json_extract(d.envelope_json,'$.targetType')='sellerhub_delist_attempt'
   AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='spaceship'
   AND json_extract(d.envelope_json,'$.payloadRedacted.action')='remove_listing'
   AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='reconciled'
   AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=f.operation_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=f.item_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.attemptId')=f.attempt_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactId')=f.execution_fact_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.originalExecutionFactDigest')=f.envelope_digest
   AND json_extract(d.envelope_json,'$.payloadRedacted.originalSourceDeviceId')=f.source_device_id
   AND json_extract(d.envelope_json,'$.payloadRedacted.originalActiveLeaseEpoch')=f.active_lease_epoch
   AND json_extract(d.envelope_json,'$.payloadRedacted.reason') IS NEW.error_code
   AND ((NEW.status='succeeded' AND NEW.error_code IS NULL AND json_extract(d.envelope_json,'$.payloadRedacted.outcome')='matched')
     OR (NEW.status='waiting_remote' AND (
          (NEW.error_code='postcondition_pending' AND json_extract(d.envelope_json,'$.payloadRedacted.outcome')='different')
       OR (NEW.error_code='read_failed' AND json_extract(d.envelope_json,'$.payloadRedacted.outcome')='read_failed'))))))
BEGIN SELECT RAISE(ABORT,'SellerHub delist result requires an exact read of the original claim'); END;

CREATE TRIGGER sellerhub_delist_result_edges
BEFORE UPDATE OF status ON operation_attempts
WHEN OLD.status!=NEW.status
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sellerhub_delist_listing')
 AND NOT ((OLD.status='queued' AND NEW.status IN ('running','failed_final'))
      OR (OLD.status IN ('running','waiting_remote') AND NEW.status IN ('waiting_remote','succeeded')))
BEGIN SELECT RAISE(ABORT,'SellerHub delist cannot repeat a claimed removal'); END;

CREATE TRIGGER sellerhub_delist_refusal_guard
BEFORE UPDATE OF status ON operation_attempts
WHEN OLD.status!=NEW.status AND NEW.status='failed_final'
 AND EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=NEW.workspace_id AND p.plan_id=NEW.plan_id
   AND p.operation_kind='sellerhub_delist_listing')
 AND (
  OLD.status!='queued'
  OR EXISTS(SELECT 1 FROM device_execution_fact_outbox f WHERE f.workspace_id=NEW.workspace_id
    AND f.operation_id=NEW.operation_id AND f.item_id=NEW.item_id AND f.attempt_number=OLD.attempt_number)
  OR NOT EXISTS(SELECT 1 FROM workspace_device_audit_outbox d
   JOIN afternic_listing_item_authorizations i ON i.workspace_id=d.workspace_id AND i.operation_id=NEW.operation_id
     AND i.item_id=NEW.item_id AND i.attempt_number=NEW.attempt_number
   WHERE d.workspace_id=NEW.workspace_id AND json_extract(d.envelope_json,'$.targetType')='sellerhub_delist_attempt'
     AND json_extract(d.envelope_json,'$.payloadRedacted.provider')='spaceship'
     AND json_extract(d.envelope_json,'$.payloadRedacted.action')='remove_listing'
     AND json_extract(d.envelope_json,'$.payloadRedacted.stage')='preflight_refused'
     AND json_extract(d.envelope_json,'$.payloadRedacted.attemptId')=i.attempt_id
     AND json_extract(d.envelope_json,'$.payloadRedacted.operationId')=i.operation_id
     AND json_extract(d.envelope_json,'$.payloadRedacted.operationItemId')=i.item_id
     AND json_extract(d.envelope_json,'$.payloadRedacted.requestDigest')=i.request_digest
     AND json_extract(d.envelope_json,'$.payloadRedacted.approvalEnvelopeDigest')=i.envelope_digest
     AND json_extract(d.envelope_json,'$.payloadRedacted.reason')=NEW.error_code))
BEGIN SELECT RAISE(ABORT,'SellerHub delist refusal requires signed preflight evidence'); END;

CREATE TRIGGER sellerhub_delist_attempt_identity BEFORE UPDATE ON operation_attempts
WHEN EXISTS(SELECT 1 FROM operation_plans p WHERE p.workspace_id=OLD.workspace_id AND p.plan_id=OLD.plan_id
 AND p.operation_kind='sellerhub_delist_listing')
 AND (NEW.workspace_id IS NOT OLD.workspace_id OR NEW.operation_id IS NOT OLD.operation_id
  OR NEW.plan_id IS NOT OLD.plan_id OR NEW.item_id IS NOT OLD.item_id
  OR NEW.attempt_number IS NOT OLD.attempt_number OR NEW.request_digest IS NOT OLD.request_digest
  OR (OLD.started_at IS NOT NULL AND NEW.started_at IS NOT OLD.started_at)
  OR NEW.provider_request_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'SellerHub delist attempt identity is immutable'); END;

CREATE TABLE spaceship_sellerhub_immediate_anchors (
    workspace_id TEXT NOT NULL,
    observation_run_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    anchor_scan_rowid INTEGER NOT NULL CHECK (anchor_scan_rowid >= 1),
    PRIMARY KEY (workspace_id, observation_run_id),
    FOREIGN KEY (workspace_id, observation_run_id)
      REFERENCES provider_observation_runs(workspace_id, observation_run_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT
  ) STRICT;

CREATE TRIGGER spaceship_sellerhub_immediate_anchors_no_update
BEFORE UPDATE ON spaceship_sellerhub_immediate_anchors
BEGIN
  SELECT RAISE(ABORT, 'SellerHub immediate anchor is immutable');
END;

CREATE TRIGGER spaceship_sellerhub_immediate_anchors_no_delete
BEFORE DELETE ON spaceship_sellerhub_immediate_anchors
BEGIN
  SELECT RAISE(ABORT, 'SellerHub immediate anchor deletion is unavailable');
END;

CREATE TRIGGER sales_listing_generation_sellerhub_anchor_insert
AFTER INSERT ON spaceship_sellerhub_immediate_anchors
BEGIN
  UPDATE sales_listing_generation SET generation=generation+1 WHERE singleton=1;
END;

DROP TRIGGER spaceship_sellerhub_observation_scope;
CREATE TRIGGER spaceship_sellerhub_observation_scope
BEFORE INSERT ON marketplace_listing_observations
WHEN (
  NEW.sellerhub_asset_generation IS NOT NULL OR EXISTS (
    SELECT 1 FROM provider_observation_runs r
    WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
      AND r.connector_version IN (
        'spaceship-sellerhub-v1',
        'spaceship-sellerhub-bin-v1',
        'spaceship-sellerhub-create-v1',
        'spaceship-sellerhub-delist-v1'
      )
  )
) AND NOT (
  EXISTS (
    SELECT 1 FROM spaceship_sellerhub_pending_scans p
    JOIN provider_observation_runs r ON r.workspace_id=p.workspace_id AND r.observation_run_id=p.request_id
      AND r.connection_id=p.connection_id AND r.connector_version='spaceship-sellerhub-v1' AND r.status='running'
    JOIN domain_assets a ON a.workspace_id=p.workspace_id AND a.entity_id=NEW.entity_id
      AND a.entity_generation=NEW.sellerhub_asset_generation AND a.deleted_at IS NULL
    WHERE p.workspace_id=NEW.workspace_id AND p.connection_id=NEW.binding_connection_id
      AND p.request_id=NEW.observation_run_id
  )
  OR (
    NEW.marketplace_kind='spaceship'
    AND NOT EXISTS (SELECT 1 FROM device_handoff_barriers WHERE workspace_id=NEW.workspace_id)
    AND EXISTS (
      SELECT 1 FROM provider_observation_runs r
      JOIN spaceship_sellerhub_connections s ON s.workspace_id=r.workspace_id AND s.connection_id=r.connection_id
      JOIN local_provider_connections c ON c.workspace_id=s.workspace_id AND c.connection_id=s.connection_id
      JOIN domain_assets a ON a.workspace_id=NEW.workspace_id AND a.entity_id=NEW.entity_id
        AND a.entity_generation=NEW.sellerhub_asset_generation AND a.deleted_at IS NULL
      JOIN operation_attempts oa ON oa.workspace_id=NEW.workspace_id AND oa.status='succeeded'
        AND oa.completed_at=NEW.observed_at
      JOIN operation_plans op ON op.workspace_id=oa.workspace_id AND op.plan_id=oa.plan_id
        AND (
          (r.connector_version='spaceship-sellerhub-bin-v1' AND op.operation_kind='sellerhub_bin_price')
          OR (r.connector_version='spaceship-sellerhub-create-v1' AND op.operation_kind='sellerhub_create_listing')
          OR (
            r.connector_version='spaceship-sellerhub-delist-v1'
            AND op.operation_kind='sellerhub_delist_listing'
            AND NEW.listing_status='unlisted'
            AND NEW.asking_price_currency IS NULL
            AND NEW.asking_price_amount IS NULL
          )
        )
      JOIN operation_plan_items oi ON oi.workspace_id=oa.workspace_id AND oi.plan_id=oa.plan_id
        AND oi.item_id=oa.item_id AND oi.connection_id=NEW.binding_connection_id AND oi.entity_id=NEW.entity_id
      WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
        AND r.connection_id=NEW.binding_connection_id AND r.observation_capability='marketplace'
        AND r.status='running'
        AND s.state='active' AND s.purged_at IS NULL
        AND c.connection_incarnation_id=s.incarnation_id AND c.provider_kind='spaceship'
        AND json(c.capabilities_json) IN ('["marketplace"]', '["marketplace","registrar"]')
        AND c.deleted_at IS NULL AND c.revoked_at IS NULL
        AND c.credential_use_state='active' AND c.lifecycle_status='active' AND c.validation_status='valid'
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'SellerHub observation requires the current request and asset generation'); END;

DROP VIEW marketplace_listing_observations_read_facts;
CREATE VIEW marketplace_listing_observations_read_facts AS
SELECT candidates.*,row_number() OVER (
 PARTITION BY workspace_id,entity_id,marketplace_kind,observation_connection_id
 ORDER BY binding_current DESC,(binding_current=0 AND binding_resource_digest IS NOT NULL AND listing_status='unlisted' AND binding_fresh=1) DESC,
          CASE WHEN marketplace_kind='afternic' OR sellerhub_asset_generation IS NOT NULL OR sedo_asset_generation IS NOT NULL THEN observation_run_order ELSE 0 END DESC, observed_at DESC,
          listing_observation_id DESC) AS connection_rank
FROM (
 SELECT m.*,r.connection_id AS observation_connection_id,r.rowid AS observation_run_order,
 CASE WHEN m.binding_connection_id IS NULL THEN m.binding_resource_digest IS NULL AND m.binding_generation IS NULL
 ELSE b.connection_id IS NOT NULL AND b.provider_kind=m.marketplace_kind AND b.resource_label=m.entity_id AND r.connection_id=m.binding_connection_id END AS binding_valid,
 coalesce(b.validation_status!='detached' AND b.binding_generation=m.binding_generation,0) AS binding_current,
 CASE WHEN r.connector_version='spaceship-sellerhub-v1' THEN coalesce(
   b.binding_generation=m.binding_generation AND b.validation_status IN ('verified','unverified')
   AND c.lifecycle_status='active' AND c.deleted_at IS NULL AND c.revoked_at IS NULL
   AND c.validation_status='valid' AND c.credential_use_state='active'
   AND EXISTS (
     SELECT 1 FROM domain_assets a
     WHERE a.workspace_id=m.workspace_id AND a.entity_id=m.entity_id AND a.deleted_at IS NULL
       AND a.entity_generation=m.sellerhub_asset_generation
   )
   AND m.observation_run_id=(
     SELECT scan.observation_run_id FROM spaceship_sellerhub_scans scan
     WHERE scan.workspace_id=m.workspace_id AND scan.connection_id=m.binding_connection_id
     ORDER BY scan.rowid DESC LIMIT 1
   ),0)
 WHEN r.connector_version='spaceship-sellerhub-bin-v1' THEN coalesce(
   b.binding_generation=m.binding_generation AND b.validation_status IN ('verified','unverified')
   AND c.lifecycle_status='active' AND c.deleted_at IS NULL AND c.revoked_at IS NULL
   AND c.validation_status='valid' AND c.credential_use_state='active'
   AND EXISTS (
     SELECT 1 FROM domain_assets a
     WHERE a.workspace_id=m.workspace_id AND a.entity_id=m.entity_id AND a.deleted_at IS NULL
       AND a.entity_generation=m.sellerhub_asset_generation
   )
   AND EXISTS (
     SELECT 1 FROM spaceship_sellerhub_scans latest
     JOIN provider_observation_runs scan_run
       ON scan_run.workspace_id=latest.workspace_id
      AND scan_run.observation_run_id=latest.observation_run_id
     WHERE latest.workspace_id=m.workspace_id
       AND latest.connection_id=m.binding_connection_id
       AND latest.rowid=(
         SELECT max(s2.rowid) FROM spaceship_sellerhub_scans s2
         WHERE s2.workspace_id=m.workspace_id AND s2.connection_id=m.binding_connection_id
       )
       AND scan_run.rowid < r.rowid
   ),0)
 WHEN r.connector_version='spaceship-sellerhub-create-v1' THEN coalesce(
   b.binding_generation=m.binding_generation AND b.validation_status IN ('verified','unverified')
   AND c.lifecycle_status='active' AND c.deleted_at IS NULL AND c.revoked_at IS NULL
   AND c.validation_status='valid' AND c.credential_use_state='active'
   AND EXISTS (
     SELECT 1 FROM domain_assets a
     WHERE a.workspace_id=m.workspace_id AND a.entity_id=m.entity_id AND a.deleted_at IS NULL
       AND a.entity_generation=m.sellerhub_asset_generation
   )
   AND EXISTS (
     SELECT 1 FROM spaceship_sellerhub_immediate_anchors anchor
     JOIN spaceship_sellerhub_scans latest
       ON latest.workspace_id=anchor.workspace_id
      AND latest.connection_id=anchor.connection_id
     WHERE anchor.workspace_id=m.workspace_id
       AND anchor.observation_run_id=m.observation_run_id
       AND anchor.connection_id=m.binding_connection_id
       AND latest.rowid=(
         SELECT max(s2.rowid) FROM spaceship_sellerhub_scans s2
         WHERE s2.workspace_id=m.workspace_id AND s2.connection_id=m.binding_connection_id
       )
       AND latest.rowid=anchor.anchor_scan_rowid
   ),0)
 WHEN r.connector_version='spaceship-sellerhub-delist-v1' THEN coalesce(
   b.validation_status='detached' AND m.listing_status='unlisted'
   AND b.binding_generation=m.binding_generation
   AND c.lifecycle_status='active' AND c.deleted_at IS NULL AND c.revoked_at IS NULL
   AND c.validation_status='valid' AND c.credential_use_state='active'
   AND EXISTS (
     SELECT 1 FROM domain_assets a
     WHERE a.workspace_id=m.workspace_id AND a.entity_id=m.entity_id AND a.deleted_at IS NULL
       AND a.entity_generation=m.sellerhub_asset_generation
   )
   AND NOT EXISTS (
     SELECT 1 FROM domain_asset_provider_bindings newer
     WHERE newer.workspace_id=b.workspace_id AND newer.entity_id=b.entity_id
       AND newer.connection_id=b.connection_id AND newer.resource_kind='listing'
       AND newer.binding_generation > b.binding_generation
   ),0)
 WHEN r.connector_version='sedo-marketplace-v1' THEN coalesce(
   b.binding_generation=m.binding_generation AND b.validation_status IN ('verified','unverified')
   AND c.lifecycle_status='active' AND c.deleted_at IS NULL AND c.revoked_at IS NULL
   AND c.validation_status='valid' AND c.credential_use_state='active'
   AND EXISTS (
     SELECT 1 FROM domain_assets a
     WHERE a.workspace_id=m.workspace_id AND a.entity_id=m.entity_id AND a.deleted_at IS NULL
       AND a.entity_generation=m.sedo_asset_generation
   )
   AND m.observation_run_id=(
     SELECT scan.observation_run_id FROM sedo_marketplace_scans scan
     WHERE scan.workspace_id=m.workspace_id AND scan.connection_id=m.binding_connection_id
     ORDER BY scan.rowid DESC LIMIT 1
   ),0)
 WHEN m.binding_connection_id IS NULL THEN 1 ELSE coalesce(
 b.binding_generation=m.binding_generation AND c.lifecycle_status='active' AND c.deleted_at IS NULL
 AND c.validation_status='valid' AND c.credential_use_state='active' AND (
 (b.validation_status IN ('verified','unverified') AND NOT (
   m.marketplace_kind='afternic' AND m.listing_status IN ('active','reserved','draft','suspended')
   AND EXISTS (
     SELECT 1 FROM afternic_inventory_scans scan
     WHERE scan.workspace_id=m.workspace_id AND scan.connection_id=m.binding_connection_id
       AND scan.credential_generation=m.binding_generation
       AND scan.scan_id=(
         SELECT newest.scan_id FROM afternic_inventory_scans newest
         WHERE newest.workspace_id=m.workspace_id AND newest.connection_id=m.binding_connection_id
           AND newest.credential_generation=m.binding_generation
         ORDER BY newest.rowid DESC LIMIT 1
       )
       AND scan.observation_run_id IS NOT m.observation_run_id
       AND CASE WHEN scan.freshness_anchor_run_id='' THEN 0
         WHEN coalesce(scan.freshness_anchor_run_id,scan.observation_run_id) IS NULL
         THEN scan.completed_at >= m.observed_at
         ELSE EXISTS (
         SELECT 1 FROM provider_observation_runs scanned
         WHERE scanned.workspace_id=scan.workspace_id
           AND scanned.observation_run_id=coalesce(scan.freshness_anchor_run_id,scan.observation_run_id)
           AND scanned.rowid >= r.rowid
       ) END
   )
 )) OR (b.validation_status='detached' AND m.listing_status='unlisted' AND EXISTS(
 SELECT 1 FROM afternic_delist_reconciliations d JOIN operation_plan_items i
 ON i.workspace_id=d.workspace_id AND i.plan_id=d.plan_id AND i.item_id=d.item_id
 JOIN afternic_connection_publications p ON p.workspace_id=i.workspace_id AND p.connection_id=i.connection_id
 AND p.connection_incarnation_id=json_extract(i.precondition_json,'$.connectionIncarnationId')
 AND p.credential_generation=json_extract(i.precondition_json,'$.credentialGeneration') AND p.publication_state='active'
 WHERE d.workspace_id=m.workspace_id AND d.listing_observation_id=m.listing_observation_id AND d.outcome='absent'
 AND p.connection_incarnation_id=c.connection_incarnation_id
 AND b.observation_digest=m.provider_version_token
 AND NOT EXISTS(SELECT 1 FROM domain_asset_provider_bindings newer WHERE newer.workspace_id=b.workspace_id AND newer.entity_id=b.entity_id AND newer.connection_id=b.connection_id AND newer.resource_kind='listing' AND newer.resource_binding_digest!=b.resource_binding_digest AND newer.local_commit_sequence>b.local_commit_sequence)
 AND json_extract(i.precondition_json,'$.bindingDigest')=m.binding_resource_digest
 AND json_extract(i.precondition_json,'$.bindingGeneration')=m.binding_generation))),0) END AS binding_fresh
 FROM marketplace_listing_observations m JOIN provider_observation_runs r
 ON r.workspace_id=m.workspace_id AND r.observation_run_id=m.observation_run_id
 JOIN local_provider_connections c ON c.workspace_id=r.workspace_id AND c.connection_id=r.connection_id
 LEFT JOIN domain_asset_provider_bindings b
   ON b.workspace_id=m.workspace_id
  AND b.entity_id=m.entity_id
  AND b.resource_kind='listing'
  AND b.connection_id=m.binding_connection_id
  AND b.resource_binding_digest=m.binding_resource_digest
  AND (
    b.binding_generation=m.binding_generation
    OR NOT EXISTS (
      SELECT 1 FROM domain_asset_provider_bindings exact_b
      WHERE exact_b.workspace_id=m.workspace_id
        AND exact_b.entity_id=m.entity_id
        AND exact_b.resource_kind='listing'
        AND exact_b.connection_id=m.binding_connection_id
        AND exact_b.resource_binding_digest=m.binding_resource_digest
        AND exact_b.binding_generation=m.binding_generation
    )
  )
 WHERE m.confirmed=1
) candidates;
