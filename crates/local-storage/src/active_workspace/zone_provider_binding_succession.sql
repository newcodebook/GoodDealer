-- ADR-0033: Supersedes `listing_provider_binding.sql`'s singleton uniqueness on `zone` bindings,
-- moving `zone` to live-row uniqueness (`validation_status != 'detached'`) so detached historical
-- Zone bindings are retained while a successor Zone binding takes over atomically.
-- Applied `listing_provider_binding.sql` remains byte-identical (migration checksum protection).
-- Immutable-identity, no-delete, and platform-matches-connection triggers on
-- `domain_asset_provider_bindings` remain unchanged; `registration` retains singleton uniqueness.

DROP INDEX domain_asset_provider_bindings_singleton;

CREATE UNIQUE INDEX domain_asset_provider_bindings_singleton
  ON domain_asset_provider_bindings(workspace_id, entity_id, resource_kind)
  WHERE resource_kind = 'registration';

CREATE UNIQUE INDEX domain_asset_provider_bindings_live_zone
  ON domain_asset_provider_bindings(workspace_id, entity_id)
  WHERE resource_kind = 'zone' AND validation_status != 'detached';

CREATE TRIGGER zone_binding_generation_monotonic
BEFORE UPDATE OF binding_generation ON domain_asset_provider_bindings
WHEN OLD.resource_kind = 'zone' AND NEW.binding_generation < OLD.binding_generation
BEGIN
  SELECT RAISE(ABORT, 'Zone binding generation cannot regress');
END;
