-- ADR-0034: the asset library, domain detail and renewals read one registrar fact set. This
-- recreates the view from `porkbun_registrar_inventory.sql` unchanged except that it also carries
-- the registration date the inventories already record.
DROP VIEW registrar_inventory_read_facts;
CREATE VIEW registrar_inventory_read_facts AS
WITH heads AS (
    SELECT s.workspace_id,s.connection_id,s.observation_run_id
    FROM local_provider_connections c JOIN cloudflare_registrar_inventory_scans s
      ON s.rowid=(
        SELECT max(previous.rowid) FROM cloudflare_registrar_inventory_scans previous
        WHERE previous.workspace_id=c.workspace_id
          AND previous.connection_id=c.connection_id
          AND previous.connection_incarnation_id=c.connection_incarnation_id
          AND previous.credential_generation=c.active_credential_generation
      )
    WHERE c.provider_kind='cloudflare' AND c.lifecycle_status='active'
      AND c.credential_use_state='active' AND c.validation_status='valid' AND c.deleted_at IS NULL
    UNION ALL
    SELECT s.workspace_id,s.connection_id,s.observation_run_id
    FROM local_provider_connections c JOIN cloudflare_registrar_account_slots slot
      ON slot.workspace_id=c.workspace_id AND slot.connection_id=c.connection_id
    JOIN cloudflare_registrar_account_scans s ON s.rowid=(
      SELECT max(previous.rowid) FROM cloudflare_registrar_account_scans previous
      WHERE previous.workspace_id=c.workspace_id AND previous.connection_id=c.connection_id
    )
    WHERE c.provider_kind='cloudflare' AND c.lifecycle_status='active'
      AND c.credential_use_state='active' AND c.validation_status='valid' AND c.deleted_at IS NULL
      AND c.connection_incarnation_id=slot.incarnation_id AND slot.state='active' AND slot.purged_at IS NULL
    UNION ALL
    SELECT s.workspace_id,s.connection_id,s.observation_run_id
    FROM local_provider_connections c JOIN spaceship_registrar_scans s
      ON s.rowid=(
        SELECT max(previous.rowid) FROM spaceship_registrar_scans previous
        WHERE previous.workspace_id=c.workspace_id AND previous.connection_id=c.connection_id
      )
    WHERE c.provider_kind='spaceship' AND c.lifecycle_status='active'
      AND c.credential_use_state='active' AND c.validation_status='valid' AND c.deleted_at IS NULL
    UNION ALL
    SELECT s.workspace_id,s.connection_id,s.observation_run_id
    FROM local_provider_connections c JOIN aliyun_registrar_scans s
      ON s.rowid=(
        SELECT max(previous.rowid) FROM aliyun_registrar_scans previous
        WHERE previous.workspace_id=c.workspace_id AND previous.connection_id=c.connection_id
      )
    WHERE c.provider_kind='aliyun' AND c.lifecycle_status='active'
      AND c.credential_use_state='active' AND c.validation_status='valid' AND c.deleted_at IS NULL
    UNION ALL
    SELECT s.workspace_id,s.connection_id,s.observation_run_id
    FROM local_provider_connections c JOIN godaddy_registrar_scans s
      ON s.rowid=(
        SELECT max(previous.rowid) FROM godaddy_registrar_scans previous
        WHERE previous.workspace_id=c.workspace_id AND previous.connection_id=c.connection_id
      )
    WHERE c.provider_kind='godaddy' AND c.lifecycle_status='active'
      AND c.credential_use_state='active' AND c.validation_status='valid' AND c.deleted_at IS NULL
    UNION ALL
    SELECT s.workspace_id,s.connection_id,s.observation_run_id
    FROM local_provider_connections c JOIN porkbun_registrar_scans s
      ON s.rowid=(
        SELECT max(previous.rowid) FROM porkbun_registrar_scans previous
        WHERE previous.workspace_id=c.workspace_id AND previous.connection_id=c.connection_id
      )
    WHERE c.provider_kind='porkbun' AND c.lifecycle_status='active'
      AND c.credential_use_state='active' AND c.validation_status='valid' AND c.deleted_at IS NULL
), observed AS (
    SELECT o.workspace_id,o.entity_id,o.registrar_name,o.registered_on,o.expires_on,o.auto_renew,o.registrar_lock
    FROM heads h
    JOIN provider_observation_runs r
      ON r.workspace_id=h.workspace_id AND r.observation_run_id=h.observation_run_id
        AND r.connection_id=h.connection_id AND r.status='succeeded'
    JOIN registrar_observations o
      ON o.workspace_id=r.workspace_id AND o.observation_run_id=r.observation_run_id
    JOIN domain_assets a ON a.workspace_id=o.workspace_id AND a.entity_id=o.entity_id AND a.deleted_at IS NULL
    WHERE o.observation_availability='available' AND o.evidence_status='confirmed'
      AND o.expires_on=date(o.expires_on)
      AND a.entity_generation=coalesce(o.observed_asset_generation,1)
      AND NOT EXISTS (
        SELECT 1 FROM storage_repair_receipts x WHERE x.workspace_id=o.workspace_id
          AND x.repair_kind='registrar_observation' AND x.row_key=o.observation_id
      )
), candidates AS (
    SELECT DISTINCT workspace_id,entity_id,registrar_name,expires_on,auto_renew,registrar_lock FROM observed
), registration AS (
    -- The registration date is reported beside the resolved facts but never decides them: two
    -- connections that agree on the account facts and differ only on this date keep their
    -- expiry, and the date is shown only when every current observation agrees on one value.
    SELECT workspace_id,entity_id,min(registered_on) AS registered_on FROM observed
    GROUP BY workspace_id,entity_id
    HAVING count(DISTINCT registered_on)=1 AND count(registered_on)=count(*)
      AND min(registered_on)=date(min(registered_on))
), resolved AS (
    SELECT workspace_id,entity_id,registrar_name,expires_on,auto_renew,registrar_lock
    FROM candidates GROUP BY workspace_id,entity_id HAVING count(*)=1
), managed AS (
    SELECT a.workspace_id,a.entity_id FROM domain_assets a
    WHERE a.deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM registrar_observations o
        JOIN provider_observation_runs r
          ON r.workspace_id=o.workspace_id AND r.observation_run_id=o.observation_run_id
        WHERE o.workspace_id=a.workspace_id AND o.entity_id=a.entity_id
          AND a.entity_generation=coalesce(o.observed_asset_generation,1)
          AND r.connector_version IN ('cloudflare-registrar-v4','spaceship-registrar-v1','aliyun-registrar-v1','godaddy-registrar-v3','porkbun-registrar-v3')
    )
)
SELECT m.workspace_id,m.entity_id,r.registrar_name,r.expires_on,r.auto_renew,r.registrar_lock,
  CASE WHEN r.entity_id IS NULL THEN NULL ELSE g.registered_on END AS registered_on
FROM managed m LEFT JOIN resolved r USING(workspace_id,entity_id)
LEFT JOIN registration g USING(workspace_id,entity_id);
