-- One Cloudflare account (Account ID + User API Token) serves Registrar and DNS Zones. A
-- connection declares the proved role set: `["dns"]`, `["registrar"]` or `["dns","registrar"]`.
-- Both roles share the connection incarnation, Native custody slot and credential proof; applied
-- migrations remain byte-identical and their role-specific triggers are recreated here.

DROP TRIGGER cloudflare_registrar_account_connection_insert_shape;
CREATE TRIGGER cloudflare_registrar_account_connection_insert_shape
BEFORE INSERT ON cloudflare_registrar_account_slots
WHEN NEW.state != 'prepared' OR NEW.purged_at IS NOT NULL
  OR EXISTS (SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id=NEW.workspace_id)
  OR NOT EXISTS (
  SELECT 1 FROM local_provider_connections c
  WHERE c.workspace_id=NEW.workspace_id AND c.connection_id=NEW.connection_id
    AND c.provider_kind='cloudflare' AND c.connection_incarnation_id=NEW.incarnation_id
    AND json(c.capabilities_json) IN ('["dns"]','["registrar"]','["dns","registrar"]')
    AND c.credential_use_state='inactive'
    AND c.lifecycle_status='invalid' AND c.deleted_at IS NULL AND c.revoked_at IS NULL
)
BEGIN SELECT RAISE(ABORT, 'Cloudflare slot must start prepared'); END;

DROP TRIGGER cloudflare_registrar_account_connection_publication_insert;
CREATE TRIGGER cloudflare_registrar_account_connection_publication_insert
BEFORE INSERT ON local_provider_connections
WHEN NEW.provider_kind='cloudflare' AND NEW.active_credential_generation IS NULL
  AND NEW.credential_use_state='active'
BEGIN SELECT RAISE(ABORT, 'Cloudflare must prepare a Native slot first'); END;

DROP TRIGGER cloudflare_registrar_account_connection_publication_update;
CREATE TRIGGER cloudflare_registrar_account_connection_publication_update
BEFORE UPDATE ON local_provider_connections
WHEN NEW.provider_kind='cloudflare' AND NEW.active_credential_generation IS NULL
  AND NEW.credential_use_state='active' AND NOT (
  json(NEW.capabilities_json) IN ('["dns"]','["registrar"]','["dns","registrar"]')
  AND EXISTS (
    SELECT 1 FROM cloudflare_registrar_account_slots s
    WHERE s.workspace_id=NEW.workspace_id AND s.connection_id=NEW.connection_id
      AND s.incarnation_id=NEW.connection_incarnation_id AND s.state='active'
      AND s.purged_at IS NULL AND NEW.revoked_at IS NULL AND NEW.deleted_at IS NULL
      AND NEW.lifecycle_status='active' AND NEW.validation_status='valid'
  )
)
BEGIN SELECT RAISE(ABORT, 'Cloudflare requires a published Native slot'); END;

DROP TRIGGER cloudflare_connection_publication_update_shape;
CREATE TRIGGER cloudflare_connection_publication_update_shape
BEFORE UPDATE OF provider_kind, credential_use_state, active_credential_generation,
  active_credential_scope_digest, active_credential_zone_digest,
  active_credential_public_proof, capabilities_json ON local_provider_connections
WHEN NEW.provider_kind='cloudflare' AND NOT (
  (NEW.active_credential_generation IS NULL
    AND NEW.active_credential_scope_digest IS NULL
    AND NEW.active_credential_zone_digest IS NULL
    AND NEW.active_credential_public_proof IS NULL
    AND (NEW.credential_use_state != 'active' OR (
      json(NEW.capabilities_json) IN ('["dns"]','["registrar"]','["dns","registrar"]')
      AND EXISTS (
        SELECT 1 FROM cloudflare_registrar_account_slots s
        WHERE s.workspace_id=NEW.workspace_id AND s.connection_id=NEW.connection_id
          AND s.incarnation_id=NEW.connection_incarnation_id AND s.state='active' AND s.purged_at IS NULL
      )
    )))
  OR (NEW.active_credential_generation IS NOT NULL
    AND NEW.active_credential_scope_digest IS NOT NULL
    AND NEW.active_credential_zone_digest IS NOT NULL
    AND NEW.active_credential_public_proof IS NOT NULL
    AND json(NEW.capabilities_json)<>'["registrar"]'
    AND NOT EXISTS (
      SELECT 1 FROM cloudflare_registrar_account_slots s
      WHERE s.workspace_id=NEW.workspace_id AND s.connection_id=NEW.connection_id
    )
    AND NEW.credential_use_state IN (
      'active', 'transition_pending', 'revocation_pending', 'remediation_required'
    ))
)
BEGIN SELECT RAISE(ABORT, 'invalid Cloudflare credential publication shape'); END;

CREATE TABLE cloudflare_account_dns_slots (
    workspace_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    incarnation_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('prepared','active','revoked')),
    request_id TEXT,
    request_device_id TEXT,
    request_lease_epoch INTEGER CHECK (request_lease_epoch BETWEEN 1 AND 9007199254740991),
    created_at TEXT NOT NULL,
    purged_at TEXT CHECK (purged_at IS NULL OR (state='revoked' AND purged_at >= created_at)),
    CHECK ((request_id IS NULL) = (request_device_id IS NULL)),
    CHECK ((request_id IS NULL) = (request_lease_epoch IS NULL)),
    CHECK (state!='prepared' OR request_id IS NOT NULL),
    CHECK (state!='revoked' OR request_id IS NULL),
    PRIMARY KEY (workspace_id, connection_id),
    UNIQUE (workspace_id, incarnation_id),
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES cloudflare_registrar_account_slots(workspace_id, connection_id) ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER cloudflare_account_dns_slot_insert_shape
BEFORE INSERT ON cloudflare_account_dns_slots
WHEN NEW.state != 'prepared' OR NEW.purged_at IS NOT NULL
  OR EXISTS (SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id=NEW.workspace_id)
  OR NOT EXISTS (
  SELECT 1
  FROM cloudflare_registrar_account_slots s
  JOIN local_provider_connections c USING(workspace_id, connection_id)
  WHERE s.workspace_id=NEW.workspace_id AND s.connection_id=NEW.connection_id
    AND s.incarnation_id=NEW.incarnation_id AND s.state != 'revoked' AND s.purged_at IS NULL
    AND c.provider_kind='cloudflare' AND c.connection_incarnation_id=NEW.incarnation_id
    AND json(c.capabilities_json) IN ('["dns"]','["dns","registrar"]')
    AND c.credential_use_state='inactive' AND c.lifecycle_status='invalid'
    AND c.deleted_at IS NULL AND c.revoked_at IS NULL
)
BEGIN SELECT RAISE(ABORT, 'Cloudflare DNS slot must start prepared'); END;

CREATE TRIGGER cloudflare_account_dns_slot_immutable
BEFORE UPDATE ON cloudflare_account_dns_slots
WHEN NEW.workspace_id IS NOT OLD.workspace_id OR NEW.connection_id IS NOT OLD.connection_id
  OR NEW.incarnation_id IS NOT OLD.incarnation_id OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.purged_at IS NOT NULL AND NEW.purged_at IS NOT OLD.purged_at)
  OR NOT (NEW.state=OLD.state OR NEW.state='revoked' OR (OLD.state='prepared' AND NEW.state='active'))
BEGIN SELECT RAISE(ABORT, 'Cloudflare DNS slot identity and retirement are permanent'); END;

CREATE TRIGGER cloudflare_account_dns_slot_no_delete
BEFORE DELETE ON cloudflare_account_dns_slots
BEGIN SELECT RAISE(ABORT, 'Cloudflare DNS slot history is permanent'); END;

CREATE TABLE cloudflare_account_dns_scans (
    workspace_id TEXT NOT NULL,
    scan_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    observation_run_id TEXT,
    account_scope_digest TEXT NOT NULL CHECK (
      length(account_scope_digest)=64 AND account_scope_digest NOT GLOB '*[^0-9a-f]*'
    ),
    observed_count INTEGER NOT NULL CHECK (observed_count BETWEEN 0 AND 250),
    imported_count INTEGER NOT NULL CHECK (imported_count >= 0),
    skipped_count INTEGER NOT NULL CHECK (skipped_count >= 0),
    completed_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, scan_id),
    UNIQUE (workspace_id, observation_run_id),
    FOREIGN KEY (workspace_id, connection_id)
      REFERENCES cloudflare_account_dns_slots(workspace_id, connection_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, observation_run_id)
      REFERENCES provider_observation_runs(workspace_id, observation_run_id) ON DELETE RESTRICT,
    CHECK (imported_count + skipped_count <= observed_count),
    CHECK ((observation_run_id IS NULL) = (observed_count = skipped_count))
) STRICT;
CREATE INDEX cloudflare_account_dns_scan_connection
ON cloudflare_account_dns_scans(workspace_id, connection_id);

CREATE TRIGGER cloudflare_account_dns_scan_insert_shape
BEFORE INSERT ON cloudflare_account_dns_scans
WHEN NOT EXISTS (
  SELECT 1
  FROM cloudflare_account_dns_slots d
  JOIN cloudflare_registrar_account_slots s USING(workspace_id, connection_id)
  JOIN local_provider_connections c USING(workspace_id, connection_id)
  WHERE d.workspace_id=NEW.workspace_id AND d.connection_id=NEW.connection_id
    AND d.state='active' AND d.request_id=NEW.scan_id AND d.purged_at IS NULL
    AND s.incarnation_id=d.incarnation_id AND s.state='active' AND s.purged_at IS NULL
    AND c.connection_incarnation_id=s.incarnation_id AND c.provider_kind='cloudflare'
    AND json(c.capabilities_json) IN ('["dns"]','["dns","registrar"]')
    AND c.credential_use_state='active' AND c.lifecycle_status='active' AND c.validation_status='valid'
    AND c.revoked_at IS NULL AND c.deleted_at IS NULL
) OR EXISTS (
  SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id=NEW.workspace_id
) OR EXISTS (
  SELECT 1 FROM cloudflare_account_dns_scans scan WHERE scan.workspace_id=NEW.workspace_id
    AND scan.connection_id=NEW.connection_id AND scan.account_scope_digest<>NEW.account_scope_digest
) OR EXISTS (
  SELECT 1 FROM cloudflare_registrar_account_scans scan WHERE scan.workspace_id=NEW.workspace_id
    AND scan.connection_id=NEW.connection_id AND scan.account_scope_digest<>NEW.account_scope_digest
) OR (NEW.observation_run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_observation_runs r
  WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
    AND r.connection_id=NEW.connection_id AND r.status='succeeded' AND r.completed_at=NEW.completed_at
    AND r.observation_capability='dns' AND r.connector_version='cloudflare-dns-v4'
)) OR NEW.observed_count - NEW.skipped_count != (
  SELECT count(*) FROM dns_zone_observations o
  WHERE o.workspace_id=NEW.workspace_id AND o.observation_run_id=NEW.observation_run_id
)
BEGIN SELECT RAISE(ABORT, 'Cloudflare DNS requires an active slot and complete observation'); END;

CREATE TRIGGER cloudflare_account_dns_scan_no_update BEFORE UPDATE ON cloudflare_account_dns_scans
BEGIN SELECT RAISE(ABORT, 'Cloudflare DNS scan receipts are append-only'); END;

CREATE TRIGGER cloudflare_account_dns_scan_no_delete BEFORE DELETE ON cloudflare_account_dns_scans
BEGIN SELECT RAISE(ABORT, 'Cloudflare DNS scan receipts are append-only'); END;

CREATE TABLE cloudflare_account_dns_zones (
    workspace_id TEXT NOT NULL,
    scan_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    zone_observation_id TEXT NOT NULL,
    zone_digest TEXT NOT NULL CHECK (
      length(zone_digest)=64 AND zone_digest NOT GLOB '*[^0-9a-f]*'
    ),
    observation_digest TEXT NOT NULL CHECK (
      length(observation_digest)=64 AND observation_digest NOT GLOB '*[^0-9a-f]*'
    ),
    zone_name_ascii TEXT NOT NULL,
    cloudflare_zone_status TEXT NOT NULL CHECK (cloudflare_zone_status IN ('active','pending')),
    authoritative_nameservers_json TEXT NOT NULL CHECK (
      json_valid(authoritative_nameservers_json)
      AND json_type(authoritative_nameservers_json) = 'array'
      AND length(CAST(authoritative_nameservers_json AS BLOB)) <= 65536
    ),
    observed_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, scan_id, entity_id),
    UNIQUE (workspace_id, zone_observation_id),
    FOREIGN KEY (workspace_id, scan_id)
      REFERENCES cloudflare_account_dns_scans(workspace_id, scan_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, zone_observation_id)
      REFERENCES dns_zone_observations(workspace_id, zone_observation_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, entity_id)
      REFERENCES domain_assets(workspace_id, entity_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX cloudflare_account_dns_zones_entity
ON cloudflare_account_dns_zones(workspace_id, entity_id, observed_at);

CREATE TRIGGER cloudflare_account_dns_zones_no_update BEFORE UPDATE ON cloudflare_account_dns_zones
BEGIN SELECT RAISE(ABORT, 'Cloudflare account DNS zones are append-only'); END;

CREATE TRIGGER cloudflare_account_dns_zones_no_delete BEFORE DELETE ON cloudflare_account_dns_zones
WHEN EXISTS (SELECT 1 FROM domain_assets WHERE workspace_id=OLD.workspace_id AND entity_id=OLD.entity_id)
BEGIN SELECT RAISE(ABORT, 'Cloudflare account DNS zones are append-only'); END;

DROP TRIGGER cloudflare_registrar_account_scan_insert_shape;
CREATE TRIGGER cloudflare_registrar_account_scan_insert_shape
BEFORE INSERT ON cloudflare_registrar_account_scans
WHEN NOT EXISTS (
  SELECT 1 FROM cloudflare_registrar_account_slots s JOIN local_provider_connections c USING(workspace_id, connection_id)
  WHERE s.workspace_id=NEW.workspace_id AND s.connection_id=NEW.connection_id
    AND s.state='active' AND s.request_id=NEW.scan_id AND s.purged_at IS NULL
    AND c.connection_incarnation_id=s.incarnation_id AND c.provider_kind='cloudflare'
    AND json(c.capabilities_json) IN ('["registrar"]','["dns","registrar"]')
    AND c.credential_use_state='active' AND c.lifecycle_status='active' AND c.validation_status='valid'
    AND c.revoked_at IS NULL AND c.deleted_at IS NULL
) OR EXISTS (
  SELECT 1 FROM device_handoff_barriers b WHERE b.workspace_id=NEW.workspace_id
) OR EXISTS (
  SELECT 1 FROM cloudflare_registrar_account_scans scan WHERE scan.workspace_id=NEW.workspace_id
    AND scan.connection_id=NEW.connection_id AND scan.account_scope_digest<>NEW.account_scope_digest
) OR EXISTS (
  SELECT 1 FROM cloudflare_account_dns_scans scan WHERE scan.workspace_id=NEW.workspace_id
    AND scan.connection_id=NEW.connection_id AND scan.account_scope_digest<>NEW.account_scope_digest
) OR (NEW.observation_run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_observation_runs r
  WHERE r.workspace_id=NEW.workspace_id AND r.observation_run_id=NEW.observation_run_id
    AND r.connection_id=NEW.connection_id AND r.status='succeeded' AND r.completed_at=NEW.completed_at
    AND r.observation_capability='registrar' AND r.connector_version='cloudflare-registrar-v4'
)) OR NEW.observed_count - NEW.skipped_count != (
  SELECT count(*) FROM registrar_observations o
  WHERE o.workspace_id=NEW.workspace_id AND o.observation_run_id=NEW.observation_run_id
    AND o.registrar_name='Cloudflare'
)
BEGIN SELECT RAISE(ABORT, 'Cloudflare requires an active slot and complete observation'); END;
