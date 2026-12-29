-- ADR-0036 Unified Provider Connections, Role Scans, Zone Inventory, Delegation & Immediate Projection.
-- Replaces the 8 per-platform connection/scan/zone schemas while keeping all secrets outside SQLCipher.

DROP TABLE provider_credential_versions;
ALTER TABLE local_provider_connections DROP COLUMN provider_account_id;

ALTER TABLE local_provider_connections ADD COLUMN connection_incarnation_id TEXT NOT NULL DEFAULT '';
ALTER TABLE local_provider_connections ADD COLUMN credential_generation INTEGER NOT NULL DEFAULT 1
  CHECK (credential_generation BETWEEN 1 AND 9007199254740991);
ALTER TABLE local_provider_connections ADD COLUMN credential_use_state TEXT NOT NULL DEFAULT 'inactive'
  CHECK (credential_use_state IN ('inactive', 'pending', 'active', 'rotating', 'revoking', 'revoked'));
ALTER TABLE local_provider_connections ADD COLUMN account_fingerprint TEXT
  CHECK (account_fingerprint IS NULL OR (length(account_fingerprint) = 64 AND account_fingerprint NOT GLOB '*[^0-9a-f]*'));
ALTER TABLE local_provider_connections ADD COLUMN credential_proof TEXT
  CHECK (credential_proof IS NULL OR (length(credential_proof) BETWEEN 32 AND 160 AND credential_proof NOT GLOB '*[^A-Za-z0-9_-]*'));
ALTER TABLE local_provider_connections ADD COLUMN granted_capabilities_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(granted_capabilities_json) AND json_type(granted_capabilities_json) = 'array' AND length(CAST(granted_capabilities_json AS BLOB)) <= 16384);
ALTER TABLE local_provider_connections ADD COLUMN purged_at TEXT;

-- Defense-in-depth: in-place rotation may upgrade scopes on the same external account, never swap accounts.
CREATE TRIGGER local_provider_connections_account_fingerprint_immutable
BEFORE UPDATE OF account_fingerprint ON local_provider_connections
WHEN OLD.account_fingerprint IS NOT NULL AND NEW.account_fingerprint IS NOT OLD.account_fingerprint
BEGIN
  SELECT RAISE(ABORT, 'provider connection cannot switch to a different external account');
END;

CREATE TRIGGER local_provider_connections_generation_monotonic
BEFORE UPDATE OF credential_generation ON local_provider_connections
WHEN NEW.credential_generation < OLD.credential_generation
BEGIN
  SELECT RAISE(ABORT, 'credential generation cannot regress');
END;

ALTER TABLE registrar_observations ADD COLUMN observed_asset_generation INTEGER
  CHECK (observed_asset_generation IS NULL OR observed_asset_generation BETWEEN 1 AND 9007199254740991);

CREATE TRIGGER registrar_observations_asset_generation_insert
BEFORE INSERT ON registrar_observations
WHEN NEW.observed_asset_generation IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM domain_assets a
  WHERE a.workspace_id = NEW.workspace_id
    AND a.entity_id = NEW.entity_id
    AND a.entity_generation = NEW.observed_asset_generation
    AND a.deleted_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'registrar observation must match the current asset generation');
END;

CREATE INDEX registrar_observations_by_inventory_run
  ON registrar_observations(workspace_id, observation_run_id);

ALTER TABLE marketplace_listing_observations ADD COLUMN binding_connection_id TEXT;
ALTER TABLE marketplace_listing_observations ADD COLUMN binding_resource_digest TEXT
  CHECK (binding_resource_digest IS NULL OR (length(binding_resource_digest) = 64 AND binding_resource_digest NOT GLOB '*[^0-9a-f]*'));
ALTER TABLE marketplace_listing_observations ADD COLUMN binding_generation INTEGER
  CHECK (binding_generation IS NULL OR binding_generation BETWEEN 1 AND 9007199254740991);
ALTER TABLE marketplace_listing_observations ADD COLUMN observed_asset_generation INTEGER
  CHECK (observed_asset_generation IS NULL OR observed_asset_generation BETWEEN 1 AND 9007199254740991);
ALTER TABLE marketplace_listing_observations ADD COLUMN for_sale INTEGER
  CHECK (for_sale IS NULL OR for_sale IN (0, 1));
ALTER TABLE marketplace_listing_observations ADD COLUMN fixed_price INTEGER
  CHECK (fixed_price IS NULL OR fixed_price IN (0, 1));

DROP TRIGGER marketplace_observations_no_update;
CREATE TRIGGER marketplace_observations_no_update
BEFORE UPDATE ON marketplace_listing_observations
WHEN NEW.workspace_id IS NOT OLD.workspace_id
  OR NEW.listing_observation_id IS NOT OLD.listing_observation_id
  OR NEW.observation_run_id IS NOT OLD.observation_run_id
  OR NEW.entity_id IS NOT OLD.entity_id
  OR NEW.marketplace_kind IS NOT OLD.marketplace_kind
  OR NEW.listing_status IS NOT OLD.listing_status
  OR NEW.asking_price_currency IS NOT OLD.asking_price_currency
  OR NEW.asking_price_amount IS NOT OLD.asking_price_amount
  OR NEW.observed_at IS NOT OLD.observed_at
  OR NEW.provider_version_token IS NOT OLD.provider_version_token
  OR NEW.observation_availability IS NOT OLD.observation_availability
  OR NEW.evidence_status IS NOT OLD.evidence_status
  OR NEW.binding_connection_id IS NOT OLD.binding_connection_id
  OR NEW.binding_resource_digest IS NOT OLD.binding_resource_digest
  OR NEW.binding_generation IS NOT OLD.binding_generation
  OR NEW.observed_asset_generation IS NOT OLD.observed_asset_generation
  OR NEW.for_sale IS NOT OLD.for_sale
  OR NEW.fixed_price IS NOT OLD.fixed_price
BEGIN
  SELECT RAISE(ABORT, 'marketplace observations are append-only');
END;

DROP TRIGGER sales_listing_generation_listing_update;
CREATE TRIGGER sales_listing_generation_listing_update
AFTER UPDATE ON marketplace_listing_observations
WHEN NEW.workspace_id IS NOT OLD.workspace_id
  OR NEW.listing_observation_id IS NOT OLD.listing_observation_id
  OR NEW.observation_run_id IS NOT OLD.observation_run_id
  OR NEW.entity_id IS NOT OLD.entity_id
  OR NEW.marketplace_kind IS NOT OLD.marketplace_kind
  OR NEW.listing_status IS NOT OLD.listing_status
  OR NEW.asking_price_currency IS NOT OLD.asking_price_currency
  OR NEW.asking_price_amount IS NOT OLD.asking_price_amount
  OR NEW.observed_at IS NOT OLD.observed_at
  OR NEW.provider_version_token IS NOT OLD.provider_version_token
  OR NEW.observation_availability IS NOT OLD.observation_availability
  OR NEW.evidence_status IS NOT OLD.evidence_status
BEGIN
  UPDATE sales_listing_generation SET generation = generation + 1 WHERE singleton = 1;
END;

DROP INDEX domain_asset_provider_bindings_singleton;

CREATE UNIQUE INDEX domain_asset_provider_bindings_singleton
  ON domain_asset_provider_bindings(workspace_id, entity_id, resource_kind)
  WHERE resource_kind = 'registration' AND validation_status != 'detached';

CREATE TABLE provider_role_scans (
    workspace_id TEXT NOT NULL,
    scan_id TEXT NOT NULL CHECK (length(scan_id) BETWEEN 1 AND 128),
    connection_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 64),
    role TEXT NOT NULL CHECK (role IN ('registrar', 'dns', 'marketplace', 'acquisition')),
    scan_scope TEXT NOT NULL DEFAULT 'account' CHECK (scan_scope IN ('account', 'single_entity')),
    credential_generation INTEGER NOT NULL CHECK (credential_generation BETWEEN 1 AND 9007199254740991),
    connection_incarnation_id TEXT NOT NULL,
    observation_run_id TEXT,
    request_device_id TEXT NOT NULL,
    request_lease_epoch INTEGER NOT NULL CHECK (request_lease_epoch BETWEEN 1 AND 9007199254740991),
    account_scope_digest TEXT
      CHECK (account_scope_digest IS NULL OR (length(account_scope_digest) = 64 AND account_scope_digest NOT GLOB '*[^0-9a-f]*')),
    observed_count INTEGER NOT NULL DEFAULT 0 CHECK (observed_count >= 0),
    imported_count INTEGER NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
    skipped_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
    scan_status TEXT NOT NULL CHECK (scan_status IN ('pending', 'succeeded', 'partial', 'failed')),
    pending_since TEXT NOT NULL,
    completed_at TEXT,
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 160),
    PRIMARY KEY (workspace_id, scan_id),
    UNIQUE (workspace_id, observation_run_id),
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, observation_run_id)
      REFERENCES provider_observation_runs(workspace_id, observation_run_id) ON DELETE RESTRICT,
    CHECK (
      (scan_status = 'pending' AND completed_at IS NULL)
      OR (
        scan_status != 'pending'
        AND completed_at IS NOT NULL
        AND (observation_run_id IS NOT NULL OR observed_count = 0 OR imported_count < observed_count OR scan_status = 'failed')
      )
    ),
    CHECK ((scan_status = 'failed') = (error_code IS NOT NULL))
) STRICT;

CREATE INDEX provider_role_scans_latest
  ON provider_role_scans(workspace_id, connection_id, role, scan_status);

CREATE INDEX provider_role_scans_pending
  ON provider_role_scans(workspace_id, connection_id, role, request_device_id, request_lease_epoch)
  WHERE scan_status = 'pending';

CREATE TRIGGER provider_role_scans_no_update_after_completion
BEFORE UPDATE ON provider_role_scans
WHEN OLD.scan_status != 'pending'
BEGIN
  SELECT RAISE(ABORT, 'completed provider role scan is immutable');
END;

CREATE TRIGGER provider_role_scans_no_delete
BEFORE DELETE ON provider_role_scans
BEGIN
  SELECT RAISE(ABORT, 'provider role scans are retained');
END;

CREATE TABLE provider_dns_zones (
    workspace_id TEXT NOT NULL,
    scan_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 64),
    entity_id TEXT NOT NULL,
    zone_observation_id TEXT NOT NULL,
    zone_digest TEXT NOT NULL CHECK (length(zone_digest) = 64 AND zone_digest NOT GLOB '*[^0-9a-f]*'),
    observation_digest TEXT NOT NULL CHECK (length(observation_digest) = 64 AND observation_digest NOT GLOB '*[^0-9a-f]*'),
    zone_name_ascii TEXT NOT NULL,
    zone_status TEXT NOT NULL CHECK (zone_status IN ('active', 'pending', 'unknown')),
    authoritative_nameservers_json TEXT NOT NULL CHECK (
      json_valid(authoritative_nameservers_json)
      AND json_type(authoritative_nameservers_json) = 'array'
      AND json_array_length(authoritative_nameservers_json) <= 16
      AND length(CAST(authoritative_nameservers_json AS BLOB)) <= 4096
    ),
    observed_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, scan_id, entity_id),
    FOREIGN KEY (workspace_id, scan_id)
      REFERENCES provider_role_scans(workspace_id, scan_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, zone_observation_id)
      REFERENCES dns_zone_observations(workspace_id, zone_observation_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX provider_dns_zones_by_entity
  ON provider_dns_zones(workspace_id, entity_id, platform, observed_at DESC);

CREATE TABLE registrar_delegation_observations (
    workspace_id TEXT NOT NULL,
    delegation_observation_id TEXT NOT NULL CHECK (length(delegation_observation_id) BETWEEN 1 AND 128),
    entity_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    nameservers_json TEXT NOT NULL CHECK (
      json_valid(nameservers_json) AND json_type(nameservers_json) = 'array'
      AND json_array_length(nameservers_json) <= 16 AND length(CAST(nameservers_json AS BLOB)) <= 4096
    ),
    observed_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, delegation_observation_id),
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX registrar_delegation_observations_entity
  ON registrar_delegation_observations(workspace_id, entity_id, observed_at);

CREATE TRIGGER registrar_delegation_observation_insert_shape
BEFORE INSERT ON registrar_delegation_observations
WHEN NOT EXISTS (
  SELECT 1 FROM local_provider_connections c
  WHERE c.workspace_id = NEW.workspace_id AND c.connection_id = NEW.connection_id
    AND c.credential_use_state = 'active' AND c.lifecycle_status = 'active'
    AND c.validation_status = 'valid' AND c.deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM json_each(c.capabilities_json) WHERE value = 'registrar')
) OR NOT EXISTS (
  SELECT 1 FROM domain_assets a
  WHERE a.workspace_id = NEW.workspace_id AND a.entity_id = NEW.entity_id AND a.deleted_at IS NULL
) OR EXISTS (
  SELECT 1 FROM json_each(NEW.nameservers_json) n
  WHERE n.type <> 'text' OR length(n.value) NOT BETWEEN 3 AND 253 OR n.value NOT LIKE '%.%'
    OR n.value GLOB '*[^a-z0-9.-]*' OR n.value GLOB '.*' OR n.value GLOB '*.'
    OR n.value GLOB '*..*' OR n.value GLOB '-*' OR n.value GLOB '*-' OR n.value GLOB '*.-*'
    OR n.value GLOB '*-.*'
) OR NEW.observed_at NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]*Z'
  OR (SELECT count(DISTINCT value) FROM json_each(NEW.nameservers_json)) <> json_array_length(NEW.nameservers_json)
BEGIN
  SELECT RAISE(ABORT, 'registrar delegation requires an active registrar connection, live asset and host names');
END;

CREATE TRIGGER registrar_delegation_observation_no_update
BEFORE UPDATE ON registrar_delegation_observations
BEGIN
  SELECT RAISE(ABORT, 'registrar delegation observations are append-only');
END;

CREATE TABLE marketplace_immediate_anchors (
    workspace_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 64),
    observation_run_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    anchor_scan_rowid INTEGER NOT NULL CHECK (anchor_scan_rowid >= 0),
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, observation_run_id),
    FOREIGN KEY (workspace_id, observation_run_id)
      REFERENCES provider_observation_runs(workspace_id, observation_run_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER marketplace_immediate_anchors_no_update
BEFORE UPDATE ON marketplace_immediate_anchors
BEGIN
  SELECT RAISE(ABORT, 'marketplace immediate anchor is immutable');
END;

CREATE TRIGGER marketplace_immediate_anchors_no_delete
BEFORE DELETE ON marketplace_immediate_anchors
BEGIN
  SELECT RAISE(ABORT, 'marketplace immediate anchor deletion is unavailable');
END;

CREATE TRIGGER sales_listing_generation_anchor_insert
AFTER INSERT ON marketplace_immediate_anchors
BEGIN
  UPDATE sales_listing_generation SET generation = generation + 1 WHERE singleton = 1;
END;

CREATE TRIGGER sales_listing_generation_marketplace_scan_insert
AFTER INSERT ON provider_role_scans
WHEN NEW.role = 'marketplace' AND NEW.scan_status IN ('succeeded', 'partial')
BEGIN
  UPDATE sales_listing_generation SET generation = generation + 1 WHERE singleton = 1;
END;

CREATE TRIGGER sales_listing_generation_marketplace_scan_update
AFTER UPDATE ON provider_role_scans
WHEN NEW.role = 'marketplace' AND NEW.scan_status IN ('succeeded', 'partial')
BEGIN
  UPDATE sales_listing_generation SET generation = generation + 1 WHERE singleton = 1;
END;

CREATE TABLE dns_verification_txt_digests (
    workspace_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 64),
    connection_id TEXT NOT NULL,
    record_name_ascii TEXT NOT NULL CHECK (length(record_name_ascii) BETWEEN 1 AND 253),
    value_sha256 TEXT NOT NULL CHECK (length(value_sha256) = 64 AND value_sha256 NOT GLOB '*[^0-9a-f]*'),
    purpose TEXT NOT NULL CHECK (purpose IN ('marketplace_ownership_verification')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, entity_id, platform, connection_id, record_name_ascii, value_sha256),
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES local_provider_connections(workspace_id, connection_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX dns_verification_txt_digests_lookup
  ON dns_verification_txt_digests(workspace_id, entity_id, platform, connection_id);

CREATE VIEW registrar_inventory_read_facts AS
WITH heads AS (
    SELECT s.workspace_id, s.connection_id, s.observation_run_id
    FROM local_provider_connections c
    JOIN provider_role_scans s
      ON s.rowid = (
        SELECT max(previous.rowid)
        FROM provider_role_scans previous
        WHERE previous.workspace_id = c.workspace_id
          AND previous.connection_id = c.connection_id
          AND previous.role = 'registrar'
          AND previous.scan_status IN ('succeeded', 'partial')
      )
    WHERE c.lifecycle_status = 'active'
      AND c.credential_use_state = 'active'
      AND c.validation_status = 'valid'
      AND c.deleted_at IS NULL
), observed AS (
    SELECT o.workspace_id, o.entity_id, o.registrar_name, o.registered_on,
           o.expires_on, o.auto_renew, o.registrar_lock
    FROM heads h
    JOIN provider_observation_runs r
      ON r.workspace_id = h.workspace_id
     AND r.observation_run_id = h.observation_run_id
     AND r.connection_id = h.connection_id
     AND r.status IN ('succeeded', 'partial')
    JOIN registrar_observations o
      ON o.workspace_id = r.workspace_id
     AND o.observation_run_id = r.observation_run_id
    JOIN domain_assets a
      ON a.workspace_id = o.workspace_id
     AND a.entity_id = o.entity_id
     AND a.deleted_at IS NULL
    WHERE o.observation_availability = 'available'
      AND o.evidence_status = 'confirmed'
      AND o.expires_on = date(o.expires_on)
      AND a.entity_generation = coalesce(o.observed_asset_generation, 1)
      AND NOT EXISTS (
        SELECT 1 FROM storage_repair_receipts x
        WHERE x.workspace_id = o.workspace_id
          AND x.repair_kind = 'registrar_observation'
          AND x.row_key = o.observation_id
      )
), candidates AS (
    SELECT DISTINCT workspace_id, entity_id, registrar_name, expires_on, auto_renew, registrar_lock
    FROM observed
), registration AS (
    SELECT workspace_id, entity_id, min(registered_on) AS registered_on
    FROM observed
    GROUP BY workspace_id, entity_id
    HAVING count(DISTINCT registered_on) = 1
      AND count(registered_on) = count(*)
      AND min(registered_on) = date(min(registered_on))
), resolved AS (
    SELECT workspace_id, entity_id, registrar_name, expires_on, auto_renew, registrar_lock
    FROM candidates
    GROUP BY workspace_id, entity_id
    HAVING count(*) = 1
), managed AS (
    SELECT a.workspace_id, a.entity_id
    FROM domain_assets a
    WHERE a.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM registrar_observations o
      JOIN provider_observation_runs r
        ON r.workspace_id = o.workspace_id
       AND r.observation_run_id = o.observation_run_id
      WHERE o.workspace_id = a.workspace_id
        AND o.entity_id = a.entity_id
        AND a.entity_generation = coalesce(o.observed_asset_generation, 1)
    )
)
SELECT m.workspace_id, m.entity_id, r.registrar_name, r.expires_on,
       r.auto_renew, r.registrar_lock,
       CASE WHEN r.entity_id IS NULL THEN NULL ELSE g.registered_on END AS registered_on
FROM managed m
LEFT JOIN resolved r USING (workspace_id, entity_id)
LEFT JOIN registration g USING (workspace_id, entity_id);

CREATE VIEW marketplace_listing_observations_read_facts AS
SELECT candidates.*,
  row_number() OVER (
    PARTITION BY workspace_id, entity_id, marketplace_kind, observation_connection_id
    ORDER BY
      binding_current DESC,
      (binding_current = 0 AND binding_resource_digest IS NOT NULL AND listing_status = 'unlisted' AND binding_fresh = 1) DESC,
      observation_run_order DESC,
      observed_at DESC,
      listing_observation_id DESC
  ) AS connection_rank
FROM (
  SELECT m.*,
    r.connection_id AS observation_connection_id,
    r.rowid AS observation_run_order,
    CASE
      WHEN m.binding_connection_id IS NULL THEN m.binding_resource_digest IS NULL AND m.binding_generation IS NULL
      ELSE b.connection_id IS NOT NULL
        AND b.provider_kind = m.marketplace_kind
        AND b.resource_label = m.entity_id
        AND r.connection_id = m.binding_connection_id
    END AS binding_valid,
    coalesce(b.validation_status != 'detached' AND b.binding_generation = m.binding_generation, 0) AS binding_current,
    CASE
      WHEN m.binding_connection_id IS NULL THEN 1
      ELSE coalesce(
        b.binding_generation = m.binding_generation
        AND (
          b.validation_status IN ('verified', 'unverified')
          OR (
            m.listing_status = 'unlisted'
            AND b.validation_status = 'detached'
            AND b.binding_generation = (
              SELECT max(b2.binding_generation)
              FROM domain_asset_provider_bindings b2
              WHERE b2.workspace_id = m.workspace_id
                AND b2.entity_id = m.entity_id
                AND b2.resource_kind = 'listing'
                AND b2.connection_id = m.binding_connection_id
            )
          )
        )
        AND c.lifecycle_status = 'active'
        AND c.deleted_at IS NULL
        AND c.revoked_at IS NULL
        AND c.validation_status = 'valid'
        AND c.credential_use_state = 'active'
        AND EXISTS (
          SELECT 1 FROM domain_assets a
          WHERE a.workspace_id = m.workspace_id
            AND a.entity_id = m.entity_id
            AND a.deleted_at IS NULL
            AND a.entity_generation = coalesce(m.observed_asset_generation, a.entity_generation)
        )
        AND (
          m.observation_run_id = (
            SELECT scan.observation_run_id
            FROM provider_role_scans scan
            WHERE scan.workspace_id = m.workspace_id
              AND scan.connection_id = m.binding_connection_id
              AND scan.role = 'marketplace'
              AND scan.scan_status IN ('succeeded', 'partial')
            ORDER BY scan.rowid DESC LIMIT 1
          )
          OR EXISTS (
            SELECT 1 FROM marketplace_immediate_anchors anchor
            WHERE anchor.workspace_id = m.workspace_id
              AND anchor.observation_run_id = m.observation_run_id
              AND anchor.connection_id = m.binding_connection_id
              AND anchor.anchor_scan_rowid = coalesce(
                (SELECT scan.rowid FROM provider_role_scans scan
                 WHERE scan.workspace_id = m.workspace_id
                   AND scan.connection_id = m.binding_connection_id
                   AND scan.role = 'marketplace'
                   AND scan.scan_status IN ('succeeded', 'partial')
                 ORDER BY scan.rowid DESC LIMIT 1),
                0
              )
          )
          OR (
            m.listing_status = 'unlisted'
            AND b.validation_status = 'detached'
            AND coalesce(
              (
                SELECT scan.scan_status
                FROM provider_role_scans scan
                WHERE scan.workspace_id = m.workspace_id
                  AND scan.connection_id = m.binding_connection_id
                  AND scan.role = 'marketplace'
                  AND scan.scan_status IN ('succeeded', 'partial')
                ORDER BY scan.rowid DESC LIMIT 1
              ),
              'succeeded'
            ) = 'succeeded'
          )
        ),
        0
      )
    END AS binding_fresh
  FROM marketplace_listing_observations m
  JOIN provider_observation_runs r
    ON r.workspace_id = m.workspace_id AND r.observation_run_id = m.observation_run_id
  JOIN local_provider_connections c
    ON c.workspace_id = r.workspace_id AND c.connection_id = r.connection_id
  LEFT JOIN domain_asset_provider_bindings b
    ON b.workspace_id = m.workspace_id
   AND b.entity_id = m.entity_id
   AND b.resource_kind = 'listing'
   AND b.connection_id = m.binding_connection_id
   AND b.resource_binding_digest = m.binding_resource_digest
  WHERE m.confirmed = 1
) candidates;
