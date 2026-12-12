-- Forward migration: allow SellerHub binding replacement to revisit a prior resource digest at a
-- higher binding_generation without reviving detached rows, and admit/project verified single-domain
-- BIN updates (`spaceship-sellerhub-bin-v1`) immediately before the background full scan settles.

CREATE TABLE domain_asset_provider_bindings_next (
    workspace_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    provider_kind TEXT NOT NULL CHECK (length(provider_kind) BETWEEN 1 AND 64),
    resource_kind TEXT NOT NULL CHECK (resource_kind IN ('zone', 'registration', 'listing')),
    resource_binding_digest TEXT NOT NULL CHECK (
      length(resource_binding_digest) = 64
      AND resource_binding_digest NOT GLOB '*[^0-9a-f]*'
    ),
    observation_digest TEXT NOT NULL CHECK (
      length(observation_digest) = 64
      AND observation_digest NOT GLOB '*[^0-9a-f]*'
    ),
    resource_label TEXT NOT NULL CHECK (
      length(resource_label) BETWEEN 1 AND 253
      AND resource_label = lower(resource_label)
      AND resource_label NOT GLOB '*[[:cntrl:]]'
    ),
    binding_generation INTEGER NOT NULL CHECK (binding_generation BETWEEN 1 AND 9007199254740991),
    local_commit_sequence INTEGER NOT NULL CHECK (local_commit_sequence BETWEEN 1 AND 9007199254740991),
    validation_status TEXT NOT NULL CHECK (
      validation_status IN ('unverified', 'verified', 'stale', 'conflicted', 'detached')
    ),
    verified_at TEXT,
    last_observed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, entity_id, resource_kind, connection_id, resource_binding_digest, binding_generation),
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT,
    CHECK ((validation_status = 'verified') = (verified_at IS NOT NULL)),
    CHECK (validation_status = 'detached' OR updated_at >= created_at)
  ) STRICT;

INSERT INTO domain_asset_provider_bindings_next SELECT * FROM domain_asset_provider_bindings;
DROP VIEW marketplace_listing_observations_read_facts;
DROP TRIGGER local_provider_connections_bound_platform_immutable;
DROP TRIGGER marketplace_listing_binding_insert_shape;
DROP TRIGGER afternic_ownership_claim_scope;
DROP TRIGGER atom_standard_observation_scope;
DROP TABLE domain_asset_provider_bindings;
ALTER TABLE domain_asset_provider_bindings_next RENAME TO domain_asset_provider_bindings;

CREATE UNIQUE INDEX domain_asset_provider_bindings_singleton
  ON domain_asset_provider_bindings(workspace_id, entity_id, resource_kind)
  WHERE resource_kind = 'registration';

CREATE UNIQUE INDEX domain_asset_provider_bindings_zone_identity
  ON domain_asset_provider_bindings(workspace_id, entity_id, resource_kind, connection_id, resource_binding_digest)
  WHERE resource_kind = 'zone';

CREATE UNIQUE INDEX domain_asset_provider_bindings_live_zone
  ON domain_asset_provider_bindings(workspace_id, entity_id)
  WHERE resource_kind = 'zone' AND validation_status != 'detached';

CREATE UNIQUE INDEX domain_asset_provider_bindings_live_listing
  ON domain_asset_provider_bindings(workspace_id, entity_id, connection_id)
  WHERE resource_kind = 'listing' AND validation_status != 'detached';

-- One live Listing resource identity cannot name two local domains under the same account.
CREATE UNIQUE INDEX domain_asset_provider_bindings_listing_resource
  ON domain_asset_provider_bindings(workspace_id, connection_id, resource_binding_digest)
  WHERE resource_kind = 'listing' AND validation_status != 'detached';

CREATE INDEX domain_asset_provider_bindings_by_connection
  ON domain_asset_provider_bindings(workspace_id, connection_id, resource_kind, entity_id);

CREATE INDEX domain_asset_provider_bindings_by_resource
  ON domain_asset_provider_bindings(
    workspace_id, connection_id, resource_kind, resource_binding_digest, entity_id
  );

CREATE TRIGGER domain_asset_provider_bindings_identity_immutable
BEFORE UPDATE ON domain_asset_provider_bindings
WHEN NEW.workspace_id IS NOT OLD.workspace_id
  OR NEW.entity_id IS NOT OLD.entity_id
  OR NEW.connection_id IS NOT OLD.connection_id
  OR NEW.provider_kind IS NOT OLD.provider_kind
  OR NEW.resource_kind IS NOT OLD.resource_kind
  OR NEW.resource_binding_digest IS NOT OLD.resource_binding_digest
  OR NEW.resource_label IS NOT OLD.resource_label
BEGIN
  SELECT RAISE(ABORT, 'provider binding identity is immutable');
END;

CREATE TRIGGER domain_asset_provider_bindings_no_delete
BEFORE DELETE ON domain_asset_provider_bindings
BEGIN
  SELECT RAISE(ABORT, 'provider binding deletion is unavailable');
END;

CREATE TRIGGER domain_asset_provider_bindings_platform_matches_connection
BEFORE INSERT ON domain_asset_provider_bindings
WHEN NEW.provider_kind IS NOT (
  SELECT c.provider_kind FROM local_provider_connections c
  WHERE c.workspace_id = NEW.workspace_id AND c.connection_id = NEW.connection_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider binding platform must match its connection');
END;

CREATE TRIGGER local_provider_connections_bound_platform_immutable
BEFORE UPDATE OF provider_kind ON local_provider_connections
WHEN NEW.provider_kind IS NOT OLD.provider_kind AND EXISTS (
  SELECT 1 FROM domain_asset_provider_bindings b
  WHERE b.workspace_id = OLD.workspace_id AND b.connection_id = OLD.connection_id
)
BEGIN
  SELECT RAISE(ABORT, 'a bound connection platform is immutable');
END;

CREATE TRIGGER listing_binding_detachment_permanent
BEFORE UPDATE ON domain_asset_provider_bindings
WHEN OLD.resource_kind='listing' AND OLD.validation_status='detached'
  AND NEW.validation_status!='detached'
BEGIN SELECT RAISE(ABORT, 'detached Listing identity cannot be revived'); END;

CREATE TRIGGER listing_binding_generation_monotonic
BEFORE UPDATE OF binding_generation ON domain_asset_provider_bindings
WHEN OLD.resource_kind='listing' AND NEW.binding_generation < OLD.binding_generation
BEGIN SELECT RAISE(ABORT, 'Listing binding generation cannot regress'); END;

CREATE TRIGGER zone_binding_generation_monotonic
BEFORE UPDATE OF binding_generation ON domain_asset_provider_bindings
WHEN OLD.resource_kind = 'zone' AND NEW.binding_generation < OLD.binding_generation
BEGIN
  SELECT RAISE(ABORT, 'Zone binding generation cannot regress');
END;

CREATE TRIGGER sales_listing_generation_binding_insert
AFTER INSERT ON domain_asset_provider_bindings WHEN NEW.resource_kind='listing'
BEGIN UPDATE sales_listing_generation SET generation=generation+1 WHERE singleton=1; END;

CREATE TRIGGER sales_listing_generation_binding_update
AFTER UPDATE ON domain_asset_provider_bindings
WHEN OLD.resource_kind='listing' AND (NEW.binding_generation IS NOT OLD.binding_generation
  OR NEW.validation_status IS NOT OLD.validation_status)
BEGIN UPDATE sales_listing_generation SET generation=generation+1 WHERE singleton=1; END;

CREATE TRIGGER marketplace_listing_binding_insert_shape
BEFORE INSERT ON marketplace_listing_observations
WHEN ((NEW.binding_connection_id IS NULL) != (NEW.binding_resource_digest IS NULL))
  OR ((NEW.binding_connection_id IS NULL) != (NEW.binding_generation IS NULL))
  OR (NEW.binding_connection_id IS NULL AND EXISTS (
    SELECT 1 FROM provider_observation_runs r JOIN local_provider_connections c
      ON c.workspace_id=r.workspace_id AND c.connection_id=r.connection_id
    WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
      AND c.provider_kind='afternic'))
  OR (NEW.binding_connection_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM domain_asset_provider_bindings b JOIN provider_observation_runs r
      ON r.workspace_id=b.workspace_id AND r.connection_id=b.connection_id
    JOIN domain_assets a ON a.workspace_id=b.workspace_id AND a.entity_id=b.entity_id
    WHERE b.workspace_id=NEW.workspace_id AND b.entity_id=NEW.entity_id
      AND b.connection_id=NEW.binding_connection_id AND b.resource_kind='listing'
      AND b.resource_binding_digest=NEW.binding_resource_digest
      AND b.binding_generation=NEW.binding_generation AND b.provider_kind=NEW.marketplace_kind
      AND b.resource_label=NEW.entity_id AND b.validation_status!='detached'
      AND a.deleted_at IS NULL AND r.observation_run_id=NEW.observation_run_id))
BEGIN SELECT RAISE(ABORT, 'listing observation requires its exact live binding'); END;

CREATE TRIGGER afternic_ownership_claim_scope BEFORE INSERT ON afternic_ownership_review_claims
WHEN NOT EXISTS(SELECT 1 FROM afternic_ownership_review_items i
 JOIN operation_attempts a ON a.workspace_id=i.workspace_id AND a.plan_id=i.plan_id AND a.item_id=i.item_id
 JOIN operation_plans p ON p.workspace_id=i.workspace_id AND p.plan_id=i.plan_id
 JOIN operations o ON o.workspace_id=a.workspace_id AND o.operation_id=a.operation_id AND o.plan_id=a.plan_id
 JOIN domain_assets d ON d.workspace_id=i.workspace_id AND d.entity_id=i.domain
 JOIN local_provider_connections c ON c.workspace_id=i.workspace_id AND c.connection_id=i.connection_id
 JOIN afternic_connection_publications k ON k.workspace_id=i.workspace_id AND k.connection_id=i.connection_id AND k.credential_generation=i.credential_generation
 JOIN domain_asset_provider_bindings b ON b.workspace_id=i.workspace_id AND b.entity_id=i.domain AND b.connection_id=i.connection_id
 JOIN marketplace_listing_observations m ON m.workspace_id=b.workspace_id AND m.entity_id=b.entity_id AND m.binding_connection_id=b.connection_id AND m.binding_resource_digest=b.resource_binding_digest AND m.binding_generation=b.binding_generation
 JOIN afternic_listing_details l ON l.workspace_id=m.workspace_id AND l.listing_observation_id=m.listing_observation_id
 JOIN provider_observation_runs r ON r.workspace_id=m.workspace_id AND r.observation_run_id=m.observation_run_id
 WHERE i.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id AND i.item_id=NEW.item_id
 AND i.domain=NEW.domain AND i.connection_id=NEW.connection_id
 AND a.operation_id=NEW.operation_id AND a.attempt_number=1 AND a.status='queued' AND p.phase='executing' AND o.phase='running'
 AND d.entity_generation=i.entity_generation AND d.lifecycle_status='active'
 AND c.connection_incarnation_id=i.connection_incarnation_id AND c.lifecycle_status='active' AND c.credential_use_state='active' AND c.validation_status='valid' AND c.revoked_at IS NULL AND c.deleted_at IS NULL
 AND k.connection_incarnation_id=i.connection_incarnation_id AND k.credential_public_proof=i.credential_public_proof AND k.publication_state='active'
 AND b.resource_kind='listing' AND b.resource_binding_digest=NEW.resource_binding_digest AND b.binding_generation=NEW.binding_generation
 AND b.binding_generation=i.credential_generation AND b.validation_status IN ('verified','unverified')
 AND (i.binding_digest IS NULL OR i.binding_digest=b.resource_binding_digest)
 AND m.listing_observation_id=NEW.listing_observation_id AND m.observed_at=NEW.preflight_observed_at
 AND m.provider_version_token=NEW.preflight_observation_digest AND m.provider_version_token=b.observation_digest
 AND m.confirmed=1 AND m.observation_availability='available' AND m.evidence_status='confirmed'
 AND l.provider_status='OWNERSHIP_REVIEW' AND r.connection_id=i.connection_id AND r.status='succeeded'
 AND NOT EXISTS(SELECT 1 FROM sync_domain_asset_provisional_re_adds x WHERE x.workspace_id=i.workspace_id AND x.entity_id=i.domain)
 AND (i.parent_item_id IS NULL OR EXISTS(SELECT 1 FROM operation_attempts parent
 JOIN afternic_listing_write_reconciliations pr ON pr.workspace_id=parent.workspace_id AND pr.operation_id=parent.operation_id AND pr.item_id=parent.item_id
 JOIN marketplace_listing_observations pm ON pm.workspace_id=pr.workspace_id AND pm.listing_observation_id=pr.listing_observation_id
 JOIN afternic_listing_details pd ON pd.workspace_id=pm.workspace_id AND pd.listing_observation_id=pm.listing_observation_id
 WHERE parent.workspace_id=i.workspace_id AND parent.plan_id=i.plan_id AND parent.operation_id=a.operation_id AND parent.item_id=i.parent_item_id
 AND parent.request_digest=i.parent_request_digest AND pr.stage='reconcile' AND pr.fields_matched=1
 AND pr.sequence=(SELECT max(n.sequence) FROM afternic_listing_write_reconciliations n WHERE n.workspace_id=pr.workspace_id AND n.operation_id=pr.operation_id AND n.item_id=pr.item_id)
 AND pm.entity_id=i.domain AND pm.binding_connection_id=i.connection_id AND pm.binding_resource_digest=b.resource_binding_digest AND pm.binding_generation=b.binding_generation
 AND pd.provider_created_at=l.provider_created_at)))
 OR EXISTS(SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id=NEW.workspace_id)
 OR EXISTS(SELECT 1 FROM afternic_controlled_acceptance_runs r JOIN afternic_ownership_review_items i ON i.workspace_id=r.workspace_id AND i.connection_id=r.connection_id AND i.connection_incarnation_id=r.connection_incarnation_id AND i.credential_generation=r.credential_generation WHERE r.workspace_id=NEW.workspace_id AND i.plan_id=NEW.plan_id AND i.item_id=NEW.item_id)
BEGIN SELECT RAISE(ABORT,'ownership review claim requires fresh exact binding and parent'); END;

CREATE TRIGGER atom_standard_observation_scope
BEFORE INSERT ON marketplace_listing_observations
WHEN NEW.atom_standard_asset_generation IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM atom_marketplace_pending_scans p
    JOIN provider_observation_runs r ON r.workspace_id=p.workspace_id AND r.observation_run_id=p.request_id
      AND r.connection_id=p.connection_id AND r.connector_version='atom-seller-v1' AND r.status='running'
    JOIN domain_assets a ON a.workspace_id=p.workspace_id AND a.entity_id=NEW.entity_id
      AND a.entity_generation=NEW.atom_standard_asset_generation AND a.deleted_at IS NULL
    JOIN domain_asset_provider_bindings b ON b.workspace_id=a.workspace_id AND b.entity_id=a.entity_id
      AND b.connection_id=p.connection_id AND b.provider_kind='atom' AND b.resource_kind='listing'
      AND b.resource_binding_digest=NEW.binding_resource_digest AND b.binding_generation=NEW.binding_generation
      AND b.validation_status IN ('verified','unverified')
    WHERE p.workspace_id=NEW.workspace_id AND p.connection_id=NEW.binding_connection_id
      AND p.request_id=NEW.observation_run_id
)
BEGIN SELECT RAISE(ABORT, 'Standard observation requires the current Atom scan and listing'); END;

DROP TRIGGER spaceship_sellerhub_observation_scope;
CREATE TRIGGER spaceship_sellerhub_observation_scope
BEFORE INSERT ON marketplace_listing_observations
WHEN (
  NEW.sellerhub_asset_generation IS NOT NULL OR EXISTS (
    SELECT 1 FROM provider_observation_runs r
    WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
      AND r.connector_version IN ('spaceship-sellerhub-v1', 'spaceship-sellerhub-bin-v1')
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
        AND op.operation_kind='sellerhub_bin_price'
      JOIN operation_plan_items oi ON oi.workspace_id=oa.workspace_id AND oi.plan_id=oa.plan_id
        AND oi.item_id=oa.item_id AND oi.connection_id=NEW.binding_connection_id AND oi.entity_id=NEW.entity_id
      WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
        AND r.connection_id=NEW.binding_connection_id AND r.observation_capability='marketplace'
        AND r.connector_version='spaceship-sellerhub-bin-v1' AND r.status='running'
        AND s.state='active' AND s.purged_at IS NULL
        AND c.connection_incarnation_id=s.incarnation_id AND c.provider_kind='spaceship'
        AND json(c.capabilities_json) IN ('["marketplace"]', '["marketplace","registrar"]')
        AND c.deleted_at IS NULL AND c.revoked_at IS NULL
        AND c.credential_use_state='active' AND c.lifecycle_status='active' AND c.validation_status='valid'
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'SellerHub observation requires the current request and asset generation'); END;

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

CREATE TRIGGER sales_listing_generation_sellerhub_bin_insert
AFTER INSERT ON marketplace_listing_observations
WHEN NEW.sellerhub_asset_generation IS NOT NULL
BEGIN
  UPDATE sales_listing_generation SET generation=generation+1 WHERE singleton=1;
END;
