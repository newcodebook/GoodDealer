//! Native `SellerHub` delisting with an exact read, one durable claim, and post-write readback.
use super::{
    Arc, ProviderCredentialError, Result, Run, Slot, SpaceshipClient, SpaceshipError, host_error,
    load_spaceship_credential_guarded, native_error,
};
use gooddealer_local_storage::{
    DesktopSellerHubDelistClaim, DesktopSellerHubDelistWork, DesktopSellerHubListingObservation,
    DesktopSellerHubListingState, ProviderAdmission,
};
use gooddealer_secure_host_core::SpaceshipSellerHubListing;

impl Run {
    pub(crate) async fn sellerhub_delist_step(self: &Arc<Self>) -> Result<bool> {
        let run = Arc::clone(self);
        let next = tauri::async_runtime::spawn_blocking(move || {
            let work =
                run.commit(|host| host.next_sellerhub_delist_work(host.begin_native_cloud_run()?))?;
            Ok::<_, ProviderCredentialError>(work.map(|work| {
                let credential = if work.can_observe() {
                    load_spaceship_credential_guarded(&Slot(work.connection()), &mut || {
                        run.sellerhub_delist_read_guard(&work)
                    })
                } else {
                    Ok(None)
                };
                (work, credential)
            }))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let Some((work, credential)) = next else {
            return Ok(false);
        };
        let client = SpaceshipClient::production().map_err(native_error)?;
        let read = match &credential {
            Ok(Some(credential)) => {
                let mut guard = || self.sellerhub_delist_read_guard(&work);
                tokio::select! {
                    biased;
                    _ = self.power.wait_for_epoch_change(self.epoch) => Err(SpaceshipError::AuthorityStale),
                    result = async {
                        let binding = Slot(work.connection()).stored_binding()?;
                        let admission = self.sellerhub_delist_read_admission(&work)?;
                        client
                            .observe_sellerhub_listing_for_delist(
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
            Ok(None) => Err(SpaceshipError::CustodyMismatch),
            Err(error) => Err(*error),
        };
        if matches!(read, Err(SpaceshipError::AuthorityStale)) {
            return Err(ProviderCredentialError::Host);
        }
        let (observation, absent) = match read {
            Ok(Some(row)) => (Some(sellerhub_observation(row)), false),
            Ok(None) => (None, true),
            Err(_) => (None, false),
        };
        let run = Arc::clone(self);
        let claim = tauri::async_runtime::spawn_blocking(move || {
            if work.is_reconciliation() {
                run.commit(|host| {
                    host.settle_sellerhub_delist(&work, observation.as_ref(), absent)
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
                        .commit_sellerhub_delist_preflight(work, observation.as_ref(), absent)
                })
                .ok_or(ProviderCredentialError::Host)?
                .map_err(host_error)
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        if let (Some(claim), Ok(Some(credential))) = (claim, credential) {
            let mut guard = || self.sellerhub_delist_dispatch_guard(&claim);
            let _ = tokio::select! {
                biased;
                _ = self.power.wait_for_epoch_change(self.epoch) => Err(SpaceshipError::AuthorityStale),
                result = async {
                    let binding = Slot(claim.connection()).stored_binding()?;
                    let admission = self.sellerhub_delist_dispatch_admission(&claim)?;
                    client
                        .send_sellerhub_listing_delete(
                            &credential,
                            claim.domain(),
                            &admission,
                            Some(&binding),
                            &mut guard,
                        )
                        .await
                } => result,
            };
        }
        Ok(true)
    }

    fn sellerhub_delist_read_admission(
        &self,
        work: &DesktopSellerHubDelistWork,
    ) -> std::result::Result<ProviderAdmission, SpaceshipError> {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_sellerhub_delist_read(work)
            .map_err(|_| SpaceshipError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(admission)
    }

    fn sellerhub_delist_read_guard(
        &self,
        work: &DesktopSellerHubDelistWork,
    ) -> std::result::Result<(), SpaceshipError> {
        self.sellerhub_delist_read_admission(work).map(|_| ())
    }

    fn sellerhub_delist_dispatch_admission(
        &self,
        claim: &DesktopSellerHubDelistClaim,
    ) -> std::result::Result<ProviderAdmission, SpaceshipError> {
        drop(
            self.power
                .hold_write_epoch(self.epoch)
                .map_err(|_| SpaceshipError::AuthorityStale)?,
        );
        let admission = self
            .cancel
            .commit(|| self.host.recheck_sellerhub_delist_dispatch(claim))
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

    fn sellerhub_delist_dispatch_guard(
        &self,
        claim: &DesktopSellerHubDelistClaim,
    ) -> std::result::Result<(), SpaceshipError> {
        self.sellerhub_delist_dispatch_admission(claim).map(|_| ())
    }
}

fn sellerhub_observation(row: SpaceshipSellerHubListing) -> DesktopSellerHubListingObservation {
    DesktopSellerHubListingObservation {
        domain: row.domain,
        resource_digest: row.resource_digest,
        state: match row.status {
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::Failed => {
                DesktopSellerHubListingState::Failed
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::Verifying => {
                DesktopSellerHubListingState::Verifying
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::OnSale => {
                DesktopSellerHubListingState::OnSale
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::OnSaleStopped => {
                DesktopSellerHubListingState::OnSaleStopped
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::SaleProcessing => {
                DesktopSellerHubListingState::SaleProcessing
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::PrivateSale => {
                DesktopSellerHubListingState::PrivateSale
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::LeaseActive => {
                DesktopSellerHubListingState::LeaseActive
            }
            gooddealer_secure_host_core::SpaceshipSellerHubStatus::Sold => {
                DesktopSellerHubListingState::Sold
            }
        },
    }
}
