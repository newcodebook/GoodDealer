//! Read-only sales projection: one row per asset with a listing that is not `unlisted`, merging
//! the latest confirmed observation from each marketplace.
//!
//! Only observed listing facts leave the Host: the markets, the merged status and the asking price.
//! Observation, run and Provider version identifiers stay local. Offers, deals, view counts and
//! sales totals are not observed by any qualified capability, so the projection carries none.
//!
//! The merge happens here so that a page of domains and the workspace-wide metrics use one rule: a
//! read scans the confirmed listings once in domain order, validates every row (a bad row on
//! another page still fails the read closed), merges each domain and counts it toward the metrics.
//! That scan is linear in listings, so the merged desk is kept for the listing generation it was
//! read at and later pages, and reads after writes that touch no listing, are sliced from it.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::portfolio_projection::{PortfolioReadError, PortfolioReadFreshness};

use super::launch_platforms::LAUNCH_PLATFORMS;
use super::portfolio::{read_freshness, validate_workspace};

/// One domain's listings from the migration-owned view. `entity_id` partitions the window, so
/// SQLite pushes the filter below it and the read touches only that domain's observations.
const DOMAIN_CONFIRMED_LISTINGS: &str = "SELECT m.entity_id, m.marketplace_kind, m.listing_status,
        m.asking_price_currency, m.asking_price_amount, m.observation_availability,
        m.evidence_status, m.listing_observation_id,
        EXISTS (SELECT 1 FROM storage_repair_receipts x
                WHERE x.workspace_id = m.workspace_id AND x.repair_kind = 'listing_observation'
                  AND x.row_key = m.listing_observation_id),
        m.binding_valid, m.binding_fresh, m.observation_connection_id
     FROM marketplace_listing_observations_read_facts m
     WHERE m.workspace_id = ?1 AND m.entity_id = ?2 AND m.connection_rank = 1
     ORDER BY m.marketplace_kind, m.observation_connection_id";

/// Confirmed observations streamed in `marketplace_listing_observations_latest` index order,
/// avoiding the view's window sort and per-row joins for ordinary unbound rows while routing any
/// bound, `SellerHub`, or Sedo asset through `DOMAIN_CONFIRMED_LISTINGS`.
const STREAM_CONFIRMED_LISTINGS: &str = "SELECT m.entity_id, m.marketplace_kind, m.listing_status,
        m.asking_price_currency, m.asking_price_amount, m.observation_availability,
        m.evidence_status, m.listing_observation_id, m.observation_run_id, m.observed_at,
        m.binding_connection_id, m.binding_resource_digest, m.binding_generation,
        m.observed_asset_generation
     FROM marketplace_listing_observations m
     WHERE m.workspace_id = ?1 AND m.confirmed = 1
     ORDER BY m.entity_id, m.marketplace_kind, m.observed_at DESC, m.listing_observation_id DESC";

const REPAIRED_LISTINGS: &str = "SELECT row_key FROM storage_repair_receipts
     WHERE workspace_id = ?1 AND repair_kind = 'listing_observation'";

const WORKSPACE_RUNS: &str =
    "SELECT r.observation_run_id, r.connection_id, r.rowid, r.connector_version
     FROM provider_observation_runs r
     JOIN local_provider_connections c
       ON c.workspace_id = r.workspace_id AND c.connection_id = r.connection_id
     WHERE r.workspace_id = ?1";

/// Deleted assets keep their observations until purged; only an archived asset can be deleted, so
/// the lifecycle index finds them without a table scan.
const DELETED_ASSETS: &str = "SELECT entity_id FROM domain_assets
     WHERE workspace_id = ?1 AND lifecycle_status = 'archived' AND deleted_at IS NOT NULL";

struct WorkspaceRunMeta {
    connection_idx: usize,
    rowid: i64,
    connector_version: Option<String>,
}

struct StreamMeta {
    deleted: HashSet<String>,
    repaired: HashSet<String>,
    runs: HashMap<String, WorkspaceRunMeta>,
    connections: Vec<String>,
}

struct FastWinner {
    connection_idx: usize,
    run_order: i64,
    observed_at: String,
    observation_id: String,
    kind: String,
    status: String,
    currency: Option<String>,
    amount: Option<String>,
    availability: String,
    evidence: String,
}

fn load_deleted_assets(
    connection: &Connection,
    workspace_id: &str,
) -> Result<HashSet<String>, PortfolioReadError> {
    connection
        .prepare(DELETED_ASSETS)
        .map_err(|_| PortfolioReadError::SchemaRejected)?
        .query_map(params![workspace_id], |row| row.get::<_, String>(0))
        .map_err(|_| PortfolioReadError::ProjectionRejected)?
        .collect::<rusqlite::Result<HashSet<String>>>()
        .map_err(|_| PortfolioReadError::StorageRejected)
}

fn load_stream_meta(
    connection: &Connection,
    workspace_id: &str,
) -> Result<StreamMeta, PortfolioReadError> {
    let deleted = load_deleted_assets(connection, workspace_id)?;
    let repaired = connection
        .prepare(REPAIRED_LISTINGS)
        .map_err(|_| PortfolioReadError::SchemaRejected)?
        .query_map(params![workspace_id], |row| row.get::<_, String>(0))
        .map_err(|_| PortfolioReadError::ProjectionRejected)?
        .collect::<rusqlite::Result<HashSet<String>>>()
        .map_err(|_| PortfolioReadError::StorageRejected)?;
    let mut connections = Vec::new();
    let mut conn_indices: HashMap<String, usize> = HashMap::new();
    let mut runs = HashMap::new();
    let mut stmt = connection
        .prepare(WORKSPACE_RUNS)
        .map_err(|_| PortfolioReadError::SchemaRejected)?;
    let mut rows = stmt
        .query(params![workspace_id])
        .map_err(|_| PortfolioReadError::ProjectionRejected)?;
    while let Some(row) = rows
        .next()
        .map_err(|_| PortfolioReadError::StorageRejected)?
    {
        let run_id: String = row
            .get(0)
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        let conn_id: String = row
            .get(1)
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        let rowid: i64 = row
            .get(2)
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        let connector_version: Option<String> = row
            .get(3)
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        let connection_idx = if let Some(&idx) = conn_indices.get(&conn_id) {
            idx
        } else {
            let idx = connections.len();
            conn_indices.insert(conn_id.clone(), idx);
            connections.push(conn_id);
            idx
        };
        runs.insert(
            run_id,
            WorkspaceRunMeta {
                connection_idx,
                rowid,
                connector_version,
            },
        );
    }
    Ok(StreamMeta {
        deleted,
        repaired,
        runs,
        connections,
    })
}

fn visit_view_rows(
    mut rows: rusqlite::Rows<'_>,
    deleted: &HashSet<String>,
    visit: &mut impl FnMut(&str, &str, rusqlite::Result<RawListing>) -> Result<(), PortfolioReadError>,
) -> Result<(), PortfolioReadError> {
    while let Some(row) = rows
        .next()
        .map_err(|_| PortfolioReadError::StorageRejected)?
    {
        let key = row
            .get::<_, String>(0)
            .and_then(|entity_id| Ok((entity_id, row.get::<_, String>(1)?)));
        let (entity_id, kind) = match key {
            Ok(key) => key,
            // A key of the wrong type belongs to no group; the visit rejects it.
            Err(error) => {
                visit("", "", Err(error))?;
                continue;
            }
        };
        if deleted.contains(&entity_id) {
            continue;
        }
        let observation_id: String = row
            .get(7)
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        if row
            .get::<_, bool>(8)
            .map_err(|_| PortfolioReadError::StorageRejected)?
        {
            continue;
        }
        let listing = (|| {
            Ok((
                entity_id,
                kind,
                row.get::<_, String>(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
                row.get(10)?,
                row.get(9)?,
            ))
        })();
        let observing_connection: String = row
            .get(11)
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        if !matches!(&listing, Ok((_, _, status, _, _, _, _, true, true)) if status == "unlisted") {
            visit(&observation_id, &observing_connection, listing)?;
        }
    }
    Ok(())
}

fn decode_fast_winner(
    row: &rusqlite::Row<'_>,
    kind: &str,
    run: &WorkspaceRunMeta,
) -> Option<FastWinner> {
    let rank_order = if kind == "afternic" { run.rowid } else { 0 };
    let observation_id = row.get::<_, String>(7).ok()?;
    let observed_at = row.get::<_, String>(9).ok()?;
    let status = row.get::<_, String>(2).ok()?;
    let currency = row.get::<_, Option<String>>(3).ok()?;
    let amount = row.get::<_, Option<String>>(4).ok()?;
    let availability = row.get::<_, String>(5).ok()?;
    let evidence = row.get::<_, String>(6).ok()?;
    Some(FastWinner {
        connection_idx: run.connection_idx,
        run_order: rank_order,
        observed_at,
        observation_id,
        kind: kind.to_owned(),
        status,
        currency,
        amount,
        availability,
        evidence,
    })
}

struct StreamContext<'c, 's> {
    connection: &'c Connection,
    workspace_id: &'c str,
    meta: &'c StreamMeta,
    domain_stmt: &'s mut Option<rusqlite::Statement<'c>>,
}

struct StreamEntityState {
    current_entity: Option<String>,
    needs_view: bool,
    winners: Vec<FastWinner>,
}

fn flush_stream_entity(
    context: &mut StreamContext<'_, '_>,
    entity_id: &str,
    needs_view: bool,
    winners: &mut Vec<FastWinner>,
    visit: &mut impl FnMut(&str, &str, rusqlite::Result<RawListing>) -> Result<(), PortfolioReadError>,
) -> Result<(), PortfolioReadError> {
    if needs_view {
        winners.clear();
        if context.domain_stmt.is_none() {
            *context.domain_stmt = Some(
                context
                    .connection
                    .prepare(DOMAIN_CONFIRMED_LISTINGS)
                    .map_err(|_| PortfolioReadError::SchemaRejected)?,
            );
        }
        let rows = context
            .domain_stmt
            .as_mut()
            .expect("prepared domain view query")
            .query(params![context.workspace_id, entity_id])
            .map_err(|_| PortfolioReadError::ProjectionRejected)?;
        return visit_view_rows(rows, &context.meta.deleted, visit);
    }
    if winners.len() > 1 {
        let connections = &context.meta.connections;
        winners.sort_by(|left, right| {
            left.kind.cmp(&right.kind).then_with(|| {
                connections[left.connection_idx].cmp(&connections[right.connection_idx])
            })
        });
    }
    for winner in winners.drain(..) {
        if context.meta.repaired.contains(&winner.observation_id) || winner.status == "unlisted" {
            continue;
        }
        visit(
            &winner.observation_id,
            &context.meta.connections[winner.connection_idx],
            Ok((
                entity_id.to_owned(),
                winner.kind,
                winner.status,
                winner.currency,
                winner.amount,
                winner.availability,
                winner.evidence,
                true,
                true,
            )),
        )?;
    }
    Ok(())
}

fn row_text<'a>(row: &'a rusqlite::Row<'_>, index: usize) -> Option<&'a str> {
    match row.get_ref(index) {
        Ok(ValueRef::Text(bytes)) => std::str::from_utf8(bytes).ok(),
        _ => None,
    }
}

fn ingest_stream_row(
    row: &rusqlite::Row<'_>,
    context: &mut StreamContext<'_, '_>,
    state: &mut StreamEntityState,
    visit: &mut impl FnMut(&str, &str, rusqlite::Result<RawListing>) -> Result<(), PortfolioReadError>,
) -> Result<(), PortfolioReadError> {
    let (Some(row_entity), Some(kind)) = (row_text(row, 0), row_text(row, 1)) else {
        let err = row
            .get::<_, String>(0)
            .and_then(|entity| Ok((entity, row.get::<_, String>(1)?)));
        return match err {
            Ok(_) => Err(PortfolioReadError::StorageRejected),
            Err(error) => visit("", "", Err(error)),
        };
    };
    if context.meta.deleted.contains(row_entity) {
        return Ok(());
    }
    if state.current_entity.as_deref() != Some(row_entity) {
        if let Some(prev) = state.current_entity.take() {
            flush_stream_entity(context, &prev, state.needs_view, &mut state.winners, visit)?;
        }
        state.current_entity = Some(row_entity.to_owned());
        state.needs_view = false;
    }
    if state.needs_view {
        return Ok(());
    }
    let Some(run_id) = row_text(row, 8) else {
        state.needs_view = true;
        return Ok(());
    };
    let Some(run) = context.meta.runs.get(run_id) else {
        return Ok(());
    };
    let complex = (10..=13).any(|index| !matches!(row.get_ref(index), Ok(ValueRef::Null)));
    let _ = &run.connector_version;
    if complex {
        state.needs_view = true;
        return Ok(());
    }
    let existing = state
        .winners
        .iter_mut()
        .find(|winner| winner.kind == kind && winner.connection_idx == run.connection_idx);
    if existing.is_some() && kind != "afternic" {
        return Ok(());
    }
    let Some(candidate) = decode_fast_winner(row, kind, run) else {
        state.needs_view = true;
        return Ok(());
    };
    match existing {
        Some(winner)
            if (
                candidate.run_order,
                candidate.observed_at.as_str(),
                candidate.observation_id.as_str(),
            ) > (
                winner.run_order,
                winner.observed_at.as_str(),
                winner.observation_id.as_str(),
            ) =>
        {
            *winner = candidate;
        }
        Some(_) => {}
        None => state.winners.push(candidate),
    }
    Ok(())
}

/// Visits the selected fact from every connection. Quarantining the selected row never falls back
/// to older evidence; an explicit unlisted fact removes only that connection from the sales desk.
///
/// `entity_id` narrows the scan to one domain. The visit also receives the observing connection,
/// kept apart from `RawListing` because repair receipts digest that tuple's stored columns.
fn for_each_latest(
    connection: &Connection,
    workspace_id: &str,
    entity_id: Option<&str>,
    mut visit: impl FnMut(&str, &str, rusqlite::Result<RawListing>) -> Result<(), PortfolioReadError>,
) -> Result<(), PortfolioReadError> {
    if let Some(domain) = entity_id {
        let deleted = load_deleted_assets(connection, workspace_id)?;
        let mut statement = connection
            .prepare(DOMAIN_CONFIRMED_LISTINGS)
            .map_err(|_| PortfolioReadError::SchemaRejected)?;
        let rows = statement
            .query(params![workspace_id, domain])
            .map_err(|_| PortfolioReadError::ProjectionRejected)?;
        return visit_view_rows(rows, &deleted, &mut visit);
    }
    let meta = load_stream_meta(connection, workspace_id)?;
    let mut stream_stmt = connection
        .prepare(STREAM_CONFIRMED_LISTINGS)
        .map_err(|_| PortfolioReadError::SchemaRejected)?;
    let mut rows = stream_stmt
        .query(params![workspace_id])
        .map_err(|_| PortfolioReadError::ProjectionRejected)?;
    let mut domain_stmt = None;
    let mut context = StreamContext {
        connection,
        workspace_id,
        meta: &meta,
        domain_stmt: &mut domain_stmt,
    };
    let mut state = StreamEntityState {
        current_entity: None,
        needs_view: false,
        winners: Vec::with_capacity(8),
    };
    while let Some(row) = rows
        .next()
        .map_err(|_| PortfolioReadError::StorageRejected)?
    {
        ingest_stream_row(row, &mut context, &mut state, &mut visit)?;
    }
    if let Some(prev) = state.current_entity {
        flush_stream_entity(
            &mut context,
            &prev,
            state.needs_view,
            &mut state.winners,
            &mut visit,
        )?;
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SalesReadSnapshot {
    pub schema_version: u8,
    pub kind: String,
    pub read_generation: u64,
    pub freshness: PortfolioReadFreshness,
    /// Listed domains in the workspace, not marketplace rows.
    pub total_rows: u32,
    /// Domains whose merged status is `active`.
    pub active_listing_count: u32,
    /// The exact sum of active asking prices; `None` when there is none, prices span currencies,
    /// an active domain has no single price, or the sum leaves the money contract.
    pub listed_value: Option<SalesMoney>,
    pub window: SalesWindow,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SalesWindow {
    pub start_index: u32,
    pub size: u16,
    pub rows: Vec<SalesListingRow>,
}

/// One listed domain merged across its markets.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SalesListingRow {
    pub entity_id: String,
    #[serde(flatten)]
    pub listing: ListingSummary,
    /// The listing actions the Host admits now, each on one market; filled by the Host from its
    /// authority (ADR-0034) and empty wherever no write is admitted.
    pub actions: Vec<SalesListingAction>,
}

/// One admitted listing action: the market it runs on and what it does.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SalesListingAction {
    pub marketplace: String,
    pub action: String,
}

/// A domain's listing merged across its markets, as the sales desk, the asset library and
/// domain detail all show it.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ListingSummary {
    /// Marketplace kinds in code-point order, each once.
    pub marketplaces: Vec<String>,
    /// A listing status, `unknown` when a market's state is unconfirmed, or `conflict` when two
    /// markets report different definite states; never one chosen on the person's behalf.
    pub listing_status: String,
    /// The price every market agrees on; `None` when it is unobserved or the markets differ.
    pub asking_price: Option<SalesMoney>,
}

/// One market's own listing of a domain, shown by domain detail beside the merged summary so the
/// person sees, and can change, each market's price (ADR-0034). The connection is the one whose
/// observation this is, so a write previews against exactly that account.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MarketListingView {
    pub marketplace: String,
    pub connection_id: String,
    /// The market's stored status, `unknown` while its evidence is unconfirmed.
    pub listing_status: String,
    pub asking_price: Option<SalesMoney>,
    /// Actions the Host admits now on this market's listing; filled from Host authority.
    pub actions: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct SalesMoney {
    pub currency: String,
    pub amount: String,
}

type RawListing = (
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    String,
    String,
    bool,
    bool,
);

/// A listing state as the desk keeps it: one byte instead of a string per domain.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum ListingStatus {
    Draft,
    Active,
    Reserved,
    Sold,
    Suspended,
    /// A market whose state is unconfirmed, or a domain with such a market.
    Unknown,
    /// Two markets report different definite states; never a stored state.
    Conflict,
}

impl ListingStatus {
    /// The stored states a listing observation may carry; anything else fails the read.
    fn stored(value: &str) -> Option<Self> {
        Some(match value {
            "draft" => Self::Draft,
            "active" => Self::Active,
            "reserved" => Self::Reserved,
            "sold" => Self::Sold,
            "suspended" => Self::Suspended,
            "unknown" => Self::Unknown,
            _ => return None,
        })
    }

    const fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Active => "active",
            Self::Reserved => "reserved",
            Self::Sold => "sold",
            Self::Suspended => "suspended",
            Self::Unknown => "unknown",
            Self::Conflict => "conflict",
        }
    }
}

/// A validated asking price: the currency code and the amount exactly as observed.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Price {
    currency: [u8; 3],
    amount: Box<str>,
}

impl Price {
    fn money(&self) -> SalesMoney {
        SalesMoney {
            // `money` admitted only three ASCII capitals.
            currency: self.currency.iter().copied().map(char::from).collect(),
            amount: self.amount.to_string(),
        }
    }
}

/// One market's validated listing, as the merge sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct MarketListing {
    /// The market's position in `LAUNCH_PLATFORMS`.
    market: u8,
    /// The listing status, or `Unknown` when the evidence is unavailable or unconfirmed.
    status: ListingStatus,
    price: Option<Price>,
}

/// One merged domain as the desk keeps it. The desk holds every listed domain for as long as its
/// generation lasts, so a row stays small: markets are a bit set over the launch platforms
/// and the state is one byte, making a row roughly a hundred bytes however many markets list it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct DeskRow {
    entity_id: Box<str>,
    /// Bit `i` set when `LAUNCH_PLATFORMS[i]` lists the domain.
    markets: u16,
    status: ListingStatus,
    price: Option<Price>,
    /// Whether any current market reports this domain as `active` or `reserved`.
    has_active_or_reserved: bool,
}

// The compact desk is transient, so platform positions never become persisted identities.
// Growing the platform registry must not silently overflow its membership representation.
const _: () = assert!(LAUNCH_PLATFORMS.len() <= u16::BITS as usize);

impl DeskRow {
    fn row(&self) -> SalesListingRow {
        SalesListingRow {
            entity_id: self.entity_id.to_string(),
            listing: self.summary(),
            actions: Vec::new(),
        }
    }

    fn summary(&self) -> ListingSummary {
        ListingSummary {
            // `LAUNCH_PLATFORMS` is in code-point order, so the bits read out in that order.
            marketplaces: LAUNCH_PLATFORMS
                .iter()
                .enumerate()
                .filter(|(index, _)| self.markets & (1 << index) != 0)
                .map(|(_, kind)| (*kind).to_owned())
                .collect(),
            listing_status: self.status.as_str().to_owned(),
            asking_price: self.price.as_ref().map(Price::money),
        }
    }
}

/// The merged desk of one workspace at one data generation.
///
/// The generation pairs `sales_listing_generation`, which every committed change to a row the merge
/// reads advances (its migration lists them), with `PRAGMA data_version`, which changes whenever
/// another connection commits. Neither moves while nothing the merge reads is written here, so
/// equal generations read equal listings, and a write elsewhere (a note, a DNS record, a target
/// price) keeps the desk. Only DDL, `VACUUM` or a backup-API write into the open database could
/// change listings without moving either, so anything that rewrites the open database that way must
/// reopen the connection, which drops the cache.
#[derive(Default)]
pub(crate) struct SalesCache(RefCell<Option<(String, DataGeneration, Arc<MergedDesk>)>>);

impl SalesCache {
    /// Whether the cache holds the workspace's desk merged at `generation`.
    pub(super) fn holds(&self, workspace_id: &str, generation: DataGeneration) -> bool {
        self.0
            .borrow()
            .as_ref()
            .is_some_and(|(workspace, cached, _)| {
                workspace == workspace_id && *cached == generation
            })
    }
}

impl SalesCache {
    /// The heap the cached desk requests from the allocator: a lower bound without allocator
    /// overhead.
    #[cfg(test)]
    pub(super) fn desk_bytes(&self) -> Option<usize> {
        self.0.borrow().as_ref().map(|(_, _, desk)| {
            desk.rows.capacity() * std::mem::size_of::<DeskRow>()
                + desk
                    .rows
                    .iter()
                    .map(|row| {
                        row.entity_id.len()
                            + row.price.as_ref().map_or(0, |price| price.amount.len())
                    })
                    .sum::<usize>()
        })
    }
}

pub(super) type DataGeneration = (i64, i64);

pub(super) fn data_generation(
    connection: &Connection,
) -> Result<DataGeneration, PortfolioReadError> {
    let data_version = connection
        .pragma_query_value(None, "data_version", |row| row.get(0))
        .map_err(|_| PortfolioReadError::StorageRejected)?;
    let listings = connection
        .query_row(
            "SELECT generation FROM sales_listing_generation WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|_| PortfolioReadError::StorageRejected)?;
    Ok((data_version, listings))
}

/// Every listed domain of the workspace, merged and in domain order, with the desk's metrics.
pub(super) struct MergedDesk {
    rows: Vec<DeskRow>,
    active: usize,
    active_or_reserved: usize,
    listed_value: Option<SalesMoney>,
}

pub(super) fn read_or_merge_desk_in_tx(
    tx: &Connection,
    requested_workspace_id: &str,
    cache: &SalesCache,
    before: DataGeneration,
    use_cache: bool,
) -> Result<(Arc<MergedDesk>, bool), PortfolioReadError> {
    let cached = if use_cache {
        cache
            .0
            .borrow()
            .as_ref()
            .filter(|(workspace, generation, _)| {
                workspace == requested_workspace_id && *generation == before
            })
            .map(|(_, _, desk)| Arc::clone(desk))
    } else {
        None
    };
    let hit = cached.is_some();
    let desk = match cached {
        Some(desk) => desk,
        None => Arc::new(merge_desk(tx, requested_workspace_id)?),
    };
    Ok((desk, hit))
}

pub(super) fn finalize_desk_cache(
    connection: &Connection,
    requested_workspace_id: &str,
    cache: &SalesCache,
    before: DataGeneration,
    desk: &Arc<MergedDesk>,
    hit: bool,
) -> Result<bool, PortfolioReadError> {
    if data_generation(connection)? == before {
        *cache.0.borrow_mut() = Some((requested_workspace_id.to_owned(), before, Arc::clone(desk)));
        Ok(true)
    } else if hit {
        *cache.0.borrow_mut() = None;
        Ok(false)
    } else {
        Ok(true)
    }
}

/// Both the filtered `listing_count` metric (`active` or `reserved` on at least one current
/// market) and the listing of each asset in `entity_ids`, from the same merged desk the sales desk
/// pages, so the asset library, domain detail and sales show one listing fact (ADR-0034).
pub(super) fn slice_asset_library_listings<'id>(
    desk: &MergedDesk,
    canonical_query: &str,
    entity_ids: impl IntoIterator<Item = &'id str>,
) -> Result<(u32, Vec<Option<ListingSummary>>), PortfolioReadError> {
    let active_or_reserved = if canonical_query.is_empty() {
        desk.active_or_reserved
    } else {
        let upper = format!("{canonical_query}{{");
        let start = desk
            .rows
            .partition_point(|row| row.entity_id.as_bytes() < canonical_query.as_bytes());
        let end = desk
            .rows
            .partition_point(|row| row.entity_id.as_bytes() < upper.as_bytes());
        desk.rows[start..end]
            .iter()
            .filter(|row| row.has_active_or_reserved)
            .count()
    };
    let listing_count =
        u32::try_from(active_or_reserved).map_err(|_| PortfolioReadError::ProjectionRejected)?;
    let summaries = entity_ids
        .into_iter()
        .map(|id| {
            desk.rows
                .binary_search_by(|row| row.entity_id.as_bytes().cmp(id.as_bytes()))
                .ok()
                .map(|index| desk.rows[index].summary())
        })
        .collect();
    Ok((listing_count, summaries))
}

pub(crate) struct ActiveSalesReader<'a> {
    connection: &'a Connection,
    cache: &'a SalesCache,
}

impl<'a> ActiveSalesReader<'a> {
    pub(crate) const fn new(connection: &'a Connection, cache: &'a SalesCache) -> Self {
        Self { connection, cache }
    }

    pub(crate) fn read(
        &self,
        requested_workspace_id: &str,
        start_index: u32,
        size: u16,
    ) -> Result<SalesReadSnapshot, PortfolioReadError> {
        match self.read_once(requested_workspace_id, start_index, size, true)? {
            Some(snapshot) => Ok(snapshot),
            // A commit landed while a cached desk was served, so it may predate this read's
            // snapshot; merge again without the cache.
            None => self
                .read_once(requested_workspace_id, start_index, size, false)?
                .ok_or(PortfolioReadError::StorageRejected),
        }
    }

    /// One read; `None` when `use_cache` served a desk whose generation moved during the read.
    fn read_once(
        &self,
        requested_workspace_id: &str,
        start_index: u32,
        size: u16,
        use_cache: bool,
    ) -> Result<Option<SalesReadSnapshot>, PortfolioReadError> {
        if start_index > 1_000_000 || !(1..=200).contains(&size) {
            return Err(PortfolioReadError::WindowRejected);
        }
        let Some((desk, freshness)) = self.desk(requested_workspace_id, use_cache)? else {
            return Ok(None);
        };
        let to_u32 =
            |value: usize| u32::try_from(value).map_err(|_| PortfolioReadError::ProjectionRejected);
        let start = usize::try_from(start_index).map_err(|_| PortfolioReadError::WindowRejected)?;
        let rows = desk
            .rows
            .iter()
            .skip(start)
            .take(usize::from(size))
            .map(DeskRow::row)
            .collect();
        Ok(Some(SalesReadSnapshot {
            schema_version: 1,
            kind: "sales".to_owned(),
            read_generation: 0,
            freshness,
            total_rows: to_u32(desk.rows.len())?,
            active_listing_count: to_u32(desk.active)?,
            listed_value: desk.listed_value.clone(),
            window: SalesWindow {
                start_index,
                size,
                rows,
            },
        }))
    }

    /// The workspace's merged desk and the freshness of the snapshot it was read in; `None` when
    /// `use_cache` served a desk whose generation moved during the read.
    fn desk(
        &self,
        requested_workspace_id: &str,
        use_cache: bool,
    ) -> Result<Option<(Arc<MergedDesk>, PortfolioReadFreshness)>, PortfolioReadError> {
        // The generation is read before the snapshot begins and again after it ends: only when the
        // two agree did no commit land in between, so the snapshot's data is that generation's.
        let before = data_generation(self.connection)?;
        let transaction = self
            .connection
            .unchecked_transaction()
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        validate_workspace(&transaction, requested_workspace_id)?;
        let (desk, hit) = read_or_merge_desk_in_tx(
            &transaction,
            requested_workspace_id,
            self.cache,
            before,
            use_cache,
        )?;
        let freshness = read_freshness(&transaction)?;
        transaction
            .commit()
            .map_err(|_| PortfolioReadError::StorageRejected)?;
        if !finalize_desk_cache(
            self.connection,
            requested_workspace_id,
            self.cache,
            before,
            &desk,
            hit,
        )? {
            return Ok(None);
        }
        Ok(Some((desk, freshness)))
    }
}

/// Scans, validates and merges every confirmed listing of the workspace.
///
/// It fails on every listing `rejected_listings` counts, never skipping one: the settings read
/// relies on that, taking a desk cached at a generation as proof that none is rejected. A merge
/// that tolerated a bad row would have to stop the settings read from using the cache.
fn merge_desk(
    transaction: &Connection,
    requested_workspace_id: &str,
) -> Result<MergedDesk, PortfolioReadError> {
    let mut desk = SalesDesk::new();
    let mut domain: Option<(String, Vec<MarketListing>)> = None;
    for_each_latest(transaction, requested_workspace_id, None, |_, _, raw| {
        let raw = raw.map_err(|_| PortfolioReadError::ProjectionRejected)?;
        let (entity_id, market) = project_listing(raw)?;
        match &mut domain {
            Some((current, markets)) if *current == entity_id => markets.push(market),
            _ => {
                if let Some((entity_id, markets)) = domain.take() {
                    desk.add(merge(entity_id.into_boxed_str(), &markets));
                }
                domain = Some((entity_id, vec![market]));
            }
        }
        Ok(())
    })?;
    if let Some((entity_id, markets)) = domain {
        desk.add(merge(entity_id.into_boxed_str(), &markets));
    }
    desk.rows.shrink_to_fit();
    Ok(MergedDesk {
        listed_value: desk.listed_value(),
        rows: desk.rows,
        active: desk.active,
        active_or_reserved: desk.active_or_reserved,
    })
}

/// One domain's listing: each market's own row, in market then connection order, and their merge.
///
/// Both come from one scan of the same view under the same validation as the desk (a bad row fails
/// the read closed rather than being skipped), merged by the desk's own `merge`, so detail's summary
/// is the sales row's and always agrees with its market rows without rebuilding the whole desk.
pub(crate) fn domain_listing(
    connection: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<(Option<ListingSummary>, Vec<MarketListingView>), PortfolioReadError> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|_| PortfolioReadError::StorageRejected)?;
    validate_workspace(&transaction, workspace_id)?;
    let mut markets = Vec::new();
    let mut views = Vec::new();
    for_each_latest(
        &transaction,
        workspace_id,
        Some(entity_id),
        |_, connection_id, raw| {
            let raw = raw.map_err(|_| PortfolioReadError::ProjectionRejected)?;
            let (_, market) = project_listing(raw)?;
            views.push(MarketListingView {
                marketplace: LAUNCH_PLATFORMS[usize::from(market.market)].to_owned(),
                connection_id: connection_id.to_owned(),
                listing_status: market.status.as_str().to_owned(),
                asking_price: market.price.as_ref().map(Price::money),
                actions: Vec::new(),
            });
            markets.push(market);
            Ok(())
        },
    )?;
    transaction
        .commit()
        .map_err(|_| PortfolioReadError::StorageRejected)?;
    let summary = (!markets.is_empty()).then(|| merge(entity_id.into(), &markets).summary());
    Ok((summary, views))
}

/// How many of the listings the desk merges fail validation. Any one fails the sales read closed;
/// settings diagnostics report the count so the cause is visible.
pub(super) fn rejected_listings(
    connection: &Connection,
    workspace_id: &str,
) -> Result<u32, PortfolioReadError> {
    let mut rejected = 0_u32;
    for_each_latest(connection, workspace_id, None, |_, _, raw| {
        if super::unreadable_row(raw, project_listing)? {
            rejected = rejected.saturating_add(1);
        }
        Ok(())
    })?;
    Ok(rejected)
}

/// The latest listing observations `rejected_listings` counts, with their stored columns serialized
/// for the repair receipt's digest (ADR-0019).
pub(super) fn rejected_listing_ids(
    connection: &Connection,
    workspace_id: &str,
) -> Result<Vec<(String, String)>, PortfolioReadError> {
    let mut rejected = Vec::new();
    for_each_latest(connection, workspace_id, None, |observation_id, _, raw| {
        let shown = format!("{raw:?}");
        if super::unreadable_row(raw, project_listing)? {
            if observation_id.is_empty() {
                // Only a key of the wrong type reaches here without an ID; no receipt can name it.
                return Err(PortfolioReadError::StorageRejected);
            }
            rejected.push((observation_id.to_owned(), shown));
        }
        Ok(())
    })?;
    Ok(rejected)
}

/// Folds merged domains, in order, into the desk and its workspace-wide metrics.
struct SalesDesk {
    rows: Vec<DeskRow>,
    active: usize,
    active_or_reserved: usize,
    /// The running sum of active prices in units of 10^-8; `Err` once no single total exists.
    value: Result<Option<([u8; 3], i128)>, ()>,
}

impl SalesDesk {
    const fn new() -> Self {
        Self {
            rows: Vec::new(),
            active: 0,
            active_or_reserved: 0,
            value: Ok(None),
        }
    }

    fn add(&mut self, row: DeskRow) {
        if row.has_active_or_reserved {
            self.active_or_reserved += 1;
        }
        if row.status == ListingStatus::Active {
            self.active += 1;
            self.value = match (std::mem::replace(&mut self.value, Err(())), &row.price) {
                (Ok(None), Some(price)) => Ok(Some((price.currency, units(&price.amount)))),
                (Ok(Some((currency, sum))), Some(price)) if currency == price.currency => {
                    Ok(Some((currency, sum + units(&price.amount))))
                }
                // An active domain without one price, or a second currency, leaves no total that
                // would not silently under-report.
                _ => Err(()),
            };
        }
        self.rows.push(row);
    }

    fn listed_value(&self) -> Option<SalesMoney> {
        let Ok(Some((currency, sum))) = &self.value else {
            return None;
        };
        let whole = sum / UNITS;
        let fraction = format!("{:08}", sum % UNITS);
        let fraction = fraction.trim_end_matches('0');
        // The money contract allows at most 16 whole digits; a larger total is not reported.
        let whole = whole.to_string();
        (whole.len() <= 16).then(|| SalesMoney {
            currency: currency.iter().copied().map(char::from).collect(),
            amount: if fraction.is_empty() {
                whole
            } else {
                format!("{whole}.{fraction}")
            },
        })
    }
}

const UNITS: i128 = 100_000_000;

/// An amount `money` already accepted (at most 16 whole and 8 fraction digits) in units of 10^-8,
/// so equal prices compare equal however many trailing zeros they carry.
fn units(amount: &str) -> i128 {
    let (whole, fraction) = amount.split_once('.').unwrap_or((amount, ""));
    let whole_units = whole
        .bytes()
        .fold(0_i128, |value, byte| value * 10 + i128::from(byte - b'0'));
    let mut fraction_units = 0_i128;
    let bytes = fraction.as_bytes();
    for index in 0..8 {
        let digit = bytes.get(index).copied().unwrap_or(b'0') - b'0';
        fraction_units = fraction_units * 10 + i128::from(digit);
    }
    whole_units * UNITS + fraction_units
}

/// The domain's listing across markets, never chosen on the person's behalf: two different definite
/// states are a conflict, a state another market has not confirmed stays unknown, and differing
/// prices have no single value.
fn merge(entity_id: Box<str>, markets: &[MarketListing]) -> DeskRow {
    let mut definite_count = 0_u8;
    let mut only_definite = ListingStatus::Unknown;
    let mut all_known = true;
    let mut seen_mask = 0_u8;
    for market in markets {
        if market.status == ListingStatus::Unknown {
            all_known = false;
        } else {
            let bit = 1_u8 << (market.status as u8);
            if seen_mask & bit == 0 {
                seen_mask |= bit;
                definite_count += 1;
                only_definite = market.status;
            }
        }
    }
    let status = match (definite_count, all_known) {
        (1, true) => only_definite,
        (2.., _) => ListingStatus::Conflict,
        _ => ListingStatus::Unknown,
    };
    let first = markets.first().and_then(|market| market.price.as_ref());
    let same = |price: Option<&Price>| match (first, price) {
        (None, None) => true,
        (Some(left), Some(right)) => {
            left.currency == right.currency && units(&left.amount) == units(&right.amount)
        }
        _ => false,
    };
    let price = markets
        .iter()
        .all(|market| same(market.price.as_ref()))
        .then(|| first.cloned())
        .flatten();
    let has_active_or_reserved = markets.iter().any(|market| {
        matches!(
            market.status,
            ListingStatus::Active | ListingStatus::Reserved
        )
    });
    DeskRow {
        entity_id,
        markets: markets
            .iter()
            .fold(0, |markets, market| markets | (1 << market.market)),
        status,
        price,
        has_active_or_reserved,
    }
}

fn closed(value: String, allowed: &[&str]) -> Result<String, PortfolioReadError> {
    if allowed.contains(&value.as_str()) {
        Ok(value)
    } else {
        Err(PortfolioReadError::ProjectionRejected)
    }
}
/// Accepts the same decimal shape as the client commerce money contract; anything else fails.
fn money(
    currency: Option<String>,
    amount: Option<String>,
) -> Result<Option<Price>, PortfolioReadError> {
    match (currency, amount) {
        (None, None) => Ok(None),
        (Some(currency), Some(amount)) => {
            let currency_ok =
                currency.len() == 3 && currency.bytes().all(|byte| byte.is_ascii_uppercase());
            let (whole, fraction) = amount
                .split_once('.')
                .map_or((amount.as_str(), None), |(whole, fraction)| {
                    (whole, Some(fraction))
                });
            let whole_ok = !whole.is_empty()
                && whole.len() <= 16
                && whole.bytes().all(|byte| byte.is_ascii_digit())
                && (whole == "0" || !whole.starts_with('0'));
            let fraction_ok = fraction.is_none_or(|fraction| {
                (1..=8).contains(&fraction.len())
                    && fraction.bytes().all(|byte| byte.is_ascii_digit())
            });
            match (currency_ok && whole_ok && fraction_ok, currency.as_bytes()) {
                (true, &[a, b, c]) => Ok(Some(Price {
                    currency: [a, b, c],
                    amount: amount.into_boxed_str(),
                })),
                _ => Err(PortfolioReadError::ProjectionRejected),
            }
        }
        _ => Err(PortfolioReadError::ProjectionRejected),
    }
}

fn project_listing(raw: RawListing) -> Result<(String, MarketListing), PortfolioReadError> {
    let (
        entity_id,
        kind,
        status,
        currency,
        amount,
        availability,
        evidence,
        binding_fresh,
        binding_valid,
    ) = raw;
    if !binding_valid {
        return Err(PortfolioReadError::ProjectionRejected);
    }
    // A formerly absent Listing cannot establish current absence after its binding or connection
    // changes. Retain that historical evidence as unknown until a fresh exact observation arrives.
    let status = if status == "unlisted" && !binding_fresh {
        ListingStatus::Unknown
    } else {
        ListingStatus::stored(&status).ok_or(PortfolioReadError::ProjectionRejected)?
    };
    let availability = closed(availability, &["available", "unavailable"])?;
    let evidence = closed(evidence, &["confirmed", "stale", "conflicted", "unknown"])?;
    let market = LAUNCH_PLATFORMS
        .iter()
        .position(|platform| *platform == kind)
        .and_then(|index| u8::try_from(index).ok())
        .ok_or(PortfolioReadError::ProjectionRejected)?;
    Ok((
        entity_id,
        MarketListing {
            market,
            // Unconfirmed or unavailable evidence never presents as a definite listing state.
            status: if availability == "available" && evidence == "confirmed" && binding_fresh {
                status
            } else {
                ListingStatus::Unknown
            },
            price: money(currency, amount)?,
        },
    ))
}

/// Each market whose listing writes the Desktop runs: its write capability and the actions it
/// supports on an active listing. Every action names an existing plan flow (preview, one
/// approval, local dispatch, exact read-back); a market absent here offers no action.
const LISTING_WRITES: &[(&str, &str, &[&str])] = &[
    (
        "afternic",
        "afternic:marketplace:write",
        &["change_price", "delist_listing"],
    ),
    (
        "atom",
        super::capability_qualification::ATOM_MARKETPLACE_WRITE,
        &["delist_listing"],
    ),
    (
        "sedo",
        super::capability_qualification::SEDO_MARKETPLACE_WRITE,
        &["change_price", "delist_listing"],
    ),
    (
        "spaceship",
        super::capability_qualification::SPACESHIP_MARKETPLACE_WRITE,
        &["change_price", "delist_listing"],
    ),
];

/// Fills a row's actions (ADR-0034). `admitted` answers whether a write capability may run now:
/// qualified, granted, and the Host writable. Only an `active` merged listing takes an action:
/// an unknown or conflicting state leaves nothing to act on safely, and the merge reports
/// `unknown` for a market whose binding is no longer valid.
pub(crate) fn admit_listing_actions(row: &mut SalesListingRow, admitted: impl Fn(&str) -> bool) {
    row.actions.clear();
    if row.listing.listing_status != "active" {
        return;
    }
    for (market, capability, actions) in LISTING_WRITES {
        if row.listing.marketplaces.iter().any(|kind| kind == market) && admitted(capability) {
            row.actions
                .extend(actions.iter().map(|action| SalesListingAction {
                    marketplace: (*market).to_owned(),
                    action: (*action).to_owned(),
                }));
        }
    }
}

/// Fills one market's actions by the same table and admission as a sales row, judged on that
/// market's own status: only an active listing there takes a write.
pub(crate) fn admit_market_actions(view: &mut MarketListingView, admitted: impl Fn(&str) -> bool) {
    view.actions.clear();
    if view.listing_status != "active" {
        return;
    }
    if let Some((_, capability, actions)) = LISTING_WRITES
        .iter()
        .find(|(market, _, _)| *market == view.marketplace)
        && admitted(capability)
    {
        view.actions
            .extend(actions.iter().map(|action| (*action).to_owned()));
    }
}

#[cfg(test)]
mod tests {
    use super::{ListingSummary, SalesListingAction, SalesListingRow, admit_listing_actions};

    #[test]
    fn listing_actions_follow_the_market_status_and_admitted_writes() {
        let row = |markets: &[&str], status: &str| SalesListingRow {
            entity_id: "a.test".to_owned(),
            listing: ListingSummary {
                marketplaces: markets.iter().map(|m| (*m).to_owned()).collect(),
                listing_status: status.to_owned(),
                asking_price: None,
            },
            actions: vec![SalesListingAction {
                marketplace: "stale".to_owned(),
                action: "stale".to_owned(),
            }],
        };
        let pairs = |row: &SalesListingRow| {
            row.actions
                .iter()
                .map(|a| (a.marketplace.clone(), a.action.clone()))
                .collect::<Vec<_>>()
        };
        let all = |_: &str| true;
        let mut active = row(&["atom", "sedo", "spaceship"], "active");
        admit_listing_actions(&mut active, all);
        assert_eq!(
            pairs(&active),
            [
                ("atom".into(), "delist_listing".into()),
                ("sedo".into(), "change_price".into()),
                ("sedo".into(), "delist_listing".into()),
                ("spaceship".into(), "change_price".into()),
                ("spaceship".into(), "delist_listing".into()),
            ]
        );
        // Only the admitted write counts, and a non-active state offers nothing.
        let mut one = row(&["atom", "spaceship"], "active");
        admit_listing_actions(&mut one, |capability| {
            capability == super::super::capability_qualification::SPACESHIP_MARKETPLACE_WRITE
        });
        assert_eq!(pairs(&one).len(), 2);
        assert!(one.actions.iter().all(|a| a.marketplace == "spaceship"));
        for status in ["unknown", "conflict", "sold", "draft", "reserved"] {
            let mut other = row(&["spaceship"], status);
            admit_listing_actions(&mut other, all);
            assert!(other.actions.is_empty(), "{status}");
        }
        let mut none = row(&["spaceship"], "active");
        admit_listing_actions(&mut none, |_| false);
        assert!(none.actions.is_empty());
    }
    use super::{ListingStatus, MarketListing, SalesDesk, SalesMoney, merge, money};
    use crate::active_workspace::launch_platforms::LAUNCH_PLATFORMS;

    #[test]
    fn market_actions_follow_that_market_status_and_admitted_writes() {
        let view = |marketplace: &str, status: &str| super::MarketListingView {
            marketplace: marketplace.to_owned(),
            connection_id: "connection".to_owned(),
            listing_status: status.to_owned(),
            asking_price: None,
            actions: vec!["stale".to_owned()],
        };
        let mut spaceship = view("spaceship", "active");
        super::admit_market_actions(&mut spaceship, |_| true);
        assert_eq!(spaceship.actions, ["change_price", "delist_listing"]);
        let mut atom = view("atom", "active");
        super::admit_market_actions(&mut atom, |_| true);
        assert_eq!(atom.actions, ["delist_listing"]);
        // Not admitted, not active there, or a market with no write: nothing to act on.
        let mut refused = view("afternic", "active");
        super::admit_market_actions(&mut refused, |_| false);
        assert!(refused.actions.is_empty());
        let mut unknown = view("afternic", "unknown");
        super::admit_market_actions(&mut unknown, |_| true);
        assert!(unknown.actions.is_empty());
        let mut sedo = view("sedo", "active");
        super::admit_market_actions(&mut sedo, |_| true);
        assert_eq!(sedo.actions, ["change_price", "delist_listing"]);
        let mut porkbun = view("porkbun", "active");
        super::admit_market_actions(&mut porkbun, |_| true);
        assert!(porkbun.actions.is_empty());
    }

    fn market(kind: &str, status: &str, price: Option<(&str, &str)>) -> MarketListing {
        MarketListing {
            market: u8::try_from(LAUNCH_PLATFORMS.iter().position(|p| *p == kind).unwrap())
                .unwrap(),
            status: ListingStatus::stored(status).unwrap(),
            price: money(
                price.map(|(currency, _)| currency.to_owned()),
                price.map(|(_, amount)| amount.to_owned()),
            )
            .unwrap(),
        }
    }

    #[test]
    fn merged_market_membership_keeps_platforms_beyond_the_eighth_bit() {
        let listings: Vec<_> = LAUNCH_PLATFORMS
            .iter()
            .map(|kind| market(kind, "active", None))
            .collect();
        let row = merge("a.test".into(), &listings).row();
        assert_eq!(row.listing.marketplaces, LAUNCH_PLATFORMS);
        assert_eq!(row.listing.listing_status, "active");
    }

    #[test]
    fn merge_never_chooses_a_state_or_price_for_the_person() {
        let status = |markets: &[MarketListing]| {
            merge("a.test".into(), markets).row().listing.listing_status
        };
        assert_eq!(status(&[market("atom", "active", None)]), "active");
        assert_eq!(
            status(&[
                market("afternic", "active", None),
                market("atom", "active", None)
            ]),
            "active"
        );
        // A market that has not confirmed its state keeps the domain unknown.
        assert_eq!(
            status(&[
                market("afternic", "active", None),
                market("atom", "unknown", None)
            ]),
            "unknown"
        );
        assert_eq!(status(&[market("atom", "unknown", None)]), "unknown");
        // Two definite states conflict, even beside an unknown one.
        assert_eq!(
            status(&[
                market("afternic", "active", None),
                market("atom", "sold", None),
                market("godaddy", "unknown", None)
            ]),
            "conflict"
        );
        let price =
            |markets: &[MarketListing]| merge("a.test".into(), markets).row().listing.asking_price;
        assert_eq!(
            price(&[
                market("afternic", "active", Some(("USD", "10.50"))),
                market("atom", "active", Some(("USD", "10.5")))
            ]),
            Some(SalesMoney {
                currency: "USD".to_owned(),
                amount: "10.50".to_owned()
            })
        );
        for other in [Some(("EUR", "10.5")), Some(("USD", "10.51")), None] {
            assert_eq!(
                price(&[
                    market("afternic", "active", Some(("USD", "10.5"))),
                    market("atom", "active", other)
                ]),
                None
            );
        }
    }

    #[test]
    fn listed_value_is_exact_and_stays_within_the_money_contract() {
        let mut desk = SalesDesk::new();
        for amount in ["0.00000001", "0.1", "0.2"] {
            desk.add(merge(
                "a.test".into(),
                &[market("atom", "active", Some(("USD", amount)))],
            ));
        }
        assert_eq!(desk.listed_value().unwrap().amount, "0.30000001");
        assert_eq!(desk.rows.len(), 3);

        let mut large = SalesDesk::new();
        for _ in 0..2 {
            large.add(merge(
                "a.test".into(),
                &[market("atom", "active", Some(("USD", "9999999999999999")))],
            ));
        }
        assert_eq!(large.active, 2);
        assert_eq!(large.listed_value(), None);
    }
}
