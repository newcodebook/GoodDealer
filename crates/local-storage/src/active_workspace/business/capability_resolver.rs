//! Attribute- and descriptor-driven domain workflow planner (`DomainCapabilityResolver`, ADR-0036).
//! Plans single-step and causal DAG multi-step workflows purely from normalized domain bindings,
//! active connection grants, and `@gooddealer/protocol`-aligned capability descriptors.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::provider_action_evidence::{
    ProviderActionKind, random_id, target_evidence_digest, terms_evidence_digest,
};
use super::{BusinessDatabaseError, hex_digest, validate_domain_asset_id};
use crate::active_workspace::launch_platforms::LAUNCH_PLATFORMS;

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_PLAN_STEPS: usize = 2_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceActionKind {
    CreateListing,
    RepriceListing,
    UpdateTerms,
    DelistListing,
    ReactivateOwnershipReview,
}

impl MarketplaceActionKind {
    #[must_use]
    pub const fn to_provider_action(self) -> ProviderActionKind {
        match self {
            Self::CreateListing => ProviderActionKind::CreateListing,
            Self::RepriceListing => ProviderActionKind::RepriceListing,
            Self::UpdateTerms => ProviderActionKind::UpdateTerms,
            Self::DelistListing => ProviderActionKind::DelistListing,
            Self::ReactivateOwnershipReview => ProviderActionKind::ReactivateOwnershipReview,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "models independent capability flags for UI field rendering"
)]
pub struct MarketplaceFieldSupport {
    pub buy_now_price: bool,
    pub min_offer_price: bool,
    pub floor_price: bool,
    pub lease_to_own: bool,
    pub auto_accept: bool,
    pub hide_price: bool,
    pub for_sale_status: bool,
    pub fixed_price: bool,
    pub domain_language: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "models orthogonal marketplace pricing and workflow capabilities"
)]
pub struct MarketplaceCapabilityDescriptor {
    pub platform: &'static str,
    pub supported_currencies: &'static [&'static str],
    pub price_granularity: &'static str,
    pub min_price_cents: u64,
    pub min_offer_min_cents: Option<u64>,
    pub max_price_cents: u64,
    pub max_batch_size: usize,
    pub supports_decimal_cents: bool,
    pub supports_zero_clearing_price: bool,
    pub supports_immediate_anchor: bool,
    pub requires_ownership_verification: bool,
    pub requires_explicit_disclosure: bool,
    pub disclosure_code: Option<&'static str>,
    pub supported_actions: &'static [MarketplaceActionKind],
    pub supported_fields: MarketplaceFieldSupport,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "models orthogonal DNS capability flags across providers"
)]
pub struct DnsProviderCapabilityDescriptor {
    pub platform: &'static str,
    pub supports_zone_provision: bool,
    pub supports_record_import: bool,
    pub supports_verification_txt_write: bool,
    pub supports_dnssec_manage: bool,
    pub authoritative_nameserver_pattern_hint: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RegistrarNameserverMode {
    AutomaticApi,
    OfficialApiAbsent,
    ManualRequired,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrarNameserverCapabilityDescriptor {
    pub platform: &'static str,
    pub mode: RegistrarNameserverMode,
    pub min_nameservers: usize,
    pub max_nameservers: usize,
    pub polling_interval_seconds: u64,
}

#[must_use]
#[expect(
    clippy::too_many_lines,
    reason = "static catalog declaration for all marketplace platforms"
)]
pub fn marketplace_capability_descriptors() -> &'static [MarketplaceCapabilityDescriptor] {
    static DESCRIPTORS: [MarketplaceCapabilityDescriptor; 6] = [
        MarketplaceCapabilityDescriptor {
            platform: "afternic",
            supported_currencies: &["USD"],
            price_granularity: "whole_dollars",
            min_price_cents: 0,
            min_offer_min_cents: Some(2_000),
            max_price_cents: 4_999_999_900,
            max_batch_size: 500,
            supports_decimal_cents: false,
            supports_zero_clearing_price: true,
            supports_immediate_anchor: true,
            requires_ownership_verification: false,
            requires_explicit_disclosure: false,
            disclosure_code: None,
            supported_actions: &[
                MarketplaceActionKind::CreateListing,
                MarketplaceActionKind::RepriceListing,
                MarketplaceActionKind::UpdateTerms,
                MarketplaceActionKind::DelistListing,
                MarketplaceActionKind::ReactivateOwnershipReview,
            ],
            supported_fields: MarketplaceFieldSupport {
                buy_now_price: true,
                min_offer_price: true,
                floor_price: true,
                lease_to_own: true,
                auto_accept: false,
                hide_price: true,
                for_sale_status: false,
                fixed_price: false,
                domain_language: false,
            },
        },
        MarketplaceCapabilityDescriptor {
            platform: "spaceship",
            supported_currencies: &["USD"],
            price_granularity: "cents",
            min_price_cents: 100,
            min_offer_min_cents: None,
            max_price_cents: MAX_SAFE_INTEGER,
            max_batch_size: 500,
            supports_decimal_cents: true,
            supports_zero_clearing_price: false,
            supports_immediate_anchor: true,
            requires_ownership_verification: true,
            requires_explicit_disclosure: false,
            disclosure_code: None,
            supported_actions: &[
                MarketplaceActionKind::CreateListing,
                MarketplaceActionKind::RepriceListing,
                MarketplaceActionKind::DelistListing,
            ],
            supported_fields: MarketplaceFieldSupport {
                buy_now_price: true,
                min_offer_price: false,
                floor_price: false,
                lease_to_own: false,
                auto_accept: false,
                hide_price: false,
                for_sale_status: false,
                fixed_price: false,
                domain_language: false,
            },
        },
        MarketplaceCapabilityDescriptor {
            platform: "atom",
            supported_currencies: &["USD"],
            price_granularity: "whole_dollars",
            min_price_cents: 100,
            min_offer_min_cents: None,
            max_price_cents: 4_999_999_900,
            max_batch_size: 500,
            supports_decimal_cents: false,
            supports_zero_clearing_price: false,
            supports_immediate_anchor: true,
            requires_ownership_verification: false,
            requires_explicit_disclosure: false,
            disclosure_code: None,
            supported_actions: &[
                MarketplaceActionKind::CreateListing,
                MarketplaceActionKind::DelistListing,
            ],
            supported_fields: MarketplaceFieldSupport {
                buy_now_price: true,
                min_offer_price: false,
                floor_price: false,
                lease_to_own: false,
                auto_accept: false,
                hide_price: false,
                for_sale_status: true,
                fixed_price: false,
                domain_language: false,
            },
        },
        MarketplaceCapabilityDescriptor {
            platform: "sedo",
            supported_currencies: &["USD", "EUR", "GBP"],
            price_granularity: "cents",
            min_price_cents: 1,
            min_offer_min_cents: Some(1),
            max_price_cents: MAX_SAFE_INTEGER,
            max_batch_size: 50,
            supports_decimal_cents: true,
            supports_zero_clearing_price: false,
            supports_immediate_anchor: true,
            requires_ownership_verification: false,
            requires_explicit_disclosure: true,
            disclosure_code: Some("sedo_domain_insert"),
            supported_actions: &[
                MarketplaceActionKind::CreateListing,
                MarketplaceActionKind::RepriceListing,
                MarketplaceActionKind::UpdateTerms,
                MarketplaceActionKind::DelistListing,
            ],
            supported_fields: MarketplaceFieldSupport {
                buy_now_price: true,
                min_offer_price: true,
                floor_price: false,
                lease_to_own: false,
                auto_accept: false,
                hide_price: false,
                for_sale_status: true,
                fixed_price: true,
                domain_language: true,
            },
        },
        MarketplaceCapabilityDescriptor {
            platform: "ename",
            supported_currencies: &["CNY"],
            price_granularity: "whole_dollars",
            min_price_cents: 100,
            min_offer_min_cents: None,
            max_price_cents: 4_999_999_900,
            max_batch_size: 500,
            supports_decimal_cents: false,
            supports_zero_clearing_price: false,
            supports_immediate_anchor: true,
            requires_ownership_verification: false,
            requires_explicit_disclosure: false,
            disclosure_code: None,
            supported_actions: &[
                MarketplaceActionKind::RepriceListing,
                MarketplaceActionKind::DelistListing,
            ],
            supported_fields: MarketplaceFieldSupport {
                buy_now_price: true,
                min_offer_price: false,
                floor_price: false,
                lease_to_own: false,
                auto_accept: false,
                hide_price: false,
                for_sale_status: false,
                fixed_price: false,
                domain_language: false,
            },
        },
        MarketplaceCapabilityDescriptor {
            platform: "22cn",
            supported_currencies: &["CNY"],
            price_granularity: "whole_dollars",
            min_price_cents: 100,
            min_offer_min_cents: None,
            max_price_cents: 4_999_999_900,
            max_batch_size: 500,
            supports_decimal_cents: false,
            supports_zero_clearing_price: false,
            supports_immediate_anchor: true,
            requires_ownership_verification: false,
            requires_explicit_disclosure: false,
            disclosure_code: None,
            supported_actions: &[MarketplaceActionKind::RepriceListing],
            supported_fields: MarketplaceFieldSupport {
                buy_now_price: true,
                min_offer_price: false,
                floor_price: false,
                lease_to_own: false,
                auto_accept: false,
                hide_price: false,
                for_sale_status: false,
                fixed_price: false,
                domain_language: false,
            },
        },
    ];
    &DESCRIPTORS
}

#[must_use]
pub(crate) fn marketplace_descriptor_for(
    platform: &str,
) -> Option<&'static MarketplaceCapabilityDescriptor> {
    marketplace_capability_descriptors()
        .iter()
        .find(|entry| entry.platform == platform)
}

#[must_use]
pub fn dns_provider_capability_descriptors() -> &'static [DnsProviderCapabilityDescriptor] {
    static DESCRIPTORS: [DnsProviderCapabilityDescriptor; 8] = [
        DnsProviderCapabilityDescriptor {
            platform: "cloudflare",
            supports_zone_provision: true,
            supports_record_import: true,
            supports_verification_txt_write: true,
            supports_dnssec_manage: true,
            authoritative_nameserver_pattern_hint: "*.ns.cloudflare.com",
        },
        DnsProviderCapabilityDescriptor {
            platform: "porkbun",
            supports_zone_provision: false,
            supports_record_import: false,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.porkbun.com",
        },
        DnsProviderCapabilityDescriptor {
            platform: "godaddy",
            supports_zone_provision: false,
            supports_record_import: false,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.domaincontrol.com",
        },
        DnsProviderCapabilityDescriptor {
            platform: "aliyun",
            supports_zone_provision: true,
            supports_record_import: true,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.hichina.com / *.alidns.com",
        },
        DnsProviderCapabilityDescriptor {
            platform: "spaceship",
            supports_zone_provision: false,
            supports_record_import: false,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.spaceship.net",
        },
        DnsProviderCapabilityDescriptor {
            platform: "namecheap",
            supports_zone_provision: false,
            supports_record_import: false,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.registrar-servers.com",
        },
        DnsProviderCapabilityDescriptor {
            platform: "ename",
            supports_zone_provision: false,
            supports_record_import: false,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.ename.net",
        },
        DnsProviderCapabilityDescriptor {
            platform: "22cn",
            supports_zone_provision: false,
            supports_record_import: false,
            supports_verification_txt_write: true,
            supports_dnssec_manage: false,
            authoritative_nameserver_pattern_hint: "*.22.cn",
        },
    ];
    &DESCRIPTORS
}

#[must_use]
pub(crate) fn dns_descriptor_for(
    platform: &str,
) -> Option<&'static DnsProviderCapabilityDescriptor> {
    dns_provider_capability_descriptors()
        .iter()
        .find(|entry| entry.platform == platform)
}

#[must_use]
pub fn registrar_nameserver_capability_descriptors()
-> &'static [RegistrarNameserverCapabilityDescriptor] {
    static DESCRIPTORS: [RegistrarNameserverCapabilityDescriptor; 8] = [
        RegistrarNameserverCapabilityDescriptor {
            platform: "spaceship",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 13,
            polling_interval_seconds: 65,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "porkbun",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 13,
            polling_interval_seconds: 15,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "godaddy",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 13,
            polling_interval_seconds: 15,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "aliyun",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 13,
            polling_interval_seconds: 15,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "namecheap",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 12,
            polling_interval_seconds: 20,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "ename",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 6,
            polling_interval_seconds: 20,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "22cn",
            mode: RegistrarNameserverMode::AutomaticApi,
            min_nameservers: 2,
            max_nameservers: 6,
            polling_interval_seconds: 20,
        },
        RegistrarNameserverCapabilityDescriptor {
            platform: "cloudflare",
            mode: RegistrarNameserverMode::OfficialApiAbsent,
            min_nameservers: 2,
            max_nameservers: 2,
            polling_interval_seconds: 30,
        },
    ];
    &DESCRIPTORS
}

#[must_use]
pub(crate) fn registrar_ns_descriptor_for(
    platform: &str,
) -> Option<&'static RegistrarNameserverCapabilityDescriptor> {
    registrar_nameserver_capability_descriptors()
        .iter()
        .find(|entry| entry.platform == platform)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SedoListingExtensionTerms {
    pub fixed_price: bool,
    pub domain_language: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AfternicListingExtensionTerms {
    pub hidden: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarketplaceListingExtensionTerms {
    pub sedo: Option<SedoListingExtensionTerms>,
    pub afternic: Option<AfternicListingExtensionTerms>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarketplaceListingTermsSpec {
    pub currency: String,
    pub buy_now_cents: Option<u64>,
    pub floor_price_cents: Option<u64>,
    pub min_offer_cents: Option<u64>,
    pub auto_accept_cents: Option<u64>,
    pub hidden: Option<bool>,
    pub lease_to_own: Option<bool>,
    pub lease_max_months: Option<u8>,
    pub for_sale: Option<bool>,
    pub disclosure_accepted: bool,
    #[serde(default)]
    pub extensions: Option<MarketplaceListingExtensionTerms>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarketplaceTargetSpec {
    pub entity_id: String,
    pub target_platforms: Vec<String>,
    pub terms: MarketplaceListingTermsSpec,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DnsSwitchTargetSpec {
    pub entity_id: String,
    pub target_dns_platform: String,
    #[serde(default)]
    pub target_connection_label: Option<String>,
    pub migrate_observed_records: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "intentKind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WorkflowIntentSpec {
    PublishListings {
        targets: Vec<MarketplaceTargetSpec>,
    },
    RepriceListings {
        targets: Vec<MarketplaceTargetSpec>,
    },
    UpdateListingTerms {
        targets: Vec<MarketplaceTargetSpec>,
    },
    DelistListings {
        targets: Vec<MarketplaceTargetSpec>,
    },
    ReactivateOwnershipReview {
        #[serde(rename = "entityIds")]
        entity_ids: Vec<String>,
        #[serde(rename = "targetPlatforms")]
        target_platforms: Vec<String>,
    },
    SwitchDnsProvider {
        targets: Vec<DnsSwitchTargetSpec>,
    },
}

impl WorkflowIntentSpec {
    #[must_use]
    pub const fn intent_kind_str(&self) -> &'static str {
        match self {
            Self::PublishListings { .. } => "publish_listings",
            Self::RepriceListings { .. } => "reprice_listings",
            Self::UpdateListingTerms { .. } => "update_listing_terms",
            Self::DelistListings { .. } => "delist_listings",
            Self::ReactivateOwnershipReview { .. } => "reactivate_ownership_review",
            Self::SwitchDnsProvider { .. } => "switch_dns_provider",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResolvedPlanStep {
    pub step_id: String,
    pub item_id: String,
    pub attempt_id: String,
    pub depends_on_step_id: Option<String>,
    pub parent_item_id: Option<String>,
    pub parent_terms_digest: Option<String>,
    pub ordinal: usize,
    pub entity_id: String,
    pub connection_id: Option<String>,
    pub credential_generation: Option<u64>,
    pub platform: String,
    pub capability: String,
    pub action_kind: Option<ProviderActionKind>,
    pub step_kind: &'static str,
    pub mode: &'static str,
    pub blocked_reason: Option<String>,
    pub manual_instruction_summary: Option<String>,
    pub target_digest: String,
    pub terms_digest: String,
    pub request_digest_hex: String,
    pub payload: Value,
    pub old_nameservers: Vec<String>,
    pub new_nameservers: Vec<String>,
    pub migrated_record_count: u64,
    pub unmigrated_record_count: u64,
    pub source_observation_missing: bool,
    /// Distinct types behind `unmigrated_record_count`. Shown on the preview only: it is neither
    /// stored nor part of the plan hash.
    pub unmigrated_record_types: Vec<String>,
    pub unmigrated_record_warning: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResolvedWorkflowPlan {
    pub intent_kind: &'static str,
    pub operation_kind: String,
    pub primary_platform: String,
    pub workflow_risk_level: &'static str,
    pub plan_risk_level: &'static str,
    pub title: String,
    pub required_capabilities: Vec<String>,
    pub steps: Vec<ResolvedPlanStep>,
}

#[derive(Clone)]
struct ActiveConnectionInfo {
    connection_id: String,
    platform: String,
    display_label: String,
    granted_capabilities: Vec<String>,
    credential_generation: u64,
}

#[derive(Clone)]
struct BoundZoneInfo {
    connection_id: String,
    platform: String,
    zone_observation_id: Option<String>,
    nameservers: Vec<String>,
}

/// Validates proposed marketplace terms against every selected platform capability descriptor.
///
/// # Errors
///
/// Returns [`BusinessDatabaseError::InvalidInput`] if any descriptor or currency rule is violated.
pub fn validate_marketplace_terms_against_descriptors(
    terms: &MarketplaceListingTermsSpec,
    descriptors: &[&MarketplaceCapabilityDescriptor],
    action_kind: MarketplaceActionKind,
) -> Result<(), BusinessDatabaseError> {
    if descriptors.is_empty()
        || !matches!(terms.currency.as_str(), "USD" | "EUR" | "GBP" | "CNY")
        || terms
            .lease_max_months
            .is_some_and(|m| !(1..=60).contains(&m))
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let nz = |value: Option<u64>| value.filter(|v| *v > 0);
    if let (Some(min_o), Some(fl)) = (nz(terms.min_offer_cents), nz(terms.floor_price_cents))
        && min_o > fl
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    if let (Some(fl), Some(bn)) = (nz(terms.floor_price_cents), nz(terms.buy_now_cents))
        && fl > bn
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    if let (Some(min_o), Some(bn)) = (nz(terms.min_offer_cents), nz(terms.buy_now_cents))
        && min_o > bn
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    if let (Some(aa), Some(bn)) = (nz(terms.auto_accept_cents), nz(terms.buy_now_cents))
        && aa > bn
    {
        return Err(BusinessDatabaseError::InvalidInput);
    }

    let price_fields = [
        ("buyNowCents", terms.buy_now_cents),
        ("floorPriceCents", terms.floor_price_cents),
        ("minOfferCents", terms.min_offer_cents),
        ("autoAcceptCents", terms.auto_accept_cents),
    ];

    for descriptor in descriptors {
        if !descriptor.supported_actions.contains(&action_kind)
            || !descriptor
                .supported_currencies
                .contains(&terms.currency.as_str())
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        if action_kind == MarketplaceActionKind::CreateListing
            && descriptor.requires_explicit_disclosure
            && !terms.disclosure_accepted
        {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        if descriptor.platform == "sedo" && action_kind != MarketplaceActionKind::DelistListing {
            let sedo_ext = terms.extensions.as_ref().and_then(|e| e.sedo.as_ref());
            let for_sale = terms.for_sale.unwrap_or(true);
            let fixed_price = sedo_ext.map_or_else(
                || terms.buy_now_cents.is_some_and(|v| v > 0),
                |s| s.fixed_price,
            );
            if action_kind == MarketplaceActionKind::CreateListing {
                let lang_ok = sedo_ext
                    .and_then(|s| s.domain_language.as_deref())
                    .is_some_and(|lang| {
                        lang.len() == 2 && lang.bytes().all(|b| b.is_ascii_lowercase())
                    });
                if !lang_ok {
                    return Err(BusinessDatabaseError::InvalidInput);
                }
            }
            if !for_sale
                && (fixed_price || terms.buy_now_cents.is_some() || terms.min_offer_cents.is_some())
            {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            if fixed_price && (!for_sale || terms.buy_now_cents.unwrap_or(0) == 0) {
                return Err(BusinessDatabaseError::InvalidInput);
            }
        }
        for (field_name, value) in price_fields {
            let Some(amount) = value else { continue };
            if amount == 0 && !descriptor.supports_zero_clearing_price {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            if !descriptor.supports_decimal_cents && amount % 100 != 0 {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            if matches!(field_name, "buyNowCents" | "floorPriceCents")
                && (amount < descriptor.min_price_cents || amount > descriptor.max_price_cents)
            {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            if field_name == "minOfferCents"
                && (descriptor
                    .min_offer_min_cents
                    .is_some_and(|min| amount < min)
                    || amount > descriptor.max_price_cents)
            {
                return Err(BusinessDatabaseError::InvalidInput);
            }
        }
    }
    Ok(())
}

pub(crate) fn resolve_workflow_plan(
    conn: &Connection,
    workspace_id: &str,
    intent: &WorkflowIntentSpec,
) -> Result<ResolvedWorkflowPlan, BusinessDatabaseError> {
    let connections = load_active_connections(conn, workspace_id)?;
    match intent {
        WorkflowIntentSpec::PublishListings { targets } => resolve_marketplace_intent(
            conn,
            workspace_id,
            &connections,
            "publish_listings",
            MarketplaceActionKind::CreateListing,
            "marketplace_listing_create",
            targets,
        ),
        WorkflowIntentSpec::RepriceListings { targets } => resolve_marketplace_intent(
            conn,
            workspace_id,
            &connections,
            "reprice_listings",
            MarketplaceActionKind::RepriceListing,
            "marketplace_listing_reprice",
            targets,
        ),
        WorkflowIntentSpec::UpdateListingTerms { targets } => resolve_marketplace_intent(
            conn,
            workspace_id,
            &connections,
            "update_listing_terms",
            MarketplaceActionKind::UpdateTerms,
            "marketplace_listing_terms_update",
            targets,
        ),
        WorkflowIntentSpec::DelistListings { targets } => resolve_marketplace_intent(
            conn,
            workspace_id,
            &connections,
            "delist_listings",
            MarketplaceActionKind::DelistListing,
            "marketplace_listing_delist",
            targets,
        ),
        WorkflowIntentSpec::ReactivateOwnershipReview {
            entity_ids,
            target_platforms,
        } => resolve_ownership_review_intent(
            conn,
            workspace_id,
            &connections,
            entity_ids,
            target_platforms,
        ),
        WorkflowIntentSpec::SwitchDnsProvider { targets } => {
            resolve_dns_switch_intent(conn, workspace_id, &connections, targets)
        }
    }
}

fn load_active_connections(
    conn: &Connection,
    workspace_id: &str,
) -> Result<Vec<ActiveConnectionInfo>, BusinessDatabaseError> {
    let mut stmt = conn
        .prepare(
            "SELECT connection_id, provider_kind, display_label,
                    granted_capabilities_json, credential_generation
             FROM local_provider_connections
             WHERE workspace_id = ?1
               AND lifecycle_status = 'active'
               AND credential_use_state = 'active'
               AND validation_status = 'valid'
               AND deleted_at IS NULL
             ORDER BY provider_kind, display_label, connection_id",
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let rows = stmt
        .query_map([workspace_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let mut result = Vec::new();
    for row in rows {
        let (connection_id, platform, display_label, caps_raw, cred_gen) =
            row.map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let granted_capabilities: Vec<String> =
            serde_json::from_str(&caps_raw).map_err(|_| BusinessDatabaseError::StorageRejected)?;
        result.push(ActiveConnectionInfo {
            connection_id,
            platform,
            display_label,
            granted_capabilities,
            credential_generation: u64::try_from(cred_gen)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?,
        });
    }
    Ok(result)
}

fn verify_live_asset(
    conn: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<(), BusinessDatabaseError> {
    validate_domain_asset_id(entity_id).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM domain_assets WHERE workspace_id=?1 AND entity_id=?2 AND deleted_at IS NULL)",
            params![workspace_id, entity_id],
            |r| r.get(0),
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    if !exists {
        return Err(BusinessDatabaseError::AssetNotFound);
    }
    Ok(())
}

fn find_marketplace_connection<'a>(
    conn: &Connection,
    workspace_id: &str,
    connections: &'a [ActiveConnectionInfo],
    entity_id: &str,
    platform: &str,
) -> Result<Option<&'a ActiveConnectionInfo>, BusinessDatabaseError> {
    // Prefer an existing non-detached listing binding's connection when valid; otherwise pick the unique/first active connection with marketplace:write.
    let bound_conn: Option<String> = conn
        .query_row(
            "SELECT connection_id
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND provider_kind = ?3
               AND resource_kind = 'listing' AND validation_status != 'detached'
             ORDER BY binding_generation DESC LIMIT 1",
            params![workspace_id, entity_id, platform],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let needed_cap = format!("{platform}:marketplace:write");
    if let Some(bound_id) = bound_conn
        && let Some(found) = connections.iter().find(|c| {
            c.connection_id == bound_id
                && c.platform == platform
                && c.granted_capabilities.contains(&needed_cap)
        })
    {
        return Ok(Some(found));
    }
    Ok(connections
        .iter()
        .find(|c| c.platform == platform && c.granted_capabilities.contains(&needed_cap)))
}

fn find_bound_zone(
    conn: &Connection,
    workspace_id: &str,
    entity_id: &str,
) -> Result<Option<BoundZoneInfo>, BusinessDatabaseError> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT connection_id, provider_kind
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'zone'
               AND validation_status != 'detached'
             ORDER BY binding_generation DESC LIMIT 1",
            params![workspace_id, entity_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let Some((connection_id, platform)) = row else {
        // Fall back to the latest scanned zone observation when no explicit binding exists yet.
        let scanned: Option<(String, String, String, String)> = conn
                .query_row(
                    "SELECT pz.connection_id, pz.platform, pz.zone_observation_id, pz.authoritative_nameservers_json
                     FROM provider_dns_zones pz
                     JOIN provider_role_scans s
                       ON s.workspace_id = pz.workspace_id AND s.scan_id = pz.scan_id
                     JOIN local_provider_connections c
                       ON c.workspace_id = pz.workspace_id AND c.connection_id = pz.connection_id
                     WHERE pz.workspace_id = ?1 AND pz.entity_id = ?2
                       AND c.lifecycle_status = 'active' AND c.credential_use_state = 'active'
                       AND c.deleted_at IS NULL
                       AND s.scan_status IN ('succeeded', 'partial')
                     ORDER BY pz.observed_at DESC, pz.rowid DESC LIMIT 1",
                    params![workspace_id, entity_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
        if let Some((cid, plat, obs_id, ns_raw)) = scanned {
            let ns: Vec<String> = serde_json::from_str(&ns_raw)
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            return Ok(Some(BoundZoneInfo {
                connection_id: cid,
                platform: plat,
                zone_observation_id: Some(obs_id),
                nameservers: ns,
            }));
        }
        return Ok(None);
    };
    let latest_obs: Option<(String, String)> = conn
        .query_row(
            "SELECT z.zone_observation_id, z.authoritative_nameservers_json
             FROM dns_zone_observations z
             JOIN provider_observation_runs r
               ON r.workspace_id = z.workspace_id AND r.observation_run_id = z.observation_run_id
             WHERE z.workspace_id = ?1 AND z.entity_id = ?2 AND r.connection_id = ?3
               AND r.status IN ('succeeded', 'partial') AND z.observation_availability = 'available'
             ORDER BY z.observed_at DESC, z.rowid DESC LIMIT 1",
            params![workspace_id, entity_id, connection_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let (zone_observation_id, nameservers) = match latest_obs {
        Some((obs_id, ns_raw)) => (
            Some(obs_id),
            serde_json::from_str(&ns_raw).map_err(|_| BusinessDatabaseError::StorageRejected)?,
        ),
        None => (None, Vec::new()),
    };
    Ok(Some(BoundZoneInfo {
        connection_id,
        platform,
        zone_observation_id,
        nameservers,
    }))
}

fn find_registrar_binding(
    conn: &Connection,
    workspace_id: &str,
    entity_id: &str,
    connections: &[ActiveConnectionInfo],
) -> Result<(Option<String>, Option<String>), BusinessDatabaseError> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT connection_id, provider_kind
             FROM domain_asset_provider_bindings
             WHERE workspace_id = ?1 AND entity_id = ?2 AND resource_kind = 'registration'
               AND validation_status NOT IN ('conflicted', 'detached')
             LIMIT 1",
            params![workspace_id, entity_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    match row {
        Some((conn_id, plat)) => {
            let active = connections
                .iter()
                .find(|c| c.connection_id == conn_id && c.platform == plat)
                .map(|c| c.connection_id.clone());
            Ok((Some(plat), active))
        }
        None => Ok((None, None)),
    }
}

fn request_digest_hex(payload: &Value) -> Result<String, BusinessDatabaseError> {
    let encoded = serde_json::to_vec(payload).map_err(|_| BusinessDatabaseError::InvalidInput)?;
    Ok(hex_digest(&Sha256::digest(&encoded)))
}

#[expect(
    clippy::too_many_lines,
    reason = "resolves descriptor validation and dynamic DNS verification DAG per marketplace target"
)]
fn resolve_marketplace_intent(
    conn: &Connection,
    workspace_id: &str,
    connections: &[ActiveConnectionInfo],
    intent_kind: &'static str,
    action_kind: MarketplaceActionKind,
    step_kind: &'static str,
    targets: &[MarketplaceTargetSpec],
) -> Result<ResolvedWorkflowPlan, BusinessDatabaseError> {
    if targets.is_empty() {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let mut platform_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for target in targets {
        if target.target_platforms.is_empty() {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        verify_live_asset(conn, workspace_id, &target.entity_id)?;
        let mut seen_platforms = BTreeSet::new();
        let mut descriptors = Vec::with_capacity(target.target_platforms.len());
        for platform in &target.target_platforms {
            if !seen_platforms.insert(platform.as_str()) {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            let descriptor =
                marketplace_descriptor_for(platform).ok_or(BusinessDatabaseError::InvalidInput)?;
            let count = platform_counts.entry(descriptor.platform).or_insert(0);
            *count += 1;
            if *count > descriptor.max_batch_size {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            descriptors.push(descriptor);
        }
        validate_marketplace_terms_against_descriptors(&target.terms, &descriptors, action_kind)?;
    }

    let mut steps = Vec::new();
    let mut required_caps = BTreeSet::new();
    let mut primary_platform = None;
    let provider_action = action_kind.to_provider_action();

    for target in targets {
        for platform in &target.target_platforms {
            primary_platform.get_or_insert_with(|| platform.clone());
            let descriptor =
                marketplace_descriptor_for(platform).ok_or(BusinessDatabaseError::InvalidInput)?;
            let conn_info = find_marketplace_connection(
                conn,
                workspace_id,
                connections,
                &target.entity_id,
                platform,
            )?;
            let step_id = random_id()?;
            let item_id = random_id()?;
            let attempt_id = random_id()?;
            let write_cap = provider_action.write_capability(platform);
            let target_digest = target_evidence_digest(&target.entity_id, platform, "marketplace")?;
            let terms_val = json!({
                "schemaVersion": 2,
                "actionKind": provider_action.as_str(),
                "platform": platform,
                "terms": target.terms,
            });
            let terms_digest = terms_evidence_digest(&terms_val)?;

            let (mode, action_opt, conn_id_opt, cred_gen_opt, blocked_reason) =
                if let Some(c) = conn_info {
                    required_caps.insert(write_cap.clone());
                    (
                        "automatic",
                        Some(provider_action),
                        Some(c.connection_id.clone()),
                        Some(c.credential_generation),
                        None,
                    )
                } else {
                    (
                        "blocked",
                        None,
                        None,
                        None,
                        Some(format!("missing active connection or {write_cap} scope")),
                    )
                };

            let payload = json!({
                "schemaVersion": 2,
                "entityId": target.entity_id,
                "platform": platform,
                "actionKind": provider_action.as_str(),
                "terms": target.terms,
                "supportsImmediateAnchor": descriptor.supports_immediate_anchor,
            });
            let req_hex = request_digest_hex(&payload)?;

            steps.push(ResolvedPlanStep {
                step_id: step_id.clone(),
                item_id: item_id.clone(),
                attempt_id,
                depends_on_step_id: None,
                parent_item_id: None,
                parent_terms_digest: None,
                ordinal: steps.len(),
                entity_id: target.entity_id.clone(),
                connection_id: conn_id_opt,
                credential_generation: cred_gen_opt,
                platform: platform.clone(),
                capability: write_cap.clone(),
                action_kind: action_opt,
                step_kind,
                mode,
                blocked_reason,
                manual_instruction_summary: None,
                target_digest,
                terms_digest: terms_digest.clone(),
                request_digest_hex: req_hex,
                payload,
                old_nameservers: Vec::new(),
                new_nameservers: Vec::new(),
                migrated_record_count: 0,
                unmigrated_record_count: 0,
                source_observation_missing: false,
                unmigrated_record_types: Vec::new(),
                unmigrated_record_warning: None,
            });

            if action_kind == MarketplaceActionKind::CreateListing
                && descriptor.requires_ownership_verification
                && mode == "automatic"
            {
                append_dynamic_verification_step(
                    conn,
                    workspace_id,
                    connections,
                    &target.entity_id,
                    platform,
                    &step_id,
                    &item_id,
                    &terms_digest,
                    &mut steps,
                    &mut required_caps,
                )?;
            }
        }
    }

    if steps.len() > MAX_PLAN_STEPS {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let risk_level = if intent_kind == "delist_listings" {
        "medium"
    } else {
        "low"
    };
    let primary = primary_platform.ok_or(BusinessDatabaseError::InvalidInput)?;
    Ok(ResolvedWorkflowPlan {
        intent_kind,
        operation_kind: intent_kind.to_owned(),
        primary_platform: primary,
        workflow_risk_level: risk_level,
        plan_risk_level: "standard",
        title: format!("{intent_kind} ({} items)", steps.len()),
        required_capabilities: required_caps.into_iter().collect(),
        steps,
    })
}

#[expect(
    clippy::too_many_arguments,
    clippy::too_many_lines,
    reason = "attaches polymorphic DNS verification TXT child or manual fallback dynamically"
)]
fn append_dynamic_verification_step(
    conn: &Connection,
    workspace_id: &str,
    connections: &[ActiveConnectionInfo],
    entity_id: &str,
    marketplace_platform: &str,
    parent_step_id: &str,
    parent_item_id: &str,
    parent_terms_digest: &str,
    steps: &mut Vec<ResolvedPlanStep>,
    required_caps: &mut BTreeSet<String>,
) -> Result<(), BusinessDatabaseError> {
    let bound_zone = find_bound_zone(conn, workspace_id, entity_id)?;
    let child_step_id = random_id()?;
    let child_item_id = random_id()?;
    let child_attempt_id = random_id()?;

    if let Some(zone) = bound_zone {
        let dns_write_cap = format!("{}:dns:write", zone.platform);
        let descriptor_supports_txt =
            dns_descriptor_for(&zone.platform).is_some_and(|d| d.supports_verification_txt_write);
        let active_dns_conn = connections.iter().find(|c| {
            c.connection_id == zone.connection_id
                && c.platform == zone.platform
                && c.granted_capabilities.contains(&dns_write_cap)
        });
        // Allow polymorphic resolution for any DNS provider whose active connection holds `:dns:write`
        // unless statically known to lack verification TXT write support.
        let can_auto_txt = active_dns_conn.is_some()
            && (descriptor_supports_txt || dns_descriptor_for(&zone.platform).is_none());

        if can_auto_txt && let Some(dns_conn) = active_dns_conn {
            required_caps.insert(dns_write_cap.clone());
            let target_digest = target_evidence_digest(entity_id, &zone.platform, "dns")?;
            // Commit only the pre-approved TXT publication scope (domain, zone, dnsPlatform, parentItemId, recordKind);
            // runtime TXT token from the marketplace challenge binds later via preflightObservationDigest.
            let txt_terms = json!({
                "schemaVersion": 2,
                "domain": entity_id,
                "zone": entity_id,
                "dnsPlatform": zone.platform,
                "parentItemId": parent_item_id,
                "recordKind": "txt",
            });
            let txt_terms_digest = terms_evidence_digest(&txt_terms)?;
            let payload = json!({
                "schemaVersion": 2,
                "entityId": entity_id,
                "marketplacePlatform": marketplace_platform,
                "dnsPlatform": zone.platform,
                "parentItemId": parent_item_id,
                "recordKind": "txt",
            });
            steps.push(ResolvedPlanStep {
                step_id: child_step_id,
                item_id: child_item_id,
                attempt_id: child_attempt_id,
                depends_on_step_id: Some(parent_step_id.to_owned()),
                parent_item_id: Some(parent_item_id.to_owned()),
                parent_terms_digest: Some(parent_terms_digest.to_owned()),
                ordinal: steps.len(),
                entity_id: entity_id.to_owned(),
                connection_id: Some(dns_conn.connection_id.clone()),
                credential_generation: Some(dns_conn.credential_generation),
                platform: zone.platform,
                capability: dns_write_cap,
                action_kind: Some(ProviderActionKind::DnsVerificationTxtPublish),
                step_kind: "dns_verification_txt_publish",
                mode: "automatic",
                blocked_reason: None,
                manual_instruction_summary: None,
                target_digest,
                terms_digest: txt_terms_digest,
                request_digest_hex: request_digest_hex(&payload)?,
                payload,
                old_nameservers: Vec::new(),
                new_nameservers: Vec::new(),
                migrated_record_count: 0,
                unmigrated_record_count: 0,
                source_observation_missing: false,
                unmigrated_record_types: Vec::new(),
                unmigrated_record_warning: None,
            });
            return Ok(());
        }

        let reason = if !descriptor_supports_txt && dns_descriptor_for(&zone.platform).is_some() {
            "dns_provider_txt_write_unsupported"
        } else {
            "missing_dns_write_permission"
        };
        steps.push(build_manual_verification_step(
            child_step_id,
            child_item_id,
            child_attempt_id,
            parent_step_id,
            parent_item_id,
            parent_terms_digest,
            steps.len(),
            entity_id,
            marketplace_platform,
            Some((zone.connection_id, zone.platform)),
            reason,
        )?);
        return Ok(());
    }

    // No bound DNS zone: create an immediate manual fallback scoped under marketplace platform.
    steps.push(build_manual_verification_step(
        child_step_id,
        child_item_id,
        child_attempt_id,
        parent_step_id,
        parent_item_id,
        parent_terms_digest,
        steps.len(),
        entity_id,
        marketplace_platform,
        None,
        "external_dns_no_binding",
    )?);
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "constructs manual verification fallback step carrying full DAG and domain metadata"
)]
fn build_manual_verification_step(
    step_id: String,
    item_id: String,
    attempt_id: String,
    parent_step_id: &str,
    parent_item_id: &str,
    parent_terms_digest: &str,
    ordinal: usize,
    entity_id: &str,
    marketplace_platform: &str,
    bound_dns: Option<(String, String)>,
    reason: &str,
) -> Result<ResolvedPlanStep, BusinessDatabaseError> {
    let payload = if let Some((_, ref dns_platform)) = bound_dns {
        json!({
            "schemaVersion": 2,
            "entityId": entity_id,
            "marketplacePlatform": marketplace_platform,
            "dnsPlatform": dns_platform,
            "recordKind": "txt",
            "reason": reason,
        })
    } else {
        json!({
            "schemaVersion": 2,
            "entityId": entity_id,
            "marketplacePlatform": marketplace_platform,
            "recordKind": "txt",
            "reason": reason,
        })
    };
    let terms_digest = terms_evidence_digest(&payload)?;
    let (connection_id, platform, capability, summary, target_role) = if let Some((cid, dns_plat)) =
        bound_dns
    {
        let cap = format!("{dns_plat}:dns:observe");
        let msg = format!(
            "Publish the ownership verification TXT record for {entity_id} on {dns_plat}, then recheck."
        );
        (Some(cid), dns_plat, cap, msg, "dns")
    } else {
        (
            None,
            marketplace_platform.to_owned(),
            format!("{marketplace_platform}:marketplace:observe"),
            format!(
                "No managed DNS zone is bound for {entity_id}; publish the {marketplace_platform} verification TXT record at your external DNS host, then recheck."
            ),
            "marketplace",
        )
    };
    Ok(ResolvedPlanStep {
        step_id,
        item_id,
        attempt_id,
        depends_on_step_id: Some(parent_step_id.to_owned()),
        parent_item_id: Some(parent_item_id.to_owned()),
        parent_terms_digest: Some(parent_terms_digest.to_owned()),
        ordinal,
        entity_id: entity_id.to_owned(),
        connection_id,
        credential_generation: None,
        platform: platform.clone(),
        capability,
        action_kind: None,
        step_kind: "manual_task",
        mode: "manual_fallback",
        blocked_reason: Some(reason.to_owned()),
        manual_instruction_summary: Some(summary),
        target_digest: target_evidence_digest(entity_id, &platform, target_role)?,
        terms_digest,
        request_digest_hex: request_digest_hex(&payload)?,
        payload,
        old_nameservers: Vec::new(),
        new_nameservers: Vec::new(),
        migrated_record_count: 0,
        unmigrated_record_count: 0,
        source_observation_missing: false,
        unmigrated_record_types: Vec::new(),
        unmigrated_record_warning: None,
    })
}

fn resolve_ownership_review_intent(
    conn: &Connection,
    workspace_id: &str,
    connections: &[ActiveConnectionInfo],
    entity_ids: &[String],
    target_platforms: &[String],
) -> Result<ResolvedWorkflowPlan, BusinessDatabaseError> {
    if entity_ids.is_empty() || target_platforms.is_empty() {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let mut steps = Vec::new();
    let mut required_caps = BTreeSet::new();
    let mut primary = None;
    for entity_id in entity_ids {
        verify_live_asset(conn, workspace_id, entity_id)?;
        for platform in target_platforms {
            let desc =
                marketplace_descriptor_for(platform).ok_or(BusinessDatabaseError::InvalidInput)?;
            if !desc
                .supported_actions
                .contains(&MarketplaceActionKind::ReactivateOwnershipReview)
            {
                return Err(BusinessDatabaseError::InvalidInput);
            }
            primary.get_or_insert_with(|| platform.clone());
            let action = ProviderActionKind::ReactivateOwnershipReview;
            let cap = action.write_capability(platform);
            let conn_info =
                find_marketplace_connection(conn, workspace_id, connections, entity_id, platform)?;
            let payload = json!({
                "schemaVersion": 2,
                "entityId": entity_id,
                "platform": platform,
                "actionKind": action.as_str(),
            });
            let (mode, action_opt, conn_id_opt, cred_gen_opt, blocked) = if let Some(c) = conn_info
            {
                required_caps.insert(cap.clone());
                (
                    "automatic",
                    Some(action),
                    Some(c.connection_id.clone()),
                    Some(c.credential_generation),
                    None,
                )
            } else {
                ("blocked", None, None, None, Some(format!("missing {cap}")))
            };
            steps.push(ResolvedPlanStep {
                step_id: random_id()?,
                item_id: random_id()?,
                attempt_id: random_id()?,
                depends_on_step_id: None,
                parent_item_id: None,
                parent_terms_digest: None,
                ordinal: steps.len(),
                entity_id: entity_id.clone(),
                connection_id: conn_id_opt,
                credential_generation: cred_gen_opt,
                platform: platform.clone(),
                capability: cap,
                action_kind: action_opt,
                step_kind: "marketplace_ownership_review_reactivate",
                mode,
                blocked_reason: blocked,
                manual_instruction_summary: None,
                target_digest: target_evidence_digest(entity_id, platform, "marketplace")?,
                terms_digest: terms_evidence_digest(&payload)?,
                request_digest_hex: request_digest_hex(&payload)?,
                payload,
                old_nameservers: Vec::new(),
                new_nameservers: Vec::new(),
                migrated_record_count: 0,
                unmigrated_record_count: 0,
                source_observation_missing: false,
                unmigrated_record_types: Vec::new(),
                unmigrated_record_warning: None,
            });
        }
    }
    Ok(ResolvedWorkflowPlan {
        intent_kind: "reactivate_ownership_review",
        operation_kind: "reactivate_ownership_review".to_owned(),
        primary_platform: primary.ok_or(BusinessDatabaseError::InvalidInput)?,
        workflow_risk_level: "low",
        plan_risk_level: "standard",
        title: format!("reactivate_ownership_review ({} items)", steps.len()),
        required_capabilities: required_caps.into_iter().collect(),
        steps,
    })
}

#[derive(Clone)]
struct SourceRecordMigrationPlan {
    migratable_records: Vec<Value>,
    unmigrated_record_count: u64,
    source_observation_missing: bool,
    unmigrated_record_types: Vec<String>,
    warning: Option<String>,
}

/// Names an ownership TXT record among the skipped types. It is never imported, so it is told apart
/// from an ordinary `TXT` record, which is.
const VERIFICATION_TXT_TYPE: &str = "TXT_VERIFICATION";

fn skipped_records_warning(count: u64, record_types: &[String]) -> Option<String> {
    if count == 0 {
        return None;
    }
    let names: Vec<&str> = record_types
        .iter()
        .map(|kind| match kind.as_str() {
            VERIFICATION_TXT_TYPE => "TXT (verification)",
            other => other,
        })
        .collect();
    Some(format!(
        "{count} source record(s) ({}) will not be migrated automatically and must be reconfigured after NS cutover.",
        names.join(", ")
    ))
}

fn inspect_source_records_for_migration(
    conn: &Connection,
    workspace_id: &str,
    entity_id: &str,
    source_zone: Option<&BoundZoneInfo>,
    migrate_observed_records: bool,
) -> Result<SourceRecordMigrationPlan, BusinessDatabaseError> {
    let Some(obs_id) = source_zone.and_then(|z| z.zone_observation_id.as_deref()) else {
        let warning = if migrate_observed_records {
            Some(format!(
                "No observed source DNS records found for {entity_id}; switching DNS may interrupt existing mail or site records."
            ))
        } else {
            Some(format!(
                "Source DNS zone for {entity_id} has no local record observation snapshot."
            ))
        };
        return Ok(SourceRecordMigrationPlan {
            migratable_records: Vec::new(),
            unmigrated_record_count: 0,
            source_observation_missing: true,
            unmigrated_record_types: Vec::new(),
            warning,
        });
    };

    let mut digest_stmt = conn
        .prepare(
            "SELECT value_sha256 FROM dns_verification_txt_digests
             WHERE workspace_id = ?1 AND entity_id = ?2",
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let verification_hashes: BTreeSet<String> = digest_stmt
        .query_map(params![workspace_id, entity_id], |r| r.get::<_, String>(0))
        .map_err(|_| BusinessDatabaseError::StorageRejected)?
        .collect::<Result<BTreeSet<_>, _>>()
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

    let mut rec_stmt = conn
        .prepare(
            "SELECT record_type, owner_name_ascii, ttl_seconds, priority, canonical_value, proxied
             FROM dns_record_observations
             WHERE workspace_id = ?1 AND zone_observation_id = ?2
             ORDER BY record_type, owner_name_ascii, record_key",
        )
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;
    let rows = rec_stmt
        .query_map(params![workspace_id, obs_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<i64>>(5)?,
            ))
        })
        .map_err(|_| BusinessDatabaseError::StorageRejected)?;

    let mut migratable = Vec::new();
    let mut unmigrated_types = BTreeSet::new();
    let mut unmigrated_count: u64 = 0;

    for row in rows {
        let (rtype, owner, ttl, priority, value, proxied) =
            row.map_err(|_| BusinessDatabaseError::StorageRejected)?;
        let upper = rtype.to_ascii_uppercase();
        if upper == "TXT" {
            let val_hash = hex_digest(&Sha256::digest(value.as_bytes()));
            if verification_hashes.contains(&val_hash) {
                unmigrated_count += 1;
                unmigrated_types.insert(VERIFICATION_TXT_TYPE.to_owned());
                continue;
            }
        }
        if matches!(upper.as_str(), "A" | "AAAA" | "CNAME" | "TXT") {
            if migrate_observed_records {
                migratable.push(json!({
                    "recordType": upper,
                    "ownerNameAscii": owner,
                    "ttlSeconds": ttl,
                    "priority": priority,
                    "canonicalValue": value,
                    "proxied": proxied.map(|p| p != 0),
                }));
            } else {
                unmigrated_count += 1;
                unmigrated_types.insert(upper);
            }
        } else if !matches!(upper.as_str(), "SOA" | "NS") {
            unmigrated_count += 1;
            unmigrated_types.insert(upper);
        }
    }

    let unmigrated_types: Vec<String> = unmigrated_types.into_iter().collect();
    let warning = skipped_records_warning(unmigrated_count, &unmigrated_types);
    Ok(SourceRecordMigrationPlan {
        migratable_records: migratable,
        unmigrated_record_count: unmigrated_count,
        source_observation_missing: false,
        unmigrated_record_types: unmigrated_types,
        warning,
    })
}

#[expect(
    clippy::too_many_lines,
    reason = "builds the complete high-risk 3-stage DNS switch DAG with safety warnings and fallback steps"
)]
fn resolve_dns_switch_intent(
    conn: &Connection,
    workspace_id: &str,
    connections: &[ActiveConnectionInfo],
    targets: &[DnsSwitchTargetSpec],
) -> Result<ResolvedWorkflowPlan, BusinessDatabaseError> {
    if targets.is_empty() {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let mut seen_domains = BTreeSet::new();
    let mut steps = Vec::new();
    let mut required_caps = BTreeSet::new();
    let mut primary_platform = None;

    for target in targets {
        if !seen_domains.insert(target.entity_id.as_str()) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        verify_live_asset(conn, workspace_id, &target.entity_id)?;
        if !LAUNCH_PLATFORMS.contains(&target.target_dns_platform.as_str()) {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let dns_desc = dns_descriptor_for(&target.target_dns_platform)
            .ok_or(BusinessDatabaseError::InvalidInput)?;
        if !dns_desc.supports_zone_provision {
            return Err(BusinessDatabaseError::InvalidInput);
        }
        let dns_write_cap = format!("{}:dns:write", target.target_dns_platform);
        let dns_observe_cap = format!("{}:dns:observe", target.target_dns_platform);
        let target_dns_conn = connections
            .iter()
            .find(|c| {
                c.platform == target.target_dns_platform
                    && c.granted_capabilities.contains(&dns_write_cap)
                    && target
                        .target_connection_label
                        .as_deref()
                        .is_none_or(|lbl| lbl == c.display_label)
            })
            .ok_or(BusinessDatabaseError::ProviderBindingUnavailable)?;

        primary_platform.get_or_insert_with(|| target.target_dns_platform.clone());
        required_caps.insert(dns_write_cap.clone());

        let source_zone = find_bound_zone(conn, workspace_id, &target.entity_id)?;
        let old_ns: Vec<String> = if let Some(ref sz) = source_zone
            && !sz.nameservers.is_empty()
        {
            sz.nameservers.clone()
        } else {
            let del_raw: Option<String> = conn
                .query_row(
                    "SELECT nameservers_json FROM registrar_delegation_observations
                     WHERE workspace_id = ?1 AND entity_id = ?2
                     ORDER BY observed_at DESC, rowid DESC LIMIT 1",
                    params![workspace_id, target.entity_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| BusinessDatabaseError::StorageRejected)?;
            match del_raw {
                Some(raw) => serde_json::from_str(&raw)
                    .map_err(|_| BusinessDatabaseError::StorageRejected)?,
                None => Vec::new(),
            }
        };

        let existing_target_ns: Vec<String> = conn
            .query_row(
                "SELECT pz.authoritative_nameservers_json
                 FROM provider_dns_zones pz
                 WHERE pz.workspace_id = ?1 AND pz.connection_id = ?2 AND pz.entity_id = ?3
                 ORDER BY pz.observed_at DESC, pz.rowid DESC LIMIT 1",
                params![
                    workspace_id,
                    target_dns_conn.connection_id,
                    target.entity_id
                ],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .map(|raw| serde_json::from_str(&raw))
            .transpose()
            .map_err(|_| BusinessDatabaseError::StorageRejected)?
            .unwrap_or_default();

        let migration = inspect_source_records_for_migration(
            conn,
            workspace_id,
            &target.entity_id,
            source_zone.as_ref(),
            target.migrate_observed_records,
        )?;
        let migrated_count = u64::try_from(migration.migratable_records.len())
            .map_err(|_| BusinessDatabaseError::InvalidInput)?;

        // Step 1: Provision target DNS zone
        let s1_step_id = random_id()?;
        let s1_item_id = random_id()?;
        let s1_payload = json!({
            "schemaVersion": 2,
            "entityId": target.entity_id,
            "targetDnsPlatform": target.target_dns_platform,
            "oldNameservers": old_ns,
        });
        let s1_terms_digest = terms_evidence_digest(&s1_payload)?;
        steps.push(ResolvedPlanStep {
            step_id: s1_step_id.clone(),
            item_id: s1_item_id.clone(),
            attempt_id: random_id()?,
            depends_on_step_id: None,
            parent_item_id: None,
            parent_terms_digest: None,
            ordinal: steps.len(),
            entity_id: target.entity_id.clone(),
            connection_id: Some(target_dns_conn.connection_id.clone()),
            credential_generation: Some(target_dns_conn.credential_generation),
            platform: target.target_dns_platform.clone(),
            capability: dns_write_cap.clone(),
            action_kind: Some(ProviderActionKind::DnsZoneProvision),
            step_kind: "dns_zone_provision",
            mode: "automatic",
            blocked_reason: None,
            manual_instruction_summary: None,
            target_digest: target_evidence_digest(
                &target.entity_id,
                &target.target_dns_platform,
                "dns",
            )?,
            terms_digest: s1_terms_digest.clone(),
            request_digest_hex: request_digest_hex(&s1_payload)?,
            payload: s1_payload,
            old_nameservers: old_ns.clone(),
            new_nameservers: existing_target_ns.clone(),
            migrated_record_count: migrated_count,
            unmigrated_record_count: migration.unmigrated_record_count,
            source_observation_missing: migration.source_observation_missing,
            unmigrated_record_types: migration.unmigrated_record_types.clone(),
            unmigrated_record_warning: migration.warning.clone(),
        });

        let mut last_auto_step_id = s1_step_id.clone();
        let mut last_auto_item_id = s1_item_id.clone();
        let mut last_auto_terms_digest = s1_terms_digest.clone();
        let mut prev_step_id = s1_step_id;
        let mut prev_terms_digest = s1_terms_digest;

        // Optional Step 1b: Import observed safe records (excluding verification TXTs)
        if !migration.migratable_records.is_empty() && dns_desc.supports_record_import {
            let import_step_id = random_id()?;
            let import_item_id = random_id()?;
            let import_payload = json!({
                "schemaVersion": 2,
                "entityId": target.entity_id,
                "targetDnsPlatform": target.target_dns_platform,
                "records": migration.migratable_records,
            });
            let import_terms_digest = terms_evidence_digest(&import_payload)?;
            steps.push(ResolvedPlanStep {
                step_id: import_step_id.clone(),
                item_id: import_item_id.clone(),
                attempt_id: random_id()?,
                depends_on_step_id: Some(last_auto_step_id.clone()),
                parent_item_id: Some(last_auto_item_id.clone()),
                parent_terms_digest: Some(last_auto_terms_digest.clone()),
                ordinal: steps.len(),
                entity_id: target.entity_id.clone(),
                connection_id: Some(target_dns_conn.connection_id.clone()),
                credential_generation: Some(target_dns_conn.credential_generation),
                platform: target.target_dns_platform.clone(),
                capability: dns_write_cap.clone(),
                action_kind: Some(ProviderActionKind::DnsRecordImport),
                step_kind: "dns_record_import",
                mode: "automatic",
                blocked_reason: None,
                manual_instruction_summary: None,
                target_digest: target_evidence_digest(
                    &target.entity_id,
                    &target.target_dns_platform,
                    "dns",
                )?,
                terms_digest: import_terms_digest.clone(),
                request_digest_hex: request_digest_hex(&import_payload)?,
                payload: import_payload,
                old_nameservers: Vec::new(),
                new_nameservers: Vec::new(),
                migrated_record_count: migrated_count,
                unmigrated_record_count: migration.unmigrated_record_count,
                source_observation_missing: migration.source_observation_missing,
                unmigrated_record_types: migration.unmigrated_record_types.clone(),
                unmigrated_record_warning: migration.warning.clone(),
            });
            last_auto_step_id.clone_from(&import_step_id);
            last_auto_item_id.clone_from(&import_item_id);
            last_auto_terms_digest.clone_from(&import_terms_digest);
            prev_step_id = import_step_id;
            prev_terms_digest = import_terms_digest;
        }

        // Step 2: Source Registrar nameserver switch (automatic vs official_api_absent vs ManualTask)
        let (reg_platform_opt, reg_conn_id_opt) =
            find_registrar_binding(conn, workspace_id, &target.entity_id, connections)?;
        let reg_conn = reg_conn_id_opt
            .as_deref()
            .and_then(|id| connections.iter().find(|c| c.connection_id == id));

        let s2_step_id = random_id()?;
        let s2_item_id = random_id()?;
        if let (Some(reg_plat), Some(rc)) = (reg_platform_opt.as_deref(), reg_conn) {
            let reg_desc = registrar_ns_descriptor_for(reg_plat);
            let reg_write_cap = format!("{reg_plat}:registrar:write");
            let reg_observe_cap = format!("{reg_plat}:registrar:observe");
            let has_write_cap = rc.granted_capabilities.contains(&reg_write_cap);

            if reg_desc.is_some_and(|d| d.mode == RegistrarNameserverMode::AutomaticApi)
                && has_write_cap
            {
                required_caps.insert(reg_write_cap.clone());
                let s2_payload = json!({
                    "schemaVersion": 2,
                    "entityId": target.entity_id,
                    "registrarPlatform": reg_plat,
                    "targetDnsPlatform": target.target_dns_platform,
                    "oldNameservers": old_ns,
                });
                let s2_terms_digest = terms_evidence_digest(&s2_payload)?;
                steps.push(ResolvedPlanStep {
                    step_id: s2_step_id.clone(),
                    item_id: s2_item_id,
                    attempt_id: random_id()?,
                    depends_on_step_id: Some(last_auto_step_id),
                    parent_item_id: Some(last_auto_item_id),
                    parent_terms_digest: Some(last_auto_terms_digest),
                    ordinal: steps.len(),
                    entity_id: target.entity_id.clone(),
                    connection_id: Some(rc.connection_id.clone()),
                    credential_generation: Some(rc.credential_generation),
                    platform: reg_plat.to_owned(),
                    capability: reg_write_cap,
                    action_kind: Some(ProviderActionKind::RegistrarNameserverUpdate),
                    step_kind: "registrar_nameserver_update",
                    mode: "automatic",
                    blocked_reason: None,
                    manual_instruction_summary: None,
                    target_digest: target_evidence_digest(
                        &target.entity_id,
                        reg_plat,
                        "registrar",
                    )?,
                    terms_digest: s2_terms_digest.clone(),
                    request_digest_hex: request_digest_hex(&s2_payload)?,
                    payload: s2_payload,
                    old_nameservers: old_ns.clone(),
                    new_nameservers: existing_target_ns.clone(),
                    migrated_record_count: 0,
                    unmigrated_record_count: 0,
                    source_observation_missing: false,
                    unmigrated_record_types: Vec::new(),
                    unmigrated_record_warning: None,
                });
                prev_step_id = s2_step_id;
                prev_terms_digest = s2_terms_digest;
            } else {
                let (reason, summary) = if reg_desc
                    .is_some_and(|d| d.mode == RegistrarNameserverMode::OfficialApiAbsent)
                {
                    (
                        "official_api_absent".to_owned(),
                        format!(
                            "{reg_plat} Registrar does not expose an official API for changing authoritative nameservers; update NS in the {reg_plat} portal or support channel for {} and recheck.",
                            target.target_dns_platform
                        ),
                    )
                } else {
                    (
                        "missing_registrar_write_scope".to_owned(),
                        format!(
                            "Registrar connection for {reg_plat} lacks {reg_write_cap}; update nameservers to {} manually and recheck.",
                            target.target_dns_platform
                        ),
                    )
                };
                let s2_payload = json!({
                    "schemaVersion": 2,
                    "entityId": target.entity_id,
                    "registrarPlatform": reg_plat,
                    "targetDnsPlatform": target.target_dns_platform,
                    "reason": reason,
                });
                let s2_terms_digest = terms_evidence_digest(&s2_payload)?;
                steps.push(ResolvedPlanStep {
                    step_id: s2_step_id.clone(),
                    item_id: s2_item_id,
                    attempt_id: random_id()?,
                    depends_on_step_id: Some(prev_step_id),
                    parent_item_id: Some(last_auto_item_id),
                    parent_terms_digest: Some(prev_terms_digest),
                    ordinal: steps.len(),
                    entity_id: target.entity_id.clone(),
                    connection_id: Some(rc.connection_id.clone()),
                    credential_generation: None,
                    platform: reg_plat.to_owned(),
                    capability: reg_observe_cap,
                    action_kind: None,
                    step_kind: "manual_task",
                    mode: "manual_fallback",
                    blocked_reason: Some(reason),
                    manual_instruction_summary: Some(summary),
                    target_digest: target_evidence_digest(
                        &target.entity_id,
                        reg_plat,
                        "registrar",
                    )?,
                    terms_digest: s2_terms_digest.clone(),
                    request_digest_hex: request_digest_hex(&s2_payload)?,
                    payload: s2_payload,
                    old_nameservers: old_ns.clone(),
                    new_nameservers: existing_target_ns.clone(),
                    migrated_record_count: 0,
                    unmigrated_record_count: 0,
                    source_observation_missing: false,
                    unmigrated_record_types: Vec::new(),
                    unmigrated_record_warning: None,
                });
                prev_step_id = s2_step_id;
                prev_terms_digest = s2_terms_digest;
            }
        } else {
            let platform_for_schema = reg_platform_opt
                .as_deref()
                .filter(|p| LAUNCH_PLATFORMS.contains(p))
                .unwrap_or(&target.target_dns_platform)
                .to_owned();
            let cap_for_schema = if reg_platform_opt.is_some() {
                format!("{platform_for_schema}:registrar:observe")
            } else {
                dns_observe_cap.clone()
            };
            let s2_payload = json!({
                "schemaVersion": 2,
                "entityId": target.entity_id,
                "targetDnsPlatform": target.target_dns_platform,
                "reason": "external_registrar",
            });
            let s2_terms_digest = terms_evidence_digest(&s2_payload)?;
            steps.push(ResolvedPlanStep {
                step_id: s2_step_id.clone(),
                item_id: s2_item_id,
                attempt_id: random_id()?,
                depends_on_step_id: Some(prev_step_id),
                parent_item_id: Some(last_auto_item_id),
                parent_terms_digest: Some(prev_terms_digest),
                ordinal: steps.len(),
                entity_id: target.entity_id.clone(),
                connection_id: None,
                credential_generation: None,
                platform: platform_for_schema.clone(),
                capability: cap_for_schema,
                action_kind: None,
                step_kind: "manual_task",
                mode: "manual_fallback",
                blocked_reason: Some("external_registrar".to_owned()),
                manual_instruction_summary: Some(format!(
                    "Domain {} uses an external registrar; point its nameservers to the {} nameservers provisioned in Step 1, then recheck.",
                    target.entity_id, target.target_dns_platform
                )),
                target_digest: target_evidence_digest(
                    &target.entity_id,
                    &platform_for_schema,
                    "registrar",
                )?,
                terms_digest: s2_terms_digest.clone(),
                request_digest_hex: request_digest_hex(&s2_payload)?,
                payload: s2_payload,
                old_nameservers: old_ns.clone(),
                new_nameservers: existing_target_ns.clone(),
                migrated_record_count: 0,
                unmigrated_record_count: 0,
                source_observation_missing: false,
                unmigrated_record_types: Vec::new(),
                unmigrated_record_warning: None,
            });
            prev_step_id = s2_step_id;
            prev_terms_digest = s2_terms_digest;
        }

        // Step 3: Read-only delegation reconciliation + ADR-0033 atomic Zone succession
        let s3_payload = json!({
            "schemaVersion": 2,
            "entityId": target.entity_id,
            "targetDnsPlatform": target.target_dns_platform,
            "step": "dns_zone_reconcile_and_succeed",
        });
        let s3_terms_digest = terms_evidence_digest(&s3_payload)?;
        steps.push(ResolvedPlanStep {
            step_id: random_id()?,
            item_id: random_id()?,
            attempt_id: random_id()?,
            depends_on_step_id: Some(prev_step_id),
            parent_item_id: None,
            parent_terms_digest: Some(prev_terms_digest),
            ordinal: steps.len(),
            entity_id: target.entity_id.clone(),
            connection_id: Some(target_dns_conn.connection_id.clone()),
            credential_generation: Some(target_dns_conn.credential_generation),
            platform: target.target_dns_platform.clone(),
            capability: dns_observe_cap,
            action_kind: None,
            step_kind: "dns_zone_reconcile_and_succeed",
            mode: "automatic",
            blocked_reason: None,
            manual_instruction_summary: None,
            target_digest: target_evidence_digest(
                &target.entity_id,
                &target.target_dns_platform,
                "dns",
            )?,
            terms_digest: s3_terms_digest,
            request_digest_hex: request_digest_hex(&s3_payload)?,
            payload: s3_payload,
            old_nameservers: old_ns,
            new_nameservers: existing_target_ns,
            migrated_record_count: migrated_count,
            unmigrated_record_count: migration.unmigrated_record_count,
            source_observation_missing: migration.source_observation_missing,
            unmigrated_record_types: migration.unmigrated_record_types,
            unmigrated_record_warning: migration.warning,
        });
    }

    if steps.len() > MAX_PLAN_STEPS {
        return Err(BusinessDatabaseError::InvalidInput);
    }
    let primary = primary_platform.ok_or(BusinessDatabaseError::InvalidInput)?;
    Ok(ResolvedWorkflowPlan {
        intent_kind: "switch_dns_provider",
        operation_kind: "switch_dns_provider".to_owned(),
        primary_platform: primary,
        workflow_risk_level: "high",
        plan_risk_level: "high",
        title: format!("switch_dns_provider ({} domains)", targets.len()),
        required_capabilities: required_caps.into_iter().collect(),
        steps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::active_workspace::business::provider_connections::{
        ConnectProviderInput, DnsRecordScanItem, DnsZoneScanItem, RegistrarScanItem,
        RoleScanCommitInput, RoleScanPayload,
    };
    use crate::active_workspace::business::{BusinessDatabase, LocalDatabaseKey};

    #[test]
    fn validates_marketplace_descriptors_without_silent_cent_rounding() {
        let afternic = marketplace_descriptor_for("afternic").unwrap();
        let spaceship = marketplace_descriptor_for("spaceship").unwrap();
        let sedo = marketplace_descriptor_for("sedo").unwrap();
        let atom = marketplace_descriptor_for("atom").unwrap();

        let fractional = MarketplaceListingTermsSpec {
            currency: "USD".to_owned(),
            buy_now_cents: Some(10_550),
            floor_price_cents: None,
            min_offer_cents: None,
            auto_accept_cents: None,
            hidden: None,
            lease_to_own: None,
            lease_max_months: None,
            for_sale: Some(true),
            disclosure_accepted: true,
            extensions: None,
        };
        assert!(
            validate_marketplace_terms_against_descriptors(
                &fractional,
                &[spaceship],
                MarketplaceActionKind::RepriceListing
            )
            .is_ok()
        );
        // Combined target including Afternic must reject fractional cents without rounding.
        assert_eq!(
            validate_marketplace_terms_against_descriptors(
                &fractional,
                &[spaceship, afternic],
                MarketplaceActionKind::RepriceListing
            ),
            Err(BusinessDatabaseError::InvalidInput)
        );

        // Afternic minOffer floor $20 & clearing 0 allowed; Sedo disclosure & domainLanguage enforced.
        let afternic_bad_min = MarketplaceListingTermsSpec {
            min_offer_cents: Some(1_500),
            buy_now_cents: Some(0),
            ..fractional.clone()
        };
        assert_eq!(
            validate_marketplace_terms_against_descriptors(
                &afternic_bad_min,
                &[afternic],
                MarketplaceActionKind::UpdateTerms
            ),
            Err(BusinessDatabaseError::InvalidInput)
        );

        let sedo_no_disclosure = MarketplaceListingTermsSpec {
            currency: "EUR".to_owned(),
            buy_now_cents: Some(25_000),
            disclosure_accepted: false,
            extensions: Some(MarketplaceListingExtensionTerms {
                sedo: Some(SedoListingExtensionTerms {
                    fixed_price: true,
                    domain_language: Some("en".to_owned()),
                }),
                afternic: None,
            }),
            ..fractional.clone()
        };
        assert_eq!(
            validate_marketplace_terms_against_descriptors(
                &sedo_no_disclosure,
                &[sedo],
                MarketplaceActionKind::CreateListing
            ),
            Err(BusinessDatabaseError::InvalidInput)
        );
        let sedo_ok = MarketplaceListingTermsSpec {
            disclosure_accepted: true,
            ..sedo_no_disclosure
        };
        assert!(
            validate_marketplace_terms_against_descriptors(
                &sedo_ok,
                &[sedo],
                MarketplaceActionKind::CreateListing
            )
            .is_ok()
        );

        let atom_too_high = MarketplaceListingTermsSpec {
            buy_now_cents: Some(5_000_000_000),
            ..fractional
        };
        assert_eq!(
            validate_marketplace_terms_against_descriptors(
                &atom_too_high,
                &[atom],
                MarketplaceActionKind::CreateListing
            ),
            Err(BusinessDatabaseError::InvalidInput)
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "end-to-end dynamic TXT verification routing integration scenario"
    )]
    fn publish_listings_dynamically_routes_dns_verification_txt_to_bound_non_cloudflare_provider() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x53; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let market_conn = "11111111-1111-4111-8111-111111111111";
        let dns_conn = "22222222-2222-4222-8222-222222222222";

        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: market_conn,
                connection_incarnation_id: None,
                platform: "spaceship",
                display_label: "Spaceship Market",
                roles: &["marketplace".to_owned()],
                granted_capabilities: &[
                    "spaceship:marketplace:observe".to_owned(),
                    "spaceship:marketplace:write".to_owned(),
                ],
                account_fingerprint: &"1".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: dns_conn,
                connection_incarnation_id: None,
                platform: "porkbun",
                display_label: "Porkbun DNS",
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "porkbun:dns:observe".to_owned(),
                    "porkbun:dns:write".to_owned(),
                ],
                account_fingerprint: &"2".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: dns_conn,
                device_id: "dev-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "biteyou.com".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "curitiba.ns.porkbun.com".to_owned(),
                        "fortaleza.ns.porkbun.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![],
                    provider_version_token: "v1".to_owned(),
                    external_zone_id: None,
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let plan = resolve_workflow_plan(
            db.store.raw_connection(),
            "workspace-local",
            &WorkflowIntentSpec::PublishListings {
                targets: vec![MarketplaceTargetSpec {
                    entity_id: "biteyou.com".to_owned(),
                    target_platforms: vec!["spaceship".to_owned()],
                    terms: MarketplaceListingTermsSpec {
                        currency: "USD".to_owned(),
                        buy_now_cents: Some(125_000),
                        floor_price_cents: None,
                        min_offer_cents: None,
                        auto_accept_cents: None,
                        hidden: None,
                        lease_to_own: None,
                        lease_max_months: None,
                        for_sale: Some(true),
                        disclosure_accepted: true,
                        extensions: None,
                    },
                }],
            },
        )
        .unwrap();

        assert_eq!(plan.steps.len(), 2);
        assert_eq!(plan.steps[0].platform, "spaceship");
        assert_eq!(plan.steps[0].step_kind, "marketplace_listing_create");
        assert_eq!(plan.steps[1].platform, "porkbun");
        assert_eq!(plan.steps[1].capability, "porkbun:dns:write");
        assert_eq!(plan.steps[1].step_kind, "dns_verification_txt_publish");
        assert_eq!(plan.steps[1].mode, "automatic");
        assert_eq!(
            plan.steps[1].depends_on_step_id.as_deref(),
            Some(plan.steps[0].step_id.as_str())
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "end-to-end DNS switch planning and OfficialApiAbsent matrix scenario"
    )]
    fn switch_dns_plans_high_risk_warns_unmigrated_records_and_detects_cloudflare_official_api_absent()
     {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x54; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let cf_conn = "11111111-1111-4111-8111-111111111111";
        let reg_conn = "22222222-2222-4222-8222-222222222222";

        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: cf_conn,
                connection_incarnation_id: None,
                platform: "cloudflare",
                display_label: "CF DNS",
                roles: &["dns".to_owned()],
                granted_capabilities: &[
                    "cloudflare:dns:observe".to_owned(),
                    "cloudflare:dns:write".to_owned(),
                ],
                account_fingerprint: &"1".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();

        // Scenario A: Porkbun source zone with A + MX records + Cloudflare Registrar (official_api_absent)
        db.connect_provider_connection_guarded(
            &ConnectProviderInput {
                connection_id: reg_conn,
                connection_incarnation_id: None,
                platform: "porkbun",
                display_label: "Porkbun Combo",
                roles: &["dns".to_owned(), "registrar".to_owned()],
                granted_capabilities: &[
                    "porkbun:dns:observe".to_owned(),
                    "porkbun:registrar:observe".to_owned(),
                    "porkbun:registrar:write".to_owned(),
                ],
                account_fingerprint: &"2".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-12T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: reg_conn,
                device_id: "dev-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "aie.cc".to_owned(),
                    registrar_name: Some("porkbun".to_owned()),
                    registered_on: None,
                    expires_on: Some("2027-01-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(true),
                    authoritative_nameservers: vec![
                        "curitiba.ns.porkbun.com".to_owned(),
                        "fortaleza.ns.porkbun.com".to_owned(),
                    ],
                    provider_version_token: "r1".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: reg_conn,
                device_id: "dev-1",
                lease_epoch: 1,
                observed_at: "2026-12-12T00:02:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "aie.cc".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec![
                        "curitiba.ns.porkbun.com".to_owned(),
                        "fortaleza.ns.porkbun.com".to_owned(),
                    ],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![
                        DnsRecordScanItem {
                            record_key: "a-1".to_owned(),
                            record_type: "A".to_owned(),
                            owner_name_ascii: "aie.cc".to_owned(),
                            ttl_seconds: Some(300),
                            priority: None,
                            canonical_value: "1.2.3.4".to_owned(),
                            proxied: None,
                        },
                        DnsRecordScanItem {
                            record_key: "mx-1".to_owned(),
                            record_type: "MX".to_owned(),
                            owner_name_ascii: "aie.cc".to_owned(),
                            ttl_seconds: Some(300),
                            priority: Some(10),
                            canonical_value: "mail.aie.cc".to_owned(),
                            proxied: None,
                        },
                    ],
                    provider_version_token: "d1".to_owned(),
                    external_zone_id: None,
                }]),
            },
            || Ok(()),
        )
        .unwrap();

        let plan = resolve_workflow_plan(
            db.store.raw_connection(),
            "workspace-local",
            &WorkflowIntentSpec::SwitchDnsProvider {
                targets: vec![DnsSwitchTargetSpec {
                    entity_id: "aie.cc".to_owned(),
                    target_dns_platform: "cloudflare".to_owned(),
                    target_connection_label: None,
                    migrate_observed_records: true,
                }],
            },
        )
        .unwrap();

        assert_eq!(plan.workflow_risk_level, "high");
        assert_eq!(plan.plan_risk_level, "high");
        assert_eq!(plan.steps.len(), 4);
        assert_eq!(plan.steps[0].step_kind, "dns_zone_provision");
        assert_eq!(plan.steps[0].migrated_record_count, 1);
        assert_eq!(plan.steps[0].unmigrated_record_count, 1);
        assert!(
            plan.steps[0]
                .unmigrated_record_warning
                .as_deref()
                .is_some_and(|w| w.contains("MX"))
        );
        // The types are typed facts of the domain, repeated with its totals.
        let record_types: Vec<_> = plan
            .steps
            .iter()
            .map(|step| step.unmigrated_record_types.join(","))
            .collect();
        assert_eq!(record_types, ["MX", "MX", "", "MX"]);
        assert_eq!(plan.steps[1].step_kind, "dns_record_import");
        assert_eq!(plan.steps[2].step_kind, "registrar_nameserver_update");
        assert_eq!(plan.steps[2].platform, "porkbun");
        assert_eq!(plan.steps[2].mode, "automatic");
        assert_eq!(plan.steps[3].step_kind, "dns_zone_reconcile_and_succeed");
        // The totals describe the domain, not the step: a reader counts the provision step only.
        let record_counts: Vec<_> = plan
            .steps
            .iter()
            .map(|step| (step.migrated_record_count, step.unmigrated_record_count))
            .collect();
        assert_eq!(record_counts, [(1, 1), (1, 1), (0, 0), (1, 1)]);
    }

    /// A Renderer names the skipped types itself, so the ownership TXT record has its own token.
    #[test]
    fn skipped_ownership_txt_is_told_apart_from_other_skipped_types() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE dns_verification_txt_digests (workspace_id, entity_id, value_sha256);
             CREATE TABLE dns_record_observations (
                 workspace_id, zone_observation_id, record_key, record_type, owner_name_ascii,
                 ttl_seconds, priority, canonical_value, proxied);
             INSERT INTO dns_record_observations VALUES
                 ('w', 'z', '1', 'TXT', 'aie.cc', 300, NULL, 'token', NULL),
                 ('w', 'z', '2', 'TXT', 'aie.cc', 300, NULL, 'v=spf1 -all', NULL),
                 ('w', 'z', '3', 'MX', 'aie.cc', 300, 10, 'mail.aie.cc', NULL),
                 ('w', 'z', '4', 'NS', 'aie.cc', 300, NULL, 'ns1.old.com', NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO dns_verification_txt_digests VALUES ('w', 'aie.cc', ?1)",
            params![hex_digest(&Sha256::digest(b"token"))],
        )
        .unwrap();
        let zone = BoundZoneInfo {
            connection_id: "c".to_owned(),
            platform: "porkbun".to_owned(),
            zone_observation_id: Some("z".to_owned()),
            nameservers: Vec::new(),
        };

        let plan =
            inspect_source_records_for_migration(&conn, "w", "aie.cc", Some(&zone), true).unwrap();
        assert_eq!(plan.migratable_records.len(), 1);
        assert_eq!(plan.unmigrated_record_count, 2);
        assert_eq!(plan.unmigrated_record_types, ["MX", "TXT_VERIFICATION"]);

        let missing =
            inspect_source_records_for_migration(&conn, "w", "aie.cc", None, true).unwrap();
        assert!(missing.source_observation_missing);
        assert!(missing.unmigrated_record_types.is_empty());
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies Aliyun DNS switch target DAG and dynamic TXT routing for aliyun/godaddy/spaceship"
    )]
    fn switch_dns_targets_aliyun_and_routes_txt_verification_to_aliyun_godaddy_spaceship() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x55; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let aliyun_conn = "11111111-1111-4111-8111-111111111111";
        let pb_conn = "22222222-2222-4222-8222-222222222222";
        let gd_conn = "33333333-3333-4333-8333-333333333333";
        let sp_conn = "44444444-4444-4444-8444-444444444444";

        for (cid, plat, label, roles, caps, fp) in [
            (
                aliyun_conn,
                "aliyun",
                "Aliyun Main",
                vec!["dns".to_owned(), "registrar".to_owned()],
                vec![
                    "aliyun:dns:observe".to_owned(),
                    "aliyun:dns:write".to_owned(),
                    "aliyun:registrar:observe".to_owned(),
                    "aliyun:registrar:write".to_owned(),
                ],
                "1".repeat(64),
            ),
            (
                pb_conn,
                "porkbun",
                "Porkbun Main",
                vec!["dns".to_owned(), "registrar".to_owned()],
                vec![
                    "porkbun:dns:observe".to_owned(),
                    "porkbun:registrar:observe".to_owned(),
                    "porkbun:registrar:write".to_owned(),
                ],
                "2".repeat(64),
            ),
            (
                gd_conn,
                "godaddy",
                "GoDaddy Main",
                vec!["dns".to_owned(), "registrar".to_owned()],
                vec![
                    "godaddy:dns:observe".to_owned(),
                    "godaddy:dns:write".to_owned(),
                    "godaddy:registrar:observe".to_owned(),
                    "godaddy:registrar:write".to_owned(),
                ],
                "3".repeat(64),
            ),
            (
                sp_conn,
                "spaceship",
                "Spaceship Main",
                vec!["dns".to_owned(), "marketplace".to_owned()],
                vec![
                    "spaceship:dns:observe".to_owned(),
                    "spaceship:dns:write".to_owned(),
                    "spaceship:marketplace:observe".to_owned(),
                    "spaceship:marketplace:write".to_owned(),
                ],
                "4".repeat(64),
            ),
        ] {
            db.connect_provider_connection_guarded(
                &ConnectProviderInput {
                    connection_id: cid,
                    connection_incarnation_id: None,
                    platform: plat,
                    display_label: label,
                    roles: &roles,
                    granted_capabilities: &caps,
                    account_fingerprint: &fp,
                    credential_proof: None,
                    validation_status: "valid",
                    at: "2026-12-25T00:00:00Z",
                },
                || Ok(()),
            )
            .unwrap();
        }

        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: pb_conn,
                device_id: "dev-1",
                lease_epoch: 1,
                observed_at: "2026-12-25T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "switch-ali.cc".to_owned(),
                    registrar_name: Some("porkbun".to_owned()),
                    registered_on: None,
                    expires_on: Some("2027-01-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(true),
                    authoritative_nameservers: vec!["curitiba.ns.porkbun.com".to_owned()],
                    provider_version_token: "r1".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        for (cid, domain, ns) in [
            (pb_conn, "switch-ali.cc", "curitiba.ns.porkbun.com"),
            (aliyun_conn, "ali-zone.cc", "dns1.hichina.com"),
            (gd_conn, "gd-zone.cc", "ns01.domaincontrol.com"),
            (sp_conn, "sp-zone.cc", "launch1.spaceship.net"),
        ] {
            db.record_provider_role_scan_guarded(
                &RoleScanCommitInput {
                    connection_id: cid,
                    device_id: "dev-1",
                    lease_epoch: 1,
                    observed_at: "2026-12-25T00:02:00Z",
                    account_scope_digest: None,
                    payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                        domain: domain.to_owned(),
                        zone_status: "active".to_owned(),
                        authoritative_nameservers: vec![ns.to_owned()],
                        dnssec_status: "inactive".to_owned(),
                        availability: "available".to_owned(),
                        records: vec![DnsRecordScanItem {
                            record_key: "a-1".to_owned(),
                            record_type: "A".to_owned(),
                            owner_name_ascii: domain.to_owned(),
                            ttl_seconds: Some(300),
                            priority: None,
                            canonical_value: "192.0.2.1".to_owned(),
                            proxied: None,
                        }],
                        provider_version_token: "d1".to_owned(),
                        external_zone_id: None,
                    }]),
                },
                || Ok(()),
            )
            .unwrap();
        }

        let switch_plan = resolve_workflow_plan(
            db.store.raw_connection(),
            "workspace-local",
            &WorkflowIntentSpec::SwitchDnsProvider {
                targets: vec![DnsSwitchTargetSpec {
                    entity_id: "switch-ali.cc".to_owned(),
                    target_dns_platform: "aliyun".to_owned(),
                    target_connection_label: None,
                    migrate_observed_records: true,
                }],
            },
        )
        .unwrap();
        assert_eq!(switch_plan.primary_platform, "aliyun");
        assert_eq!(switch_plan.steps.len(), 4);
        assert_eq!(switch_plan.steps[0].platform, "aliyun");
        assert_eq!(switch_plan.steps[0].step_kind, "dns_zone_provision");
        assert_eq!(switch_plan.steps[1].step_kind, "dns_record_import");
        assert_eq!(switch_plan.steps[2].platform, "porkbun");
        assert_eq!(switch_plan.steps[2].mode, "automatic");
        assert_eq!(
            switch_plan.steps[3].step_kind,
            "dns_zone_reconcile_and_succeed"
        );

        for (domain, expected_dns) in [
            ("ali-zone.cc", "aliyun"),
            ("gd-zone.cc", "godaddy"),
            ("sp-zone.cc", "spaceship"),
        ] {
            let plan = resolve_workflow_plan(
                db.store.raw_connection(),
                "workspace-local",
                &WorkflowIntentSpec::PublishListings {
                    targets: vec![MarketplaceTargetSpec {
                        entity_id: domain.to_owned(),
                        target_platforms: vec!["spaceship".to_owned()],
                        terms: MarketplaceListingTermsSpec {
                            currency: "USD".to_owned(),
                            buy_now_cents: Some(150_000),
                            floor_price_cents: None,
                            min_offer_cents: None,
                            auto_accept_cents: None,
                            hidden: None,
                            lease_to_own: None,
                            lease_max_months: None,
                            for_sale: Some(true),
                            disclosure_accepted: true,
                            extensions: None,
                        },
                    }],
                },
            )
            .unwrap();
            assert_eq!(plan.steps.len(), 2, "{domain}");
            assert_eq!(plan.steps[1].platform, expected_dns, "{domain}");
            assert_eq!(
                plan.steps[1].capability,
                format!("{expected_dns}:dns:write")
            );
            assert_eq!(plan.steps[1].step_kind, "dns_verification_txt_publish");
            assert_eq!(plan.steps[1].mode, "automatic");
        }
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "exercises Namecheap registrar SwitchDnsProvider and DNS TXT verification routing"
    )]
    fn namecheap_registrar_switches_dns_and_routes_txt_verification() {
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x66; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let nc_conn = "55555555-5555-4555-8555-555555555555";
        let ali_conn = "66666666-6666-4666-8666-666666666666";
        let sp_conn = "77777777-7777-4777-8777-777777777777";
        for (cid, plat, label, roles, caps, fp) in [
            (
                nc_conn,
                "namecheap",
                "Namecheap Main",
                vec!["dns".to_owned(), "registrar".to_owned()],
                vec![
                    "namecheap:dns:observe".to_owned(),
                    "namecheap:dns:write".to_owned(),
                    "namecheap:registrar:observe".to_owned(),
                    "namecheap:registrar:write".to_owned(),
                ],
                "5".repeat(64),
            ),
            (
                ali_conn,
                "aliyun",
                "Aliyun Main",
                vec!["dns".to_owned()],
                vec![
                    "aliyun:dns:observe".to_owned(),
                    "aliyun:dns:write".to_owned(),
                ],
                "6".repeat(64),
            ),
            (
                sp_conn,
                "spaceship",
                "Spaceship Main",
                vec!["marketplace".to_owned()],
                vec![
                    "spaceship:marketplace:observe".to_owned(),
                    "spaceship:marketplace:write".to_owned(),
                ],
                "7".repeat(64),
            ),
        ] {
            db.connect_provider_connection_guarded(
                &ConnectProviderInput {
                    connection_id: cid,
                    connection_incarnation_id: None,
                    platform: plat,
                    display_label: label,
                    roles: &roles,
                    granted_capabilities: &caps,
                    account_fingerprint: &fp,
                    credential_proof: None,
                    validation_status: "valid",
                    at: "2026-12-25T00:00:00Z",
                },
                || Ok(()),
            )
            .unwrap();
        }
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: nc_conn,
                device_id: "dev-1",
                lease_epoch: 1,
                observed_at: "2026-12-25T00:01:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                    domain: "nc-demo.com".to_owned(),
                    registrar_name: Some("namecheap".to_owned()),
                    registered_on: None,
                    expires_on: Some("2027-06-01".to_owned()),
                    auto_renew: Some(true),
                    registrar_lock: Some(true),
                    authoritative_nameservers: vec!["dns1.registrar-servers.com".to_owned()],
                    provider_version_token: "r1".to_owned(),
                    is_active_registration: true,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        db.record_provider_role_scan_guarded(
            &RoleScanCommitInput {
                connection_id: nc_conn,
                device_id: "dev-1",
                lease_epoch: 1,
                observed_at: "2026-12-25T00:02:00Z",
                account_scope_digest: None,
                payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                    domain: "nc-demo.com".to_owned(),
                    zone_status: "active".to_owned(),
                    authoritative_nameservers: vec!["dns1.registrar-servers.com".to_owned()],
                    dnssec_status: "inactive".to_owned(),
                    availability: "available".to_owned(),
                    records: vec![DnsRecordScanItem {
                        record_key: "a-1".to_owned(),
                        record_type: "A".to_owned(),
                        owner_name_ascii: "nc-demo.com".to_owned(),
                        ttl_seconds: Some(1800),
                        priority: None,
                        canonical_value: "192.0.2.9".to_owned(),
                        proxied: None,
                    }],
                    provider_version_token: "d1".to_owned(),
                    external_zone_id: None,
                }]),
            },
            || Ok(()),
        )
        .unwrap();
        let switch_plan = resolve_workflow_plan(
            db.store.raw_connection(),
            "workspace-local",
            &WorkflowIntentSpec::SwitchDnsProvider {
                targets: vec![DnsSwitchTargetSpec {
                    entity_id: "nc-demo.com".to_owned(),
                    target_dns_platform: "aliyun".to_owned(),
                    target_connection_label: None,
                    migrate_observed_records: true,
                }],
            },
        )
        .unwrap();
        assert_eq!(switch_plan.steps[2].platform, "namecheap");
        assert_eq!(switch_plan.steps[2].mode, "automatic");

        let publish_plan = resolve_workflow_plan(
            db.store.raw_connection(),
            "workspace-local",
            &WorkflowIntentSpec::PublishListings {
                targets: vec![MarketplaceTargetSpec {
                    entity_id: "nc-demo.com".to_owned(),
                    target_platforms: vec!["spaceship".to_owned()],
                    terms: MarketplaceListingTermsSpec {
                        currency: "USD".to_owned(),
                        buy_now_cents: Some(150_000),
                        floor_price_cents: None,
                        min_offer_cents: None,
                        auto_accept_cents: None,
                        hidden: None,
                        lease_to_own: None,
                        lease_max_months: None,
                        for_sale: Some(true),
                        disclosure_accepted: true,
                        extensions: None,
                    },
                }],
            },
        )
        .unwrap();
        assert_eq!(publish_plan.steps.len(), 2);
        assert_eq!(publish_plan.steps[1].platform, "namecheap");
        assert_eq!(publish_plan.steps[1].capability, "namecheap:dns:write");
        assert_eq!(
            publish_plan.steps[1].step_kind,
            "dns_verification_txt_publish"
        );
        assert_eq!(publish_plan.steps[1].mode, "automatic");
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "exercises eName and 22.cn CNY whole-yuan pricing, DNS TXT routing, and registrar NS switching"
    )]
    fn ename_and_22cn_plan_cny_whole_yuan_and_dns_ns_routing() {
        use crate::MarketplaceListingScanItem;
        let dir = crate::test_tempdir::tempdir().unwrap();
        let key = LocalDatabaseKey::from_bytes([0x77; 32]);
        let mut db =
            BusinessDatabase::open(&dir.path().join("ws.db"), &key, "workspace-local").unwrap();
        let ename_conn = "11111111-1111-4111-8111-111111111111";
        let cn22_conn = "22222222-2222-4222-8222-222222222222";
        let aliyun_conn = "33333333-3333-4333-8333-333333333333";
        let sp_conn = "44444444-4444-4444-8444-444444444444";
        let to_strings = |slice: &[&str]| slice.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        for (cid, plat, label, roles, caps, fp) in [
            (
                ename_conn,
                "ename",
                "eName",
                to_strings(&["registrar", "dns", "marketplace"]),
                to_strings(&[
                    "ename:dns:observe",
                    "ename:dns:write",
                    "ename:marketplace:observe",
                    "ename:marketplace:write",
                    "ename:registrar:observe",
                    "ename:registrar:write",
                ]),
                "1".repeat(64),
            ),
            (
                cn22_conn,
                "22cn",
                "22.cn",
                to_strings(&["registrar", "dns", "marketplace"]),
                to_strings(&[
                    "22cn:dns:observe",
                    "22cn:dns:write",
                    "22cn:marketplace:observe",
                    "22cn:marketplace:write",
                    "22cn:registrar:observe",
                    "22cn:registrar:write",
                ]),
                "2".repeat(64),
            ),
            (
                aliyun_conn,
                "aliyun",
                "Aliyun",
                to_strings(&["dns"]),
                to_strings(&["aliyun:dns:observe", "aliyun:dns:write"]),
                "3".repeat(64),
            ),
            (
                sp_conn,
                "spaceship",
                "Spaceship",
                to_strings(&["marketplace"]),
                to_strings(&[
                    "spaceship:marketplace:observe",
                    "spaceship:marketplace:write",
                ]),
                "4".repeat(64),
            ),
        ] {
            db.connect_provider_connection_guarded(
                &ConnectProviderInput {
                    connection_id: cid,
                    connection_incarnation_id: None,
                    platform: plat,
                    display_label: label,
                    roles: &roles,
                    granted_capabilities: &caps,
                    account_fingerprint: &fp,
                    credential_proof: None,
                    validation_status: "valid",
                    at: "2026-12-25T00:00:00Z",
                },
                || Ok(()),
            )
            .unwrap();
        }
        for (cid, domain, ns, reg_name, mkt_price) in [
            (
                ename_conn,
                "ename-demo.com",
                "ns1.ename.net",
                "ename",
                "50000.00",
            ),
            (cn22_conn, "22cn-demo.com", "ns1.22.cn", "22cn", "150000.00"),
        ] {
            db.record_provider_role_scan_guarded(
                &RoleScanCommitInput {
                    connection_id: cid,
                    device_id: "dev-1",
                    lease_epoch: 1,
                    observed_at: "2026-12-25T00:01:00Z",
                    account_scope_digest: None,
                    payload: RoleScanPayload::Registrar(vec![RegistrarScanItem {
                        domain: domain.to_owned(),
                        registrar_name: Some(reg_name.to_owned()),
                        registered_on: None,
                        expires_on: Some("2027-06-01".to_owned()),
                        auto_renew: None,
                        registrar_lock: Some(false),
                        authoritative_nameservers: vec![ns.to_owned()],
                        provider_version_token: "r1".to_owned(),
                        is_active_registration: true,
                    }]),
                },
                || Ok(()),
            )
            .unwrap();
            db.record_provider_role_scan_guarded(
                &RoleScanCommitInput {
                    connection_id: cid,
                    device_id: "dev-1",
                    lease_epoch: 1,
                    observed_at: "2026-12-25T00:02:00Z",
                    account_scope_digest: None,
                    payload: RoleScanPayload::Dns(vec![DnsZoneScanItem {
                        domain: domain.to_owned(),
                        zone_status: "active".to_owned(),
                        authoritative_nameservers: vec![ns.to_owned()],
                        dnssec_status: "unknown".to_owned(),
                        availability: "available".to_owned(),
                        records: vec![],
                        provider_version_token: "d1".to_owned(),
                        external_zone_id: None,
                    }]),
                },
                || Ok(()),
            )
            .unwrap();
            db.record_provider_role_scan_guarded(
                &RoleScanCommitInput {
                    connection_id: cid,
                    device_id: "dev-1",
                    lease_epoch: 1,
                    observed_at: "2026-12-25T00:03:00Z",
                    account_scope_digest: None,
                    payload: RoleScanPayload::Marketplace(vec![MarketplaceListingScanItem {
                        domain: domain.to_owned(),
                        listing_status: "active".to_owned(),
                        asking_price_currency: Some("CNY".to_owned()),
                        asking_price_amount: Some(mkt_price.to_owned()),
                        for_sale: Some(true),
                        fixed_price: Some(true),
                        provider_version_token: "m1".to_owned(),
                        availability: "available".to_owned(),
                        external_listing_id: Some("12345".to_owned()),
                    }]),
                },
                || Ok(()),
            )
            .unwrap();
        }

        let cny_terms = MarketplaceListingTermsSpec {
            currency: "CNY".to_owned(),
            buy_now_cents: Some(8_800_000),
            floor_price_cents: None,
            min_offer_cents: None,
            auto_accept_cents: None,
            hidden: None,
            lease_to_own: None,
            lease_max_months: None,
            for_sale: None,
            disclosure_accepted: true,
            extensions: None,
        };
        let ename_desc = marketplace_descriptor_for("ename").unwrap();
        let cn22_desc = marketplace_descriptor_for("22cn").unwrap();

        assert!(
            validate_marketplace_terms_against_descriptors(
                &cny_terms,
                &[ename_desc, cn22_desc],
                MarketplaceActionKind::RepriceListing
            )
            .is_ok()
        );

        let mut usd_terms = cny_terms.clone();
        usd_terms.currency = "USD".to_owned();
        assert!(
            validate_marketplace_terms_against_descriptors(
                &usd_terms,
                &[ename_desc],
                MarketplaceActionKind::RepriceListing
            )
            .is_err()
        );
        assert!(
            validate_marketplace_terms_against_descriptors(
                &usd_terms,
                &[cn22_desc],
                MarketplaceActionKind::RepriceListing
            )
            .is_err()
        );

        let mut frac_terms = cny_terms.clone();
        frac_terms.buy_now_cents = Some(8_800_050);
        assert!(
            validate_marketplace_terms_against_descriptors(
                &frac_terms,
                &[ename_desc],
                MarketplaceActionKind::RepriceListing
            )
            .is_err()
        );
        assert!(
            validate_marketplace_terms_against_descriptors(
                &frac_terms,
                &[cn22_desc],
                MarketplaceActionKind::RepriceListing
            )
            .is_err()
        );

        assert!(
            validate_marketplace_terms_against_descriptors(
                &cny_terms,
                &[ename_desc],
                MarketplaceActionKind::DelistListing
            )
            .is_ok()
        );
        assert!(
            validate_marketplace_terms_against_descriptors(
                &cny_terms,
                &[cn22_desc],
                MarketplaceActionKind::DelistListing
            )
            .is_err()
        );
        assert!(
            validate_marketplace_terms_against_descriptors(
                &cny_terms,
                &[ename_desc],
                MarketplaceActionKind::CreateListing
            )
            .is_err()
        );
        assert!(
            validate_marketplace_terms_against_descriptors(
                &cny_terms,
                &[cn22_desc],
                MarketplaceActionKind::CreateListing
            )
            .is_err()
        );

        for (domain, expected_plat, expected_cap) in [
            ("ename-demo.com", "ename", "ename:dns:write"),
            ("22cn-demo.com", "22cn", "22cn:dns:write"),
        ] {
            let switch_plan = resolve_workflow_plan(
                db.store.raw_connection(),
                "workspace-local",
                &WorkflowIntentSpec::SwitchDnsProvider {
                    targets: vec![DnsSwitchTargetSpec {
                        entity_id: domain.to_owned(),
                        target_dns_platform: "aliyun".to_owned(),
                        target_connection_label: None,
                        migrate_observed_records: false,
                    }],
                },
            )
            .unwrap();
            assert_eq!(switch_plan.steps[1].platform, expected_plat);
            assert_eq!(switch_plan.steps[1].mode, "automatic");

            let publish_plan = resolve_workflow_plan(
                db.store.raw_connection(),
                "workspace-local",
                &WorkflowIntentSpec::PublishListings {
                    targets: vec![MarketplaceTargetSpec {
                        entity_id: domain.to_owned(),
                        target_platforms: vec!["spaceship".to_owned()],
                        terms: MarketplaceListingTermsSpec {
                            currency: "USD".to_owned(),
                            buy_now_cents: Some(150_000),
                            floor_price_cents: None,
                            min_offer_cents: None,
                            auto_accept_cents: None,
                            hidden: None,
                            lease_to_own: None,
                            lease_max_months: None,
                            for_sale: Some(true),
                            disclosure_accepted: true,
                            extensions: None,
                        },
                    }],
                },
            )
            .unwrap();
            assert_eq!(publish_plan.steps.len(), 2);
            assert_eq!(publish_plan.steps[1].platform, expected_plat);
            assert_eq!(publish_plan.steps[1].capability, expected_cap);
            assert_eq!(
                publish_plan.steps[1].step_kind,
                "dns_verification_txt_publish"
            );
        }
    }
}
