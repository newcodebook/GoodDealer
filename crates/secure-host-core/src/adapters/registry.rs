//! Single dependency-injected registry mapping `(ProviderPlatform, capability trait)` to the
//! appropriate concrete capability adapter (`ADR-0036`).

use gooddealer_local_storage::ProviderPlatform;

use super::afternic::AfternicAdapter;
use super::aliyun::{AliyunAdapter, AliyunTaskStatus};
use super::atom::AtomAdapter;
use super::cloudflare::CloudflareAdapter;
use super::doh::CloudflareDohProbe;
use super::ename::EnameAdapter;
use super::godaddy::GoDaddyAdapter;
use super::namecheap::NamecheapAdapter;
use super::porkbun::PorkbunAdapter;
use super::sedo::SedoAdapter;
use super::spaceship::SpaceshipAdapter;
use super::traits::{
    AdapterContext, AdapterError, AdapterGuard, DnsRecordReadAdapter, DnsVerificationTxtAdapter,
    DnsZoneInventoryAdapter, DnsZoneProvisionAdapter, MarketplaceInventoryAdapter,
    MarketplaceListingWriteAdapter, MarketplaceOwnershipChallengeAdapter, PublicDelegationProbe,
    RegistrarInventoryAdapter, RegistrarNameserverAdapter,
};
use super::twenty_two_cn::TwentyTwoCnAdapter;
use crate::credentials::ProviderSecret;

/// Central runtime lookup registry for all orthogonal Domain & Marketplace capability traits.
#[derive(Clone)]
pub struct AdapterRegistry {
    cloudflare: CloudflareAdapter,
    spaceship: SpaceshipAdapter,
    porkbun: PorkbunAdapter,
    godaddy: GoDaddyAdapter,
    aliyun: AliyunAdapter,
    namecheap: NamecheapAdapter,
    ename: EnameAdapter,
    twenty_two_cn: TwentyTwoCnAdapter,
    afternic: AfternicAdapter,
    sedo: SedoAdapter,
    atom: AtomAdapter,
    doh_probe: CloudflareDohProbe,
}

impl AdapterRegistry {
    /// Builds the production registry locked to official provider HTTPS origins.
    ///
    /// # Errors
    ///
    /// Returns [`AdapterError::Unavailable`] if TLS stack initialization fails for any adapter.
    pub fn production() -> Result<Self, AdapterError> {
        Ok(Self {
            cloudflare: CloudflareAdapter::production()?,
            spaceship: SpaceshipAdapter::production()?,
            porkbun: PorkbunAdapter::production()?,
            godaddy: GoDaddyAdapter::production()?,
            aliyun: AliyunAdapter::production()?,
            namecheap: NamecheapAdapter::production()?,
            ename: EnameAdapter::production()?,
            twenty_two_cn: TwentyTwoCnAdapter::production()?,
            afternic: AfternicAdapter::production()?,
            sedo: SedoAdapter::production()?,
            atom: AtomAdapter::production()?,
            doh_probe: CloudflareDohProbe::production()?,
        })
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn with_adapters(
        cloudflare: CloudflareAdapter,
        spaceship: SpaceshipAdapter,
        porkbun: PorkbunAdapter,
        godaddy: GoDaddyAdapter,
        aliyun: AliyunAdapter,
        namecheap: NamecheapAdapter,
        ename: EnameAdapter,
        twenty_two_cn: TwentyTwoCnAdapter,
        afternic: AfternicAdapter,
        sedo: SedoAdapter,
        atom: AtomAdapter,
        doh_probe: CloudflareDohProbe,
    ) -> Self {
        Self {
            cloudflare,
            spaceship,
            porkbun,
            godaddy,
            aliyun,
            namecheap,
            ename,
            twenty_two_cn,
            afternic,
            sedo,
            atom,
            doh_probe,
        }
    }

    /// Returns the `RegistrarInventoryAdapter` for `platform`, if supported.
    #[must_use]
    pub fn registrar_inventory(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn RegistrarInventoryAdapter> {
        match platform {
            ProviderPlatform::Cloudflare => Some(&self.cloudflare),
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            ProviderPlatform::Porkbun => Some(&self.porkbun),
            ProviderPlatform::Godaddy => Some(&self.godaddy),
            ProviderPlatform::Aliyun => Some(&self.aliyun),
            ProviderPlatform::Namecheap => Some(&self.namecheap),
            ProviderPlatform::Ename => Some(&self.ename),
            ProviderPlatform::TwentyTwoCn => Some(&self.twenty_two_cn),
            _ => None,
        }
    }

    /// Returns the `RegistrarNameserverAdapter` for `platform`, if supported.
    ///
    /// Cloudflare Registrar exposes no public nameserver-update API (`OfficialApiAbsent`), so
    /// [`ProviderPlatform::Cloudflare`] intentionally returns `None`.
    #[must_use]
    pub fn registrar_nameserver(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn RegistrarNameserverAdapter> {
        match platform {
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            ProviderPlatform::Porkbun => Some(&self.porkbun),
            ProviderPlatform::Godaddy => Some(&self.godaddy),
            ProviderPlatform::Aliyun => Some(&self.aliyun),
            ProviderPlatform::Namecheap => Some(&self.namecheap),
            ProviderPlatform::Ename => Some(&self.ename),
            ProviderPlatform::TwentyTwoCn => Some(&self.twenty_two_cn),
            _ => None,
        }
    }

    /// Returns the `DnsZoneInventoryAdapter` for `platform`, if supported.
    #[must_use]
    pub fn dns_zone_inventory(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn DnsZoneInventoryAdapter> {
        match platform {
            ProviderPlatform::Cloudflare => Some(&self.cloudflare),
            ProviderPlatform::Aliyun => Some(&self.aliyun),
            ProviderPlatform::Ename => Some(&self.ename),
            _ => None,
        }
    }

    /// Returns the `DnsRecordReadAdapter` for `platform`, if supported.
    #[must_use]
    pub fn dns_record_read(&self, platform: ProviderPlatform) -> Option<&dyn DnsRecordReadAdapter> {
        match platform {
            ProviderPlatform::Cloudflare => Some(&self.cloudflare),
            ProviderPlatform::Porkbun => Some(&self.porkbun),
            ProviderPlatform::Godaddy => Some(&self.godaddy),
            ProviderPlatform::Aliyun => Some(&self.aliyun),
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            ProviderPlatform::Namecheap => Some(&self.namecheap),
            ProviderPlatform::Ename => Some(&self.ename),
            ProviderPlatform::TwentyTwoCn => Some(&self.twenty_two_cn),
            _ => None,
        }
    }

    /// Returns the `DnsVerificationTxtAdapter` for `platform`, if supported.
    #[must_use]
    pub fn dns_verification_txt(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn DnsVerificationTxtAdapter> {
        match platform {
            ProviderPlatform::Cloudflare => Some(&self.cloudflare),
            ProviderPlatform::Porkbun => Some(&self.porkbun),
            ProviderPlatform::Godaddy => Some(&self.godaddy),
            ProviderPlatform::Aliyun => Some(&self.aliyun),
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            ProviderPlatform::Namecheap => Some(&self.namecheap),
            ProviderPlatform::Ename => Some(&self.ename),
            ProviderPlatform::TwentyTwoCn => Some(&self.twenty_two_cn),
            _ => None,
        }
    }

    /// Returns the `DnsZoneProvisionAdapter` for `platform`, if supported.
    #[must_use]
    pub fn dns_zone_provision(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn DnsZoneProvisionAdapter> {
        match platform {
            ProviderPlatform::Cloudflare => Some(&self.cloudflare),
            ProviderPlatform::Aliyun => Some(&self.aliyun),
            _ => None,
        }
    }

    /// Returns the `MarketplaceInventoryAdapter` for `platform`, if supported.
    #[must_use]
    pub fn marketplace_inventory(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn MarketplaceInventoryAdapter> {
        match platform {
            ProviderPlatform::Afternic => Some(&self.afternic),
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            ProviderPlatform::Sedo => Some(&self.sedo),
            ProviderPlatform::Atom => Some(&self.atom),
            ProviderPlatform::Ename => Some(&self.ename),
            ProviderPlatform::TwentyTwoCn => Some(&self.twenty_two_cn),
            _ => None,
        }
    }

    /// Returns the `MarketplaceListingWriteAdapter` for `platform`, if supported.
    #[must_use]
    pub fn marketplace_write(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn MarketplaceListingWriteAdapter> {
        match platform {
            ProviderPlatform::Afternic => Some(&self.afternic),
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            ProviderPlatform::Sedo => Some(&self.sedo),
            ProviderPlatform::Atom => Some(&self.atom),
            ProviderPlatform::Ename => Some(&self.ename),
            ProviderPlatform::TwentyTwoCn => Some(&self.twenty_two_cn),
            _ => None,
        }
    }

    /// Returns the `MarketplaceOwnershipChallengeAdapter` for `platform`, if supported.
    #[must_use]
    pub fn marketplace_challenge(
        &self,
        platform: ProviderPlatform,
    ) -> Option<&dyn MarketplaceOwnershipChallengeAdapter> {
        match platform {
            ProviderPlatform::Spaceship => Some(&self.spaceship),
            _ => None,
        }
    }

    /// Returns the shared proxy-free DNS-over-HTTPS delegation probe.
    #[must_use]
    pub fn public_delegation_probe(&self) -> &dyn PublicDelegationProbe {
        &self.doh_probe
    }

    /// Queries the Alibaba Cloud async Domain task status (`QueryTaskDetailList`) so reconcilers
    /// fail fast when `TaskStatusCode == 3` (`AliyunTaskStatus::Failed`).
    ///
    /// # Errors
    ///
    /// Returns an [`AdapterError`] if admission fails, credentials are invalid, or upstream rejects
    /// or fails to answer.
    pub async fn query_aliyun_dns_task_status(
        &self,
        ctx: AdapterContext<'_>,
        secret: &ProviderSecret,
        task_no: &str,
        guard: &mut AdapterGuard<'_>,
    ) -> Result<AliyunTaskStatus, AdapterError> {
        self.aliyun
            .query_dns_task_status(ctx, secret, task_no, guard)
            .await
    }
}
