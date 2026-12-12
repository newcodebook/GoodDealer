//! `SellerHub` uses the same Spaceship transport, custody, power guard and Provider lane.
use super::{
    Arc, ProviderCredentialError, Result, Run, SpaceshipClient, SpaceshipCredential,
    SpaceshipCredentialPlan, SpaceshipError, SpaceshipGuard, host_error,
    load_spaceship_credential_guarded, native_error,
};
use gooddealer_local_storage::{
    DesktopSellerHubBinClaim, DesktopSellerHubBinWork, DesktopSellerHubConnection,
    DesktopSellerHubListingFact, DesktopSellerHubListingState, DesktopSellerHubStatus,
    DesktopSpaceshipConnectionState, ProviderAdmission, ProviderStoredCredentialBinding,
};
use gooddealer_secure_host_core::{SpaceshipSellerHubListing, SpaceshipSellerHubStatus};

#[path = "spaceship_sellerhub_dns.rs"]
mod dns_verification;

#[path = "spaceship_sellerhub_creation.rs"]
mod creation;

#[path = "spaceship_sellerhub_delist.rs"]
mod delist;

struct Slot<'a>(&'a DesktopSellerHubConnection);
impl Slot<'_> {
    fn stored_binding(&self) -> std::result::Result<ProviderStoredCredentialBinding, SpaceshipError> {
        ProviderStoredCredentialBinding::new(
            self.connection_incarnation().to_owned(),
            self.connection_digest().to_owned(),
            Some(self.generation()),
            self.public_proof().to_owned(),
        )
        .map_err(|_| SpaceshipError::AuthorityStale)
    }
}
impl SpaceshipCredentialPlan for Slot<'_> {
    fn connection_incarnation(&self) -> &str {
        self.0.connection_incarnation()
    }
    fn connection_digest(&self) -> &str {
        self.0.connection_digest()
    }
    fn generation(&self) -> u64 {
        1
    }
    fn public_proof(&self) -> &str {
        self.0.public_proof()
    }
}

impl Run {
    fn sellerhub_check(
        &self,
        connection: &DesktopSellerHubConnection,
    ) -> std::result::Result<(), SpaceshipError> {
        drop(self.sellerhub_admission(connection)?);
        Ok(())
    }

    fn sellerhub_admission(
        &self,
        connection: &DesktopSellerHubConnection,
    ) -> std::result::Result<Option<ProviderAdmission>, SpaceshipError> {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_sellerhub_connection(connection)
            .map_err(|_| SpaceshipError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(admission)
    }

    pub(super) async fn sellerhub_resume(
        self: &Arc<Self>,
        id: &str,
    ) -> Result<DesktopSellerHubConnection> {
        let run = Arc::clone(self);
        let id = id.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            run.commit(|host| host.resume_sellerhub_connection(host.begin_native_cloud_run()?, &id))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    pub(crate) async fn sellerhub_refresh(self: &Arc<Self>, id: String) -> Result<()> {
        let run = Arc::clone(self);
        let work = tauri::async_runtime::spawn_blocking(move || {
            let connection = run.commit(|host| {
                host.resume_sellerhub_connection(host.begin_native_cloud_run()?, &id)
            })?;
            let credential = load_spaceship_credential_guarded(&Slot(&connection), &mut || {
                run.sellerhub_check(&connection)
            })
            .map_err(native_error)?;
            match credential {
                Some(credential) => Ok(Some((connection, credential))),
                None if connection.is_prepared() => {
                    // Capture never completed custody for this connection, so retire all of it.
                    run.revoke_blocking(connection.connection_id())?;
                    Ok(None)
                }
                None => Err(ProviderCredentialError::Keychain),
            }
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let (connection, credential) = work.ok_or(ProviderCredentialError::Keychain)?;
        let binding = Slot(&connection).stored_binding().map_err(native_error)?;
        let client = SpaceshipClient::production().map_err(native_error)?;
        let result = self
            .sellerhub_scan_and_commit(connection, &client, &credential, &binding)
            .await;
        drop(credential);
        result
    }

    async fn sellerhub_scan_and_commit(
        self: &Arc<Self>,
        connection: DesktopSellerHubConnection,
        client: &SpaceshipClient,
        credential: &SpaceshipCredential,
        binding: &ProviderStoredCredentialBinding,
    ) -> Result<()> {
        let provider_admission = self
            .sellerhub_admission(&connection)
            .map_err(native_error)?
            .ok_or(ProviderCredentialError::Host)?;
        let listings = self
            .sellerhub_scan_with_client(
                client,
                credential,
                &provider_admission,
                Some(binding),
                &mut || {
                    self.sellerhub_admission(&connection)?
                        .ok_or(SpaceshipError::AuthorityStale)
                        .map(|_| ())
                },
            )
            .await
            .map_err(native_error)?;
        self.sellerhub_commit_inventory(connection, listings).await
    }

    pub(super) async fn sellerhub_scan(
        &self,
        credential: &SpaceshipCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SpaceshipGuard<'_>,
    ) -> std::result::Result<Vec<DesktopSellerHubListingFact>, SpaceshipError> {
        let client = SpaceshipClient::production()?;
        self.sellerhub_scan_with_client(&client, credential, admission, expected_binding, guard)
            .await
    }

    async fn sellerhub_scan_with_client(
        &self,
        client: &SpaceshipClient,
        credential: &SpaceshipCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SpaceshipGuard<'_>,
    ) -> std::result::Result<Vec<DesktopSellerHubListingFact>, SpaceshipError> {
        let listings = tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(SpaceshipError::AuthorityStale),
            result = client.scan_sellerhub_listings(credential, admission, expected_binding, guard) => result,
        }?;
        Ok(listings.into_iter().map(listing_fact).collect())
    }

    pub(super) async fn sellerhub_commit_inventory(
        self: &Arc<Self>,
        connection: DesktopSellerHubConnection,
        listings: Vec<DesktopSellerHubListingFact>,
    ) -> Result<()> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            run.commit(|host| {
                host.commit_sellerhub_inventory(&connection, &listings)
                    .map(|_| ())
            })
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    async fn sellerhub_status(&self) -> Result<DesktopSellerHubStatus> {
        let host = Arc::clone(&self.host);
        tauri::async_runtime::spawn_blocking(move || host.read_sellerhub_status())
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)?
            .map_err(host_error)
    }

    pub(crate) async fn sellerhub_bin_step(
        self: &Arc<Self>,
        on_progress: &(dyn Fn() + Send + Sync),
    ) -> Result<bool> {
        let run = Arc::clone(self);
        let loaded = tauri::async_runtime::spawn_blocking(move || {
            let work =
                run.commit(|host| host.next_sellerhub_bin_work(host.begin_native_cloud_run()?))?;
            Ok::<_, ProviderCredentialError>(work.map(|work| {
                let credential = if work.may_read_provider() {
                    load_spaceship_credential_guarded(&Slot(work.connection()), &mut || {
                        run.sellerhub_bin_read_guard(&work)
                    })
                } else {
                    Ok(None)
                };
                (work, credential)
            }))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let Some((work, credential)) = loaded else {
            self.sellerhub_resume_pending_scan_with(None).await?;
            return Ok(false);
        };
        let work_connection_id = work.connection().connection_id().to_owned();
        let work_binding = Slot(work.connection()).stored_binding().ok();
        if !work.needs_reconciliation() && self.power.hold_write_epoch(self.epoch).is_err() {
            return Ok(false);
        }
        let client = SpaceshipClient::production().map_err(native_error)?;
        let read = match &credential {
            Ok(Some(credential)) => self.observe_sellerhub_bin(&client, &work, credential).await,
            Ok(None) => Err(SpaceshipError::CustodyMismatch),
            Err(error) => Err(*error),
        };
        if matches!(read, Err(SpaceshipError::AuthorityStale)) {
            return Err(ProviderCredentialError::Host);
        }
        let retry = matches!(read, Err(SpaceshipError::RateLimited)).then_some(60);
        let observation = read.ok().map(listing_fact);
        let claim = self
            .sellerhub_commit_bin_read(work, observation, retry, false)
            .await?;
        if claim.is_none() {
            on_progress();
        }
        if let (Some(claim), Ok(Some(cred))) = (claim, &credential)
            && self
                .sellerhub_bin_dispatch_and_reconcile(&client, claim, cred, on_progress)
                .await?
        {
            return Ok(true);
        }
        if self.has_more_sellerhub_bin_work().await? {
            return Ok(true);
        }
        let scan_result = self
            .sellerhub_resume_pending_scan_with(match (&credential, &work_binding) {
                (Ok(Some(cred)), Some(binding)) => {
                    Some((work_connection_id.as_str(), binding, cred, &client))
                }
                _ => None,
            })
            .await;
        drop(credential);
        match scan_result {
            Err(ProviderCredentialError::Host) => Err(ProviderCredentialError::Host),
            Ok(()) => Ok(false),
            Err(error) => {
                #[cfg(all(debug_assertions, not(test)))]
                eprintln!("[gooddealer::sellerhub] resume_pending_scan error={error:?}");
                #[cfg(not(all(debug_assertions, not(test))))]
                let _ = error;
                Ok(false)
            }
        }
    }

    async fn sellerhub_bin_dispatch_and_reconcile(
        self: &Arc<Self>,
        client: &SpaceshipClient,
        claim: DesktopSellerHubBinClaim,
        credential: &SpaceshipCredential,
        on_progress: &(dyn Fn() + Send + Sync),
    ) -> Result<bool> {
        let dispatch = {
            let (connection, domain, cents) = claim.details();
            // Every outcome leaves the durable attempt in the read-only reconciliation stage.
            let mut guard = || self.sellerhub_bin_dispatch_guard(&claim);
            tokio::select! {
                biased;
                _ = self.power.wait_for_epoch_change(self.epoch) => Err(SpaceshipError::AuthorityStale),
                result = async {
                    let binding = Slot(connection).stored_binding()?;
                    let admission = self.sellerhub_bin_dispatch_admission(&claim)?;
                    client
                        .send_sellerhub_bin_price(
                            credential,
                            domain,
                            cents,
                            &admission,
                            Some(&binding),
                            &mut guard,
                        )
                        .await
                } => result,
            }
        };
        if matches!(dispatch, Err(SpaceshipError::AuthorityStale)) {
            return Err(ProviderCredentialError::Host);
        }
        let reconcile_work = claim.into_reconciliation_work();
        if matches!(dispatch, Err(SpaceshipError::RateLimited)) {
            self.sellerhub_commit_bin_read(reconcile_work, None, Some(60), false)
                .await?;
            return Ok(true);
        }
        let provider_rejected = matches!(
            dispatch,
            Err(SpaceshipError::ProviderRejected | SpaceshipError::Forbidden)
        );
        let readback = self
            .observe_sellerhub_bin(client, &reconcile_work, credential)
            .await;
        if matches!(readback, Err(SpaceshipError::AuthorityStale)) {
            return Err(ProviderCredentialError::Host);
        }
        let retry = matches!(readback, Err(SpaceshipError::RateLimited)).then_some(60);
        let observed = readback.ok().map(listing_fact);
        self.sellerhub_commit_bin_read(reconcile_work, observed, retry, provider_rejected)
            .await?;
        on_progress();
        Ok(false)
    }

    async fn has_more_sellerhub_bin_work(self: &Arc<Self>) -> Result<bool> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            run.commit(|host| {
                host.next_sellerhub_bin_work(host.begin_native_cloud_run()?)
                    .map(|work| work.is_some())
            })
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    async fn observe_sellerhub_bin(
        &self,
        client: &SpaceshipClient,
        work: &DesktopSellerHubBinWork,
        credential: &SpaceshipCredential,
    ) -> std::result::Result<SpaceshipSellerHubListing, SpaceshipError> {
        let mut guard = || self.sellerhub_bin_read_guard(work);
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(SpaceshipError::AuthorityStale),
            result = async {
                let binding = Slot(work.connection()).stored_binding()?;
                let admission = self.sellerhub_bin_read_admission(work)?;
                client
                    .observe_sellerhub_listing(
                        credential,
                        work.domain(),
                        &admission,
                        Some(&binding),
                        &mut guard,
                    )
                    .await
            } => result,
        }
    }

    async fn sellerhub_commit_bin_read(
        self: &Arc<Self>,
        work: DesktopSellerHubBinWork,
        observed: Option<DesktopSellerHubListingFact>,
        retry: Option<u32>,
        provider_rejected: bool,
    ) -> Result<Option<DesktopSellerHubBinClaim>> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            if work.needs_reconciliation() {
                run.commit(|host| {
                    host.settle_sellerhub_bin_observation(
                        &work,
                        observed.as_ref(),
                        retry,
                        provider_rejected,
                    )
                })?;
                return Ok(None);
            }
            let _power = run
                .power
                .hold_write_epoch(run.epoch)
                .map_err(|_| ProviderCredentialError::Host)?;
            run.cancel
                .commit(|| {
                    run.host
                        .commit_sellerhub_bin_preflight(work, observed.as_ref(), retry)
                })
                .ok_or(ProviderCredentialError::Host)?
                .map_err(host_error)
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    fn sellerhub_bin_read_admission(
        &self,
        work: &DesktopSellerHubBinWork,
    ) -> std::result::Result<ProviderAdmission, SpaceshipError> {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_sellerhub_bin_read(work)
            .map_err(|_| SpaceshipError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(admission)
    }

    fn sellerhub_bin_read_guard(
        &self,
        work: &DesktopSellerHubBinWork,
    ) -> std::result::Result<(), SpaceshipError> {
        self.sellerhub_bin_read_admission(work).map(|_| ())
    }

    fn sellerhub_bin_dispatch_admission(
        &self,
        claim: &DesktopSellerHubBinClaim,
    ) -> std::result::Result<ProviderAdmission, SpaceshipError> {
        drop(
            self.power
                .hold_write_epoch(self.epoch)
                .map_err(|_| SpaceshipError::AuthorityStale)?,
        );
        let admission = self
            .cancel
            .commit(|| self.host.recheck_sellerhub_bin_dispatch(claim))
            .ok_or(SpaceshipError::AuthorityStale)?
            .map_err(|_| SpaceshipError::AuthorityStale)?;
        drop(
            self.power
                .hold_write_epoch(self.epoch)
                .map_err(|_| SpaceshipError::AuthorityStale)?,
        );
        if self.cancel.is_cancelled() {
            return Err(SpaceshipError::AuthorityStale);
        }
        Ok(admission)
    }

    fn sellerhub_bin_dispatch_guard(
        &self,
        claim: &DesktopSellerHubBinClaim,
    ) -> std::result::Result<(), SpaceshipError> {
        self.sellerhub_bin_dispatch_admission(claim).map(|_| ())
    }

    async fn sellerhub_resume_pending_scan_with(
        self: &Arc<Self>,
        reused: Option<(
            &str,
            &ProviderStoredCredentialBinding,
            &SpaceshipCredential,
            &SpaceshipClient,
        )>,
    ) -> Result<()> {
        let status = self.sellerhub_status().await?;
        if status.observe_entitled
            && status.observe_qualified
            && let Some(row) = status.connections.into_iter().find(|row| {
                row.scan_pending && row.state == DesktopSpaceshipConnectionState::Active
            })
        {
            if let Some((reused_id, reused_binding, credential, client)) = reused
                && reused_id == row.connection_id
            {
                let connection = self.sellerhub_resume(&row.connection_id).await?;
                if Slot(&connection).stored_binding().ok().as_ref() == Some(reused_binding) {
                    return self
                        .sellerhub_scan_and_commit(connection, client, credential, reused_binding)
                        .await;
                }
            }
            self.sellerhub_refresh(row.connection_id).await?;
        }
        Ok(())
    }

    pub(crate) async fn sellerhub_recover(self: &Arc<Self>) -> Result<()> {
        let status = self.sellerhub_status().await?;
        // Complete interrupted local retirement separately from read-only scans. A scan failure
        // preserves the last receipt and leaves the manual refresh path available.
        for row in status.connections {
            drop(self.hold_power().map_err(native_error)?);
            if row.state == DesktopSpaceshipConnectionState::Revoked {
                let _ = self.revoke(row.connection_id).await;
            } else if status.observe_entitled && status.observe_qualified && row.scan_pending {
                let _ = self.sellerhub_refresh(row.connection_id).await;
            }
        }
        // A refresh can retire a preparation when custody proves the slot absent. Reread
        // durable state so a failed purge/confirmation in that branch also keeps the gate closed.
        let current = self.sellerhub_status().await?;
        drop(self.hold_power().map_err(native_error)?);
        if current
            .connections
            .iter()
            .any(|row| row.state == DesktopSpaceshipConnectionState::Revoked)
        {
            return Err(ProviderCredentialError::Keychain);
        }
        Ok(())
    }
}

fn listing_fact(row: SpaceshipSellerHubListing) -> DesktopSellerHubListingFact {
    use DesktopSellerHubListingState as Local;
    use SpaceshipSellerHubStatus as Wire;
    DesktopSellerHubListingFact {
        domain: row.domain,
        state: match row.status {
            Wire::Failed => Local::Failed,
            Wire::Verifying => Local::Verifying,
            Wire::OnSale => Local::OnSale,
            Wire::OnSaleStopped => Local::OnSaleStopped,
            Wire::SaleProcessing => Local::SaleProcessing,
            Wire::PrivateSale => Local::PrivateSale,
            Wire::LeaseActive => Local::LeaseActive,
            Wire::Sold => Local::Sold,
        },
        enabled_bin_price_usd: row
            .bin_price_usd
            .filter(|_| row.bin_price_enabled == Some(true)),
    }
}
