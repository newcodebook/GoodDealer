//! Forward migration and live-row uniqueness invariants for ADR-0033 DNS Zone succession.
use super::*;
use crate::active_workspace::schema::ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_ID;

const TIME: &str = "2026-12-06T00:00:00Z";
const LATER: &str = "2026-12-06T01:00:00Z";

fn before_zone_succession_migration() -> Connection {
    let mut connection = Connection::open_in_memory().unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    connection
        .execute_batch(
            "CREATE TABLE gooddealer_active_migrations (
               id INTEGER PRIMARY KEY,
               owner TEXT NOT NULL,
               checksum TEXT NOT NULL,
               applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             ) STRICT;",
        )
        .unwrap();
    for migration in ACTIVE_MIGRATIONS
        .iter()
        .take_while(|migration| migration.id != ZONE_PROVIDER_BINDING_SUCCESSION_MIGRATION_ID)
    {
        apply_migration(&mut connection, migration).unwrap();
    }
    connection
        .execute(
            "INSERT INTO active_workspace_metadata
             (singleton,storage_domain,workspace_id,workspace_schema_version,
              applied_through_server_revision,local_commit_sequence,next_device_mutation_sequence,
              created_at,updated_at)
             VALUES (1,'active_workspace','ws',1,0,1,2,?1,?1)",
            [TIME],
        )
        .unwrap();
    for domain in ["example.com", "other.com"] {
        connection
            .execute(
                "INSERT INTO domain_assets
                 (workspace_id,entity_id,lifecycle_status,created_at,updated_at,local_commit_sequence)
                 VALUES ('ws',?1,'active',?2,?2,1)",
                params![domain, TIME],
            )
            .unwrap();
    }
    for (id, platform) in [
        ("cf-1", "cloudflare"),
        ("cf-2", "cloudflare"),
        ("pb-1", "porkbun"),
    ] {
        connection
            .execute(
                "INSERT INTO local_provider_connections
                 (workspace_id,connection_id,provider_kind,display_label,active_credential_changed_at)
                 VALUES ('ws',?1,?2,?1,?3)",
                params![id, platform, TIME],
            )
            .unwrap();
    }
    bind(
        &connection,
        "ws",
        "example.com",
        "cf-1",
        "cloudflare",
        "zone",
        'a',
    )
    .unwrap();
    connection
}

fn bind(
    c: &Connection,
    workspace: &str,
    domain: &str,
    account: &str,
    platform: &str,
    kind: &str,
    digest: char,
) -> rusqlite::Result<usize> {
    c.execute(
        "INSERT INTO domain_asset_provider_bindings
         (workspace_id,entity_id,connection_id,provider_kind,resource_kind,
          resource_binding_digest,observation_digest,resource_label,binding_generation,
          local_commit_sequence,validation_status,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?6,?2,1,1,'unverified',?7,?7)",
        params![
            workspace,
            domain,
            account,
            platform,
            kind,
            digest.to_string().repeat(64),
            TIME
        ],
    )
}

fn bindings(c: &Connection) -> Vec<Vec<rusqlite::types::Value>> {
    let mut query = c
        .prepare(
            "SELECT * FROM domain_asset_provider_bindings
             ORDER BY workspace_id,entity_id,resource_kind,connection_id,resource_binding_digest",
        )
        .unwrap();
    let columns = query.column_count();
    query
        .query_map([], |row| {
            (0..columns)
                .map(|i| row.get(i))
                .collect::<Result<Vec<_>, _>>()
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

#[test]
fn forward_migration_preserves_bindings_checksums_and_registration_singleton() {
    let mut c = before_zone_succession_migration();
    bind(
        &c,
        "ws",
        "other.com",
        "cf-1",
        "cloudflare",
        "registration",
        'd',
    )
    .unwrap();
    let original = bindings(&c);
    let ledger = read_applied(&c).unwrap();
    run_active_migrations(&mut c).unwrap();
    assert_eq!(bindings(&c), original);
    assert_eq!(&read_applied(&c).unwrap()[..ledger.len()], &ledger);

    // Two live registration bindings on the same asset are forbidden, whereas detaching an old
    // transferred registrar allows the new registrar binding (ADR-0036).
    assert!(
        bind(
            &c,
            "ws",
            "other.com",
            "pb-1",
            "porkbun",
            "registration",
            'e'
        )
        .is_err()
    );
    c.execute(
        "UPDATE domain_asset_provider_bindings
            SET validation_status='detached',updated_at=?1
          WHERE entity_id='other.com' AND resource_kind='registration'",
        [LATER],
    )
    .unwrap();
    bind(
        &c,
        "ws",
        "other.com",
        "pb-1",
        "porkbun",
        "registration",
        'e',
    )
    .unwrap();

    let migrated = bindings(&c);
    run_active_migrations(&mut c).unwrap();
    assert_eq!(bindings(&c), migrated);
    crate::active_workspace::portfolio::verify_active_manifest(&c).unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
}

#[test]
fn zone_binding_allows_atomic_succession_and_round_trip_while_forbidding_two_live_rows() {
    let mut c = before_zone_succession_migration();
    run_active_migrations(&mut c).unwrap();

    // Two live Zone bindings on the same asset are forbidden on both same and different platforms.
    assert!(bind(&c, "ws", "example.com", "cf-2", "cloudflare", "zone", 'b').is_err());
    assert!(bind(&c, "ws", "example.com", "pb-1", "porkbun", "zone", 'c').is_err());

    // Detaching Cloudflare retains the row and allows Porkbun to take over.
    c.execute(
        "UPDATE domain_asset_provider_bindings
            SET validation_status='detached',verified_at=NULL,updated_at=?1
          WHERE entity_id='example.com' AND resource_kind='zone' AND connection_id='cf-1'",
        [LATER],
    )
    .unwrap();
    bind(&c, "ws", "example.com", "pb-1", "porkbun", "zone", 'c').unwrap();
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM domain_asset_provider_bindings WHERE entity_id='example.com' AND resource_kind='zone'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );

    // Reviving the detached Cloudflare row while Porkbun is live fails at the partial unique index.
    assert!(
        c.execute(
            "UPDATE domain_asset_provider_bindings
                SET validation_status='verified',verified_at=?1,updated_at=?1
              WHERE entity_id='example.com' AND resource_kind='zone' AND connection_id='cf-1'",
            [LATER],
        )
        .is_err()
    );

    // Detaching Porkbun allows reviving the retained Cloudflare row (Cloudflare -> Porkbun -> Cloudflare).
    c.execute(
        "UPDATE domain_asset_provider_bindings
            SET validation_status='detached',verified_at=NULL,updated_at=?1
          WHERE entity_id='example.com' AND resource_kind='zone' AND connection_id='pb-1'",
        [LATER],
    )
    .unwrap();
    c.execute(
        "UPDATE domain_asset_provider_bindings
            SET validation_status='verified',verified_at=?1,updated_at=?1,binding_generation=2
          WHERE entity_id='example.com' AND resource_kind='zone' AND connection_id='cf-1'",
        [LATER],
    )
    .unwrap();

    // Identity immutability, no-delete, and monotonic zone binding generation stay enforced.
    assert!(
        c.execute(
            "UPDATE domain_asset_provider_bindings
                SET binding_generation=1
              WHERE entity_id='example.com' AND resource_kind='zone' AND connection_id='cf-1'",
            [],
        )
        .is_err()
    );
    assert!(
        c.execute(
            "UPDATE domain_asset_provider_bindings
                SET resource_binding_digest=?1
              WHERE entity_id='example.com' AND resource_kind='zone' AND connection_id='cf-1'",
            ["f".repeat(64)],
        )
        .is_err()
    );
    assert!(
        c.execute(
            "DELETE FROM domain_asset_provider_bindings WHERE resource_kind='zone'",
            [],
        )
        .is_err()
    );
    assert!(
        c.execute(
            "UPDATE local_provider_connections SET provider_kind='porkbun' WHERE connection_id='cf-1'",
            [],
        )
        .is_err()
    );
}

#[test]
fn failed_zone_succession_migration_rolls_back_indexes_and_ledger() {
    let mut c = before_zone_succession_migration();
    c.execute_batch(
        "CREATE INDEX domain_asset_provider_bindings_live_zone ON domain_assets(entity_id);",
    )
    .unwrap();
    let original = bindings(&c);
    let ledger = read_applied(&c).unwrap();
    let schema = |c: &Connection| {
        c.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name")
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    let original_schema = schema(&c);
    assert_eq!(run_active_migrations(&mut c), Err(MigrationError::Rejected));
    assert_eq!(bindings(&c), original);
    assert_eq!(read_applied(&c).unwrap(), ledger);
    assert_eq!(schema(&c), original_schema);
    c.execute_batch("DROP INDEX domain_asset_provider_bindings_live_zone;")
        .unwrap();
    run_active_migrations(&mut c).unwrap();
    assert_eq!(bindings(&c), original);
}
