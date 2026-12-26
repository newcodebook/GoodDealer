//! Capability-based Domain, DNS, and Marketplace adapters and shared registry (`ADR-0036`).

pub(crate) mod afternic;
pub(crate) mod aliyun;
pub(crate) mod atom;
pub(crate) mod cloudflare;
pub(crate) mod doh;
pub(crate) mod ename;
pub(crate) mod godaddy;
pub(crate) mod http;
pub(crate) mod namecheap;
pub(crate) mod porkbun;
pub(crate) mod registry;
pub(crate) mod sedo;
pub(crate) mod spaceship;
pub(crate) mod twenty_two_cn;
pub mod traits;

#[cfg(test)]
mod tests;

pub use aliyun::AliyunTaskStatus;
pub use registry::AdapterRegistry;
pub use traits::{
    AdapterContext, AdapterError, AdapterGuard, BoxFuture, DnsImportReceipt, DnsImportRecord,
    DnsRecordReadAdapter, DnsVerificationTxtAdapter, DnsZoneInventoryAdapter,
    DnsZoneProvisionAdapter, MarketplaceInventoryAdapter, MarketplaceListingWriteAdapter,
    MarketplaceOwnershipChallengeAdapter, MarketplaceWriteReceipt, NameserverUpdateReceipt,
    ProvisionedDnsZone, PublicDelegationProbe, RegistrarInventoryAdapter,
    RegistrarNameserverAdapter, VerificationTxtSpec,
};
