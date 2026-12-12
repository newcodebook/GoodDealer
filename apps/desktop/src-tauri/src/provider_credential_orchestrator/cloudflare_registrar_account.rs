//! Connect and recover unified Cloudflare accounts (Registrar + DNS Zones) through the serial Provider lane.
use super::{ProviderCredentialError, cloudflare::provider_error};
use crate::native_cloud_runtime::NativeCloudCancelFence;
use gooddealer_local_storage::{
    CloudflareAccountRoles, CloudflareDnsRecordWrite, DesktopCloudflareAccountPreparation,
    DesktopCloudflareAccountZone, DesktopCloudflareRegistrarAccount,
    DesktopCloudflareRegistrarAccountState, DesktopCloudflareRegistrarAccountStatus,
    DesktopLocalHost, DesktopLocalHostError, DesktopRegistrationFact, DesktopRegistrationStanding,
    ProviderAdmission, ProviderRole, ProviderStoredCredentialBinding,
};
use gooddealer_secure_host_core::{
    CloudflareAccountZoneObservation, CloudflareAccountZonesInventory, CloudflareProviderClient,
    CloudflareProviderError, CloudflareProviderZoneStatus, CloudflareRecordType,
    CloudflareRegistrarCredential as Credential, CloudflareRegistrarCredentialError as Fault,
    CloudflareRegistrarCredentialPlan, CloudflareRegistration, CloudflareRegistrationInventory,
    CloudflareRegistrationStanding, NativePowerCommitGuard, NativePowerGate,
    load_cloudflare_registrar_credential, publish_cloudflare_registrar_credential,
    purge_cloudflare_registrar_credential,
};
use std::sync::Arc;

type Result<T> = std::result::Result<T, ProviderCredentialError>;

/// A role the token's scopes do not cover answers `CredentialRejected` and is left out of the
/// connection. Any other failure rejects the credential before anything is persisted.
fn proven<T>(probe: Result<T>) -> Result<Option<T>> {
    match probe {
        Ok(value) => Ok(Some(value)),
        Err(ProviderCredentialError::CredentialRejected) => Ok(None),
        Err(error) => Err(error),
    }
}

fn map_scan_provider_error(role: &str, error: CloudflareProviderError) -> ProviderCredentialError {
    #[cfg(debug_assertions)]
    eprintln!("[gooddealer::cloudflare::{role}] scan provider error={error:?}");
    #[cfg(not(debug_assertions))]
    let _ = role;
    match error {
        CloudflareProviderError::InvalidResponse | CloudflareProviderError::ResponseLimit => {
            ProviderCredentialError::ProviderResponseRejected
        }
        CloudflareProviderError::AuthorityStale => ProviderCredentialError::Host,
        _ => provider_error(error),
    }
}

pub(crate) struct Slot<'a>(pub(crate) &'a DesktopCloudflareRegistrarAccount);
impl CloudflareRegistrarCredentialPlan for Slot<'_> {
    fn connection_incarnation(&self) -> &str {
        self.0.connection_incarnation()
    }
    fn connection_digest(&self) -> &str {
        self.0.connection_digest()
    }
    fn public_proof(&self) -> &str {
        self.0.public_proof()
    }
}

pub(crate) struct Run {
    host: Arc<DesktopLocalHost>,
    cancel: Arc<NativeCloudCancelFence>,
    power: NativePowerGate,
    epoch: u64,
    recovering: bool,
}

impl Run {
    pub(crate) fn new(
        host: Arc<DesktopLocalHost>,
        cancel: Arc<NativeCloudCancelFence>,
        power: NativePowerGate,
        recovering: bool,
    ) -> Self {
        let epoch = power.snapshot().epoch;
        Self {
            host,
            cancel,
            power,
            epoch,
            recovering,
        }
    }

    fn hold_power(&self) -> std::result::Result<NativePowerCommitGuard<'_>, Fault> {
        let held = if self.recovering {
            self.power.hold_reconciliation_epoch(self.epoch)
        } else {
            self.power.hold_write_epoch(self.epoch)
        }
        .map_err(|_| Fault::AuthorityStale)?;
        if self.cancel.is_cancelled() {
            return Err(Fault::AuthorityStale);
        }
        Ok(held)
    }

    fn check_account(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
    ) -> std::result::Result<(), Fault> {
        drop(self.hold_power()?);
        self.host
            .recheck_cloudflare_account(connection)
            .map_err(|_| Fault::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(())
    }

    fn check_prep_active(&self, prep: &DesktopCloudflareAccountPreparation) -> std::result::Result<(), Fault> {
        drop(self.hold_power()?);
        self.host
            .recheck_cloudflare_account_preparation_active(prep)
            .map_err(|_| Fault::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(())
    }

    fn check_prep_role(
        &self,
        prep: &DesktopCloudflareAccountPreparation,
        role: ProviderRole,
    ) -> std::result::Result<ProviderAdmission, Fault> {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_cloudflare_account_preparation(prep, role)
            .map_err(|_| Fault::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(admission)
    }

    fn provider_check(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
    ) -> std::result::Result<
        (ProviderAdmission, Option<ProviderStoredCredentialBinding>),
        Fault,
    > {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_cloudflare_registrar_account(connection)
            .map_err(|_| Fault::AuthorityStale)?
            .ok_or(Fault::AuthorityStale)?;
        let binding = connection
            .expected_credential_binding()
            .map_err(|_| Fault::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok((admission, binding))
    }

    fn dns_provider_check(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
    ) -> std::result::Result<
        (ProviderAdmission, Option<ProviderStoredCredentialBinding>),
        Fault,
    > {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_cloudflare_account_dns(connection)
            .map_err(|_| Fault::AuthorityStale)?;
        let binding = connection
            .expected_credential_binding()
            .map_err(|_| Fault::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok((admission, binding))
    }

    fn check(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
    ) -> std::result::Result<(), Fault> {
        self.provider_check(connection).map(|_| ())
    }

    fn check_dns(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
    ) -> std::result::Result<(), Fault> {
        self.dns_provider_check(connection).map(|_| ())
    }

    fn commit<T>(
        &self,
        operation: impl FnOnce(&DesktopLocalHost) -> std::result::Result<T, DesktopLocalHostError>,
    ) -> Result<T> {
        let _power = self.hold_power().map_err(native_error)?;
        self.cancel
            .commit(|| operation(&self.host))
            .ok_or(ProviderCredentialError::Host)?
            .map_err(host_error)
    }

    pub(crate) async fn connect(self: &Arc<Self>, display_label: String) -> Result<()> {
        if !Credential::capture_supported() {
            return Err(ProviderCredentialError::Unavailable);
        }
        let run = Arc::clone(self);
        let (prep, credential) = tauri::async_runtime::spawn_blocking(move || {
            let prep = run.commit(|host| {
                host.prepare_cloudflare_account_probe(host.begin_native_cloud_run()?)
            })?;
            let mut guard = || run.check_prep_active(&prep);
            match Credential::capture_guarded(&mut guard) {
                Ok(credential) => Ok((prep, credential)),
                Err(error) => {
                    #[cfg(debug_assertions)]
                    eprintln!("[gooddealer::cloudflare::account] capture failed error={error:?}");
                    Err(native_error(error))
                }
            }
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;

        let offered = prep.offered();
        let reg_inventory = if offered.registrar {
            proven(self.scan_registrar_probe(&prep, &credential).await)?
        } else {
            None
        };
        let dns_inventory = if offered.dns {
            proven(self.scan_dns_probe(&prep, &credential).await)?
        } else {
            None
        };
        let roles = CloudflareAccountRoles {
            registrar: reg_inventory.is_some(),
            dns: dns_inventory.is_some(),
        };
        if !roles.registrar && !roles.dns {
            drop(credential);
            return Err(ProviderCredentialError::CredentialRejected);
        }
        if let (Some(reg), Some(dns)) = (&reg_inventory, &dns_inventory)
            && reg.account_digest != dns.account_digest
        {
            drop(credential);
            return Err(ProviderCredentialError::ProviderResponseRejected);
        }

        let run = Arc::clone(self);
        let connection = tauri::async_runtime::spawn_blocking(move || {
            let connection =
                run.commit(|host| host.prepare_cloudflare_account(prep, &display_label, roles))?;
            let mut guard = || run.check_account(&connection);
            if let Err(error) =
                publish_cloudflare_registrar_credential(&Slot(&connection), &credential, &mut guard)
            {
                #[cfg(debug_assertions)]
                eprintln!("[gooddealer::cloudflare::account] publish failed error={error:?}");
                let _ = run.revoke_blocking(connection.connection_id());
                return Err(native_error(error));
            }
            drop(credential);
            Ok(connection)
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;

        let id = connection.connection_id().to_owned();
        let incarnation = connection.connection_incarnation().to_owned();
        if let Some(inventory) = reg_inventory {
            let run = Arc::clone(self);
            let reg_id = id.clone();
            let reg_inc = incarnation.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let reg_slot = run.commit(|host| {
                    host.resume_cloudflare_registrar_account(host.begin_native_cloud_run()?, &reg_id)
                })?;
                if reg_slot.connection_incarnation() != reg_inc {
                    return Err(ProviderCredentialError::Host);
                }
                run.commit_inventory(&reg_slot, inventory)
            })
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)??;
        }
        if let Some(inventory) = dns_inventory {
            let run = Arc::clone(self);
            tauri::async_runtime::spawn_blocking(move || {
                let dns_slot = run.commit(|host| {
                    host.resume_cloudflare_account_dns(host.begin_native_cloud_run()?, &id)
                })?;
                if dns_slot.connection_incarnation() != incarnation {
                    return Err(ProviderCredentialError::Host);
                }
                run.commit_dns_inventory(&dns_slot, inventory)
            })
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)??;
        }
        Ok(())
    }

    pub(crate) async fn refresh(self: &Arc<Self>, id: String) -> Result<()> {
        let run = Arc::clone(self);
        let work = tauri::async_runtime::spawn_blocking(move || {
            let connection = run
                .host
                .resume_cloudflare_registrar_account(
                    run.host.begin_native_cloud_run().map_err(host_error)?,
                    &id,
                )
                .map_err(host_error)?;
            let credential = load_cloudflare_registrar_credential(&Slot(&connection), &mut || {
                run.check(&connection)
            })
            .map_err(native_error)?;
            match credential {
                Some(credential) => Ok(Some((connection, credential))),
                None if connection.is_prepared() => {
                    run.revoke_blocking(connection.connection_id())?;
                    Ok(None)
                }
                None => Err(ProviderCredentialError::Keychain),
            }
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let (connection, credential) = work.ok_or(ProviderCredentialError::Keychain)?;
        let inventory = self.scan(&connection, &credential).await?;
        drop(credential);
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || run.commit_inventory(&connection, inventory))
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    pub(crate) async fn refresh_dns(self: &Arc<Self>, id: String) -> Result<()> {
        let run = Arc::clone(self);
        let work = tauri::async_runtime::spawn_blocking(move || {
            let connection = run
                .host
                .resume_cloudflare_account_dns(
                    run.host.begin_native_cloud_run().map_err(host_error)?,
                    &id,
                )
                .map_err(host_error)?;
            let credential = load_cloudflare_registrar_credential(&Slot(&connection), &mut || {
                run.check_dns(&connection)
            })
            .map_err(native_error)?;
            match credential {
                Some(credential) => Ok(Some((connection, credential))),
                None if connection.is_prepared() => {
                    run.revoke_blocking(connection.connection_id())?;
                    Ok(None)
                }
                None => Err(ProviderCredentialError::Keychain),
            }
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let (connection, credential) = work.ok_or(ProviderCredentialError::Keychain)?;
        let inventory = self.scan_dns(&connection, &credential).await?;
        drop(credential);
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || run.commit_dns_inventory(&connection, inventory))
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    pub(crate) async fn revoke(self: &Arc<Self>, id: String) -> Result<()> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || run.revoke_blocking(&id))
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    fn revoke_blocking(&self, id: &str) -> Result<()> {
        let connection = self.commit(|host| {
            host.revoke_cloudflare_registrar_account(host.begin_native_cloud_run()?, id)
        })?;
        self.purge_and_confirm(&connection)
    }

    fn purge_and_confirm(&self, connection: &DesktopCloudflareRegistrarAccount) -> Result<()> {
        if !connection.is_revoked() {
            return Err(ProviderCredentialError::Host);
        }
        purge_cloudflare_registrar_credential(&Slot(connection), &mut || {
            self.check_account(connection)
        })
        .map_err(native_error)?;
        self.commit(|host| host.confirm_cloudflare_registrar_account_purge(connection))
    }

    async fn scan_registrar_probe(
        &self,
        prep: &DesktopCloudflareAccountPreparation,
        credential: &Credential,
    ) -> Result<CloudflareRegistrationInventory> {
        let admission = self
            .check_prep_role(prep, ProviderRole::Registrar)
            .map_err(native_error)?;
        let mut client = CloudflareProviderClient::production();
        let mut guard = || {
            self.check_prep_role(prep, ProviderRole::Registrar)
                .map(|_| ())
                .map_err(|_| CloudflareProviderError::AuthorityStale)
        };
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(CloudflareProviderError::AuthorityStale),
            result = client.scan_account_registrations_guarded(
                credential, &admission, None, prep.connection_digest(), None, &mut guard,
            ) => result,
        }
        .map_err(|error| map_scan_provider_error("registrar", error))
    }

    async fn scan_dns_probe(
        &self,
        prep: &DesktopCloudflareAccountPreparation,
        credential: &Credential,
    ) -> Result<CloudflareAccountZonesInventory> {
        let admission = self
            .check_prep_role(prep, ProviderRole::Dns)
            .map_err(native_error)?;
        let mut client = CloudflareProviderClient::production();
        let mut guard = || {
            self.check_prep_role(prep, ProviderRole::Dns)
                .map(|_| ())
                .map_err(|_| CloudflareProviderError::AuthorityStale)
        };
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(CloudflareProviderError::AuthorityStale),
            result = client.scan_account_dns_guarded(
                credential, &admission, None, prep.connection_digest(), None, &mut guard,
            ) => result,
        }
        .map_err(|error| map_scan_provider_error("dns", error))
    }

    async fn scan(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
        credential: &Credential,
    ) -> Result<CloudflareRegistrationInventory> {
        let (admission, binding) = self.provider_check(connection).map_err(native_error)?;
        let mut client = CloudflareProviderClient::production();
        let mut guard = || {
            self.check(connection)
                .map_err(|_| CloudflareProviderError::AuthorityStale)
        };
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(CloudflareProviderError::AuthorityStale),
            result = client.scan_account_registrations_guarded(
                credential, &admission, binding.as_ref(), connection.connection_digest(), connection.expected_account_digest(), &mut guard,
            ) => result,
        }
        .map_err(|error| map_scan_provider_error("registrar", error))
    }

    async fn scan_dns(
        &self,
        connection: &DesktopCloudflareRegistrarAccount,
        credential: &Credential,
    ) -> Result<CloudflareAccountZonesInventory> {
        let (admission, binding) = self.dns_provider_check(connection).map_err(native_error)?;
        let mut client = CloudflareProviderClient::production();
        let mut guard = || {
            self.check_dns(connection)
                .map_err(|_| CloudflareProviderError::AuthorityStale)
        };
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(CloudflareProviderError::AuthorityStale),
            result = client.scan_account_dns_guarded(
                credential, &admission, binding.as_ref(), connection.connection_digest(), connection.expected_account_digest(), &mut guard,
            ) => result,
        }
        .map_err(|error| map_scan_provider_error("dns", error))
    }

    fn commit_inventory(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
        inventory: CloudflareRegistrationInventory,
    ) -> Result<()> {
        let registrations: Vec<_> = inventory
            .registrations
            .into_iter()
            .map(registration_fact)
            .collect();
        self.commit(|host| {
            host.commit_cloudflare_registrar_account(
                slot,
                &inventory.account_digest,
                &registrations,
            )
        })
    }

    fn commit_dns_inventory(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
        mut inventory: CloudflareAccountZonesInventory,
    ) -> Result<()> {
        for zone in &mut inventory.zones {
            let digests = self.commit(|host| host.cloudflare_dns_verification_digests(&zone.zone_name))?;
            zone.exclude_verification_txt(&digests);
        }
        let zones: Vec<_> = inventory.zones.into_iter().map(dns_zone_write).collect();
        self.commit(|host| host.commit_cloudflare_account_dns(slot, &inventory.account_digest, &zones))
    }

    async fn status(&self) -> Result<DesktopCloudflareRegistrarAccountStatus> {
        let host = Arc::clone(&self.host);
        tauri::async_runtime::spawn_blocking(move || {
            host.read_cloudflare_registrar_account_status()
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
        .map_err(host_error)
    }

    pub(crate) async fn recover(self: &Arc<Self>) -> Result<()> {
        let status = self.status().await?;
        // Complete interrupted local retirement separately from read-only scans. A scan failure
        // preserves the last receipt and leaves the manual refresh path available.
        for row in status.connections {
            drop(self.hold_power().map_err(native_error)?);
            if row.state == DesktopCloudflareRegistrarAccountState::Revoked {
                let _ = self.revoke(row.connection_id).await;
                continue;
            }
            if status.observe_entitled
                && status.observe_qualified
                && row.has_registrar
                && row.scan_pending
            {
                let _ = self.refresh(row.connection_id.clone()).await;
            }
            if status.dns_observe_entitled
                && status.dns_observe_qualified
                && row.has_dns
                && row.dns_scan_pending
            {
                let _ = self.refresh_dns(row.connection_id).await;
            }
        }
        drop(self.hold_power().map_err(native_error)?);
        // A revoked slot is already unusable. Its unresolved purge stays visible for retry
        // without preventing reads that belong to other connection incarnations.
        Ok(())
    }
}

fn registration_fact(row: CloudflareRegistration) -> DesktopRegistrationFact {
    DesktopRegistrationFact {
        domain: row.domain,
        registered_on: row.registered_on,
        expires_on: row.expires_on,
        auto_renew: Some(row.auto_renew),
        locked: Some(row.locked),
        standing: match row.standing {
            CloudflareRegistrationStanding::Active => DesktopRegistrationStanding::Active,
            CloudflareRegistrationStanding::Pending => DesktopRegistrationStanding::Pending,
            CloudflareRegistrationStanding::Inactive => DesktopRegistrationStanding::Inactive,
        },
    }
}

fn dns_zone_write(zone: CloudflareAccountZoneObservation) -> DesktopCloudflareAccountZone {
    DesktopCloudflareAccountZone {
        zone_digest: zone.zone_digest,
        zone_name: zone.zone_name,
        zone_status: match zone.status {
            CloudflareProviderZoneStatus::Active => "active",
            CloudflareProviderZoneStatus::Pending => "pending",
        }
        .to_owned(),
        authoritative_nameservers: zone.authoritative_nameservers,
        records: zone
            .records
            .into_iter()
            .map(|record| CloudflareDnsRecordWrite {
                record_key: record.id,
                record_type: match record.record_type {
                    CloudflareRecordType::A => "A",
                    CloudflareRecordType::AAAA => "AAAA",
                    CloudflareRecordType::CNAME => "CNAME",
                    CloudflareRecordType::TXT => "TXT",
                }
                .to_owned(),
                owner_name_ascii: record.name,
                ttl_seconds: Some(record.ttl),
                priority: None,
                canonical_value: record.content,
                proxied: Some(record.proxied),
            })
            .collect(),
    }
}

fn host_error(error: DesktopLocalHostError) -> ProviderCredentialError {
    if error == DesktopLocalHostError::CapabilityUnqualified {
        ProviderCredentialError::Unqualified
    } else {
        ProviderCredentialError::Host
    }
}

const fn native_error(error: Fault) -> ProviderCredentialError {
    match error {
        Fault::AuthorityStale => ProviderCredentialError::Host,
        Fault::CaptureCancelled | Fault::InputRejected => ProviderCredentialError::Capture,
        Fault::CustodyUnavailable | Fault::CustodyMismatch | Fault::CustodyOutcomeUnknown => {
            ProviderCredentialError::Keychain
        }
    }
}
