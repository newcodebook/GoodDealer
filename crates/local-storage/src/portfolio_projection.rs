use std::fmt::{Debug, Display, Formatter};

use serde::{Deserialize, Serialize};

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, PartialEq, Eq)]
#[allow(
    clippy::enum_variant_names,
    reason = "the Rejected suffix keeps every fail-closed boundary code explicit at call sites"
)]
pub enum PortfolioReadError {
    StorageRejected,
    SchemaRejected,
    CredentialSchemaRebuildRequired,
    WorkspaceRejected,
    ProjectionRejected,
    RevisionRejected,
    AssetNotFound,
    QueryRejected,
    WindowRejected,
}

impl PortfolioReadError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::StorageRejected => "LOCAL_STORAGE_REJECTED",
            Self::SchemaRejected => "LOCAL_SCHEMA_REJECTED",
            Self::CredentialSchemaRebuildRequired => "RebuildRequired(P0_07_CREDENTIAL_SCHEMA)",
            Self::WorkspaceRejected => "LOCAL_WORKSPACE_REJECTED",
            Self::ProjectionRejected => "LOCAL_PROJECTION_REJECTED",
            Self::RevisionRejected => "LOCAL_REVISION_REJECTED",
            Self::AssetNotFound => "LOCAL_ASSET_NOT_FOUND",
            Self::QueryRejected => "LOCAL_QUERY_REJECTED",
            Self::WindowRejected => "LOCAL_WINDOW_REJECTED",
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioReadFreshness {
    pub source: String,
    pub read_only_reason: Option<String>,
    pub server_revision: u64,
    pub last_replication_activity_at: Option<String>,
    pub last_successful_provider_observation_at: Option<String>,
    pub can_edit: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssetLibraryRow {
    pub id: String,
    pub domain: String,
    pub tags: Vec<String>,
    pub registrar: Option<String>,
    pub lifecycle_status: String,
    pub sync_status: String,
    pub target_price: Option<Money>,
    pub expires_on: Option<String>,
    /// Whether the renewals desk lists this asset, by the same predicate and Host date as the
    /// expiring count, so a highlight never disagrees with the desk it leads to.
    pub expiring: bool,
    pub asset_version: u64,
    /// The registration date every current registrar observation agrees on (ADR-0034).
    pub registered_on: Option<String>,
    /// The listing exactly as the sales desk merges it; `None` when no market lists the asset.
    pub listing: Option<crate::active_workspace::sales::ListingSummary>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssetLibraryWindow {
    pub start_index: u32,
    pub size: u16,
    pub rows: Vec<AssetLibraryRow>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssetLibraryReadSnapshot {
    pub schema_version: u8,
    pub kind: String,
    pub read_generation: u64,
    pub freshness: PortfolioReadFreshness,
    pub total_rows: u32,
    pub total_value: Option<Money>,
    pub expiring_within60_days: u32,
    pub conflict_count: u32,
    pub listing_count: u32,
    pub window: AssetLibraryWindow,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DomainDetailAsset {
    pub id: String,
    pub domain: String,
    pub tags: Vec<String>,
    pub registrar: Option<String>,
    pub lifecycle_status: String,
    pub sync_status: String,
    pub target_price: Option<Money>,
    pub expires_on: Option<String>,
    /// The asset library row's `expiring`, for the same asset.
    pub expiring: bool,
    /// The asset library row's `registered_on` and `listing`, for the same asset.
    pub registered_on: Option<String>,
    pub listing: Option<crate::active_workspace::sales::ListingSummary>,
    pub acquired_on: Option<String>,
    pub acquisition_cost: Option<Money>,
    pub auto_renew: Option<bool>,
    pub registrar_lock: Option<bool>,
    pub note: Option<String>,
    pub asset_version: u64,
    pub portfolio_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DomainDetailReadSnapshot {
    pub schema_version: u8,
    pub kind: String,
    pub read_generation: u64,
    pub freshness: PortfolioReadFreshness,
    pub state: String,
    pub asset: DomainDetailAsset,
    pub conflict_fields: Vec<String>,
    /// Each market's own listing of the asset; `asset.listing` is their merge.
    pub market_listings: Vec<crate::active_workspace::sales::MarketListingView>,
}

impl Display for PortfolioReadError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.code())
    }
}

impl Debug for PortfolioReadError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.code())
    }
}

impl std::error::Error for PortfolioReadError {}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Money {
    pub currency: String,
    pub amount: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DomainAssetProjectionRow {
    pub entity_id: String,
    pub note: Option<String>,
    pub portfolio_id: Option<String>,
    pub tags: Vec<String>,
    pub target_price: Option<Money>,
}

#[cfg(test)]
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioReadSnapshot {
    pub workspace_id: String,
    pub domains: Vec<DomainAssetProjectionRow>,
    pub applied_through_server_revision: u64,
    pub last_replication_activity_at: Option<String>,
    pub last_successful_provider_observation_at: Option<String>,
}

pub(crate) fn validate_projection(
    rows: &[DomainAssetProjectionRow],
) -> Result<(), PortfolioReadError> {
    let mut previous: Option<&str> = None;
    for row in rows {
        validate_domain_asset_id(&row.entity_id)?;
        if previous.is_some_and(|value| value.as_bytes() >= row.entity_id.as_bytes()) {
            return Err(PortfolioReadError::ProjectionRejected);
        }
        previous = Some(&row.entity_id);
        if let Some(note) = &row.note
            && (note.chars().count() > 10_000 || note.chars().any(is_forbidden_text_character))
        {
            return Err(PortfolioReadError::ProjectionRejected);
        }
        if let Some(portfolio_id) = &row.portfolio_id {
            validate_identifier(portfolio_id)?;
        }
        if row.tags.len() > 128 {
            return Err(PortfolioReadError::ProjectionRejected);
        }
        let mut previous_tag: Option<&str> = None;
        for tag in &row.tags {
            if tag.is_empty()
                || tag.chars().count() > 64
                || tag.trim() != tag
                || tag.chars().any(is_forbidden_text_character)
                || previous_tag.is_some_and(|value| value.as_bytes() >= tag.as_bytes())
            {
                return Err(PortfolioReadError::ProjectionRejected);
            }
            previous_tag = Some(tag);
        }
        if let Some(price) = &row.target_price
            && (!valid_currency(&price.currency) || !valid_amount(&price.amount))
        {
            return Err(PortfolioReadError::ProjectionRejected);
        }
    }
    Ok(())
}

pub(crate) fn validate_identifier(value: &str) -> Result<(), PortfolioReadError> {
    if value.is_empty()
        || value.len() > 160
        || !value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
    {
        return Err(PortfolioReadError::ProjectionRejected);
    }
    Ok(())
}

pub(crate) fn validate_domain_asset_id(value: &str) -> Result<(), PortfolioReadError> {
    if value.len() > 253 || value.len() < 3 || value != value.to_ascii_lowercase() {
        return Err(PortfolioReadError::ProjectionRejected);
    }
    let mut labels = value.split('.').peekable();
    if labels.peek().is_none() || !value.contains('.') {
        return Err(PortfolioReadError::ProjectionRejected);
    }
    for label in labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            return Err(PortfolioReadError::ProjectionRejected);
        }
    }
    Ok(())
}

pub(crate) fn validate_revision(value: i64) -> Result<u64, PortfolioReadError> {
    let value = u64::try_from(value).map_err(|_| PortfolioReadError::RevisionRejected)?;
    if value > MAX_SAFE_INTEGER {
        return Err(PortfolioReadError::RevisionRejected);
    }
    Ok(value)
}

pub(crate) fn validate_timestamp(
    value: Option<String>,
) -> Result<Option<String>, PortfolioReadError> {
    let Some(value) = value else { return Ok(None) };
    let bytes = value.as_bytes();
    if bytes.len() != 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'Z'
        || !bytes.iter().enumerate().all(|(index, byte)| {
            matches!(index, 4 | 7 | 10 | 13 | 16 | 19) || byte.is_ascii_digit()
        })
    {
        return Err(PortfolioReadError::ProjectionRejected);
    }
    let number =
        |start: usize, end: usize| -> u32 { value[start..end].parse::<u32>().unwrap_or(u32::MAX) };
    let year = number(0, 4);
    let month = number(5, 7);
    let day = number(8, 10);
    let hour = number(11, 13);
    let minute = number(14, 16);
    let second = number(17, 19);
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    if day == 0 || day > max_day || hour > 23 || minute > 59 || second > 59 {
        return Err(PortfolioReadError::ProjectionRejected);
    }
    Ok(Some(value))
}

/// A `YYYY-MM-DD` calendar date, by the same digit and calendar rules as `validate_timestamp` and
/// the Renderer's `z.iso.date()`; SQLite's `date()` round-trip accepts exactly the same values.
pub(crate) fn valid_date(value: &str) -> bool {
    value.len() == 10 && validate_timestamp(Some(format!("{value}T00:00:00Z"))).is_ok()
}

pub(crate) fn is_forbidden_text_character(character: char) -> bool {
    character.is_control()
        || matches!(character as u32, 0x00ad | 0x061c | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x206f | 0xfeff | 0xfff9..=0xfffb)
}

/// One rule for a registrar name wherever a read reports it (asset rows and renewals), matching the
/// Renderer's `registrarNameSchema`: 1–128 characters (Zod 4 counts code points, as `chars` does)
/// with no control, bidirectional or invisible formatting characters.
///
/// Two display-text rules exist on purpose. Registrar names and asset text (tags, notes) use this
/// safe-text set, counted in code points: they come from providers or the person's portfolio, and
/// script-specific format characters such as U+0600 ARABIC NUMBER SIGN are legitimate there, so
/// only the characters that can hide or reorder text are refused. Connection labels
/// (`valid_connection_label`) are short names the person types for an account, counted in UTF-16
/// units like the Renderer's input, and refuse every control and format character.
pub(crate) fn valid_registrar_name(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= 128
        && !value.chars().any(is_forbidden_text_character)
}

/// Maximum length of a Provider connection label, in UTF-16 code units like the Renderer schema.
pub(crate) const CONNECTION_LABEL_MAX_UTF16: usize = 120;

/// One rule for connection labels, applied when a label is written and when any read reports it,
/// so a label the Host accepted can never fail a later read. Control and Unicode format characters
/// (general category Cf) are rejected, matching the Renderer's `\p{Cc}\p{Cf}` check.
pub(crate) fn valid_connection_label(value: &str) -> bool {
    !value.is_empty()
        && value.encode_utf16().count() <= CONNECTION_LABEL_MAX_UTF16
        && !value.chars().any(|character| {
            character.is_control()
                || matches!(character as u32, 0x00ad | 0x0600..=0x0605 | 0x061c | 0x06dd | 0x070f | 0x0890..=0x0891 | 0x08e2 | 0x180e | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x2064 | 0x2066..=0x206f | 0xfeff | 0xfff9..=0xfffb | 0x110bd | 0x110cd | 0x13430..=0x1343f | 0x1bca0..=0x1bca3 | 0x1d173..=0x1d17a | 0xe0001 | 0xe0020..=0xe007f)
        })
}

pub(crate) fn valid_currency(value: &str) -> bool {
    value.len() == 3 && value.bytes().all(|byte| byte.is_ascii_uppercase())
}

pub(crate) fn valid_amount(value: &str) -> bool {
    let (whole, fractional) = value
        .split_once('.')
        .map_or((value, None), |(whole, part)| (whole, Some(part)));
    if whole.is_empty()
        || whole.len() > 16
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || (whole.len() > 1 && whole.starts_with('0'))
    {
        return false;
    }
    fractional.is_none_or(|part| {
        !part.is_empty()
            && part.len() <= 8
            && part.bytes().all(|byte| byte.is_ascii_digit())
            && !part.ends_with('0')
    })
}

#[cfg(test)]
mod connection_label_tests {
    use super::valid_connection_label;

    #[test]
    fn connection_labels_are_bounded_in_utf16_units_and_reject_hidden_characters() {
        assert!(valid_connection_label("Cloudflare 主账户"));
        assert!(valid_connection_label(&"a".repeat(120)));
        assert!(valid_connection_label(&"\u{1F310}".repeat(60)));
        for rejected in [
            String::new(),
            "a".repeat(121),
            "\u{1F310}".repeat(61),
            "Cloud\u{7}flare".to_owned(),
            "Cloud\u{200B}flare".to_owned(),
            "Cloud\u{202E}flare".to_owned(),
            "Cloud\u{FEFF}flare".to_owned(),
            "Cloud\u{E0041}flare".to_owned(),
            // Labels reject every format character, unlike registrar names: see `valid_registrar_name`.
            "Cloud\u{600}flare".to_owned(),
        ] {
            assert!(!valid_connection_label(&rejected), "{rejected:?}");
        }
    }
}
