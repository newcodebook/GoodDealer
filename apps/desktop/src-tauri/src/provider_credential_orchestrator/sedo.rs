//! Connect and recover the Sedo seller portfolio through the existing serial Provider lane.
use super::ProviderCredentialError;
use crate::native_cloud_runtime::NativeCloudCancelFence;
use gooddealer_local_storage::{
    DesktopLocalHost, DesktopLocalHostError, DesktopNativeCloudAdmission, DesktopSedoConnection,
    DesktopSedoConnectionState, DesktopSedoCurrency, DesktopSedoListingObservation,
    DesktopSedoListingWriteClaim, DesktopSedoListingWriteTerms, DesktopSedoListingWriteWork,
    DesktopSedoMarketplaceListingFact, DesktopSedoMarketplaceStatus, ProviderAdmission,
    ProviderStoredCredentialBinding, SedoListingWriteReadback,
};
use gooddealer_secure_host_core::{
    NativePowerCommitGuard, NativePowerGate, SedoCapture, SedoCredential, SedoCredentialPlan,
    SedoCurrency, SedoError, SedoGuard, SedoListing, SedoPortfolioClient, SedoWriteEntry,
    load_sedo_credential_guarded, publish_sedo_credential_guarded, purge_sedo_credential_guarded,
};
use std::collections::HashSet;
use std::sync::Arc;

type Result<T> = std::result::Result<T, ProviderCredentialError>;
const MAX_LISTING_WRITE_STEP_BATCH: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DispatchOutcome {
    ProceedToReconcile,
    ProviderRejected,
    Stale,
}

const fn dispatch_outcome_from_result(
    result: std::result::Result<(), SedoError>,
) -> DispatchOutcome {
    match result {
        Err(SedoError::AuthorityStale) => DispatchOutcome::Stale,
        Err(SedoError::ListingRejected) => DispatchOutcome::ProviderRejected,
        Ok(()) | Err(_) => DispatchOutcome::ProceedToReconcile,
    }
}

fn work_slot_key(work: &DesktopSedoListingWriteWork) -> Option<(String, String)> {
    work.connection().map(|slot| {
        (
            slot.connection_digest().to_owned(),
            slot.connection_incarnation().to_owned(),
        )
    })
}

fn classify_reconcile_outcome(
    terms: &DesktopSedoListingWriteTerms,
    rows: Option<&[SedoListing]>,
) -> SedoListingWriteReadback {
    match rows {
        Some(rows) => classify_listing_write_readback(terms, rows),
        None => SedoListingWriteReadback::ReadFailed,
    }
}

struct Slot<'a>(&'a DesktopSedoConnection);

impl Slot<'_> {
    fn provider_binding(&self) -> std::result::Result<ProviderStoredCredentialBinding, SedoError> {
        ProviderStoredCredentialBinding::new(
            self.0.connection_incarnation().to_owned(),
            self.0.connection_digest().to_owned(),
            Some(self.generation()),
            self.0.public_proof().to_owned(),
        )
        .map_err(|_| SedoError::AuthorityStale)
    }
}

impl SedoCredentialPlan for Slot<'_> {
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

trait SedoBatchDriver {
    type Work: Sized;
    type Claim: Send;

    fn work_domain(work: &Self::Work) -> &str;
    fn work_slot(work: &Self::Work) -> Option<(String, String)>;
    fn work_reconcile_only(work: &Self::Work) -> bool;
    async fn load_work(&mut self, queued_only: bool) -> Result<Option<Self::Work>>;
    async fn fetch_preflight(
        &mut self,
        work: &Self::Work,
    ) -> std::result::Result<Option<Arc<[DesktopSedoListingObservation]>>, SedoError>;
    async fn commit_preflight(
        &mut self,
        work: Self::Work,
        inventory: Option<Arc<[DesktopSedoListingObservation]>>,
    ) -> Result<Option<Self::Claim>>;
    async fn dispatch(&mut self, claim: &Self::Claim) -> DispatchOutcome;
    fn claim_into_work(&mut self, claim: Self::Claim) -> Self::Work;
    async fn fetch_reconcile(
        &mut self,
        work: &Self::Work,
    ) -> std::result::Result<Vec<SedoListing>, SedoError>;
    fn admit_read(&self, work: &Self::Work) -> bool;
    fn classify(&self, work: &Self::Work, rows: Option<&[SedoListing]>)
    -> SedoListingWriteReadback;
    async fn settle(
        &mut self,
        work: Self::Work,
        outcome: SedoListingWriteReadback,
        retry: Option<u32>,
    ) -> Result<()>;
}

async fn execute_reconcile_batch<D: SedoBatchDriver>(
    driver: &mut D,
    first_work: D::Work,
) -> Result<bool> {
    let slot_key = D::work_slot(&first_work);
    let read = driver.fetch_reconcile(&first_work).await;
    if matches!(read, Err(SedoError::AuthorityStale)) {
        return Ok(false);
    }
    let retry = matches!(read, Err(SedoError::RateLimited)).then_some(60);
    let shared_rows = read.as_deref().ok();
    let mut settled_domains = HashSet::new();
    let mut current = first_work;
    while settled_domains.len() < MAX_LISTING_WRITE_STEP_BATCH {
        if !settled_domains.is_empty() && !driver.admit_read(&current) {
            return Ok(false);
        }
        let outcome = driver.classify(&current, shared_rows);
        let domain = D::work_domain(&current).to_owned();
        driver.settle(current, outcome, retry).await?;
        settled_domains.insert(domain);
        if settled_domains.len() >= MAX_LISTING_WRITE_STEP_BATCH {
            break;
        }
        let Some(next_work) = driver.load_work(false).await? else {
            break;
        };
        if !D::work_reconcile_only(&next_work)
            || D::work_slot(&next_work) != slot_key
            || settled_domains.contains(D::work_domain(&next_work))
        {
            break;
        }
        current = next_work;
    }
    Ok(true)
}

async fn execute_dispatch_batch<D: SedoBatchDriver>(
    driver: &mut D,
    first_work: D::Work,
) -> Result<bool> {
    let slot_key = D::work_slot(&first_work);
    let preflight_inventory = match driver.fetch_preflight(&first_work).await {
        Ok(inventory) => inventory,
        Err(SedoError::AuthorityStale) => return Ok(false),
        Err(_) => None,
    };
    let mut seen_domains = HashSet::new();
    let mut dispatched = Vec::new();
    let mut current = first_work;
    while seen_domains.len() < MAX_LISTING_WRITE_STEP_BATCH {
        seen_domains.insert(D::work_domain(&current).to_owned());
        if let Some(claim) = driver
            .commit_preflight(current, preflight_inventory.clone())
            .await?
        {
            match driver.dispatch(&claim).await {
                DispatchOutcome::Stale => return Ok(false),
                DispatchOutcome::ProviderRejected => {
                    let rejected_work = driver.claim_into_work(claim);
                    driver
                        .settle(rejected_work, SedoListingWriteReadback::Rejected, None)
                        .await?;
                }
                DispatchOutcome::ProceedToReconcile => {
                    dispatched.push(driver.claim_into_work(claim));
                }
            }
        }
        if seen_domains.len() >= MAX_LISTING_WRITE_STEP_BATCH {
            break;
        }
        let Some(next_work) = driver.load_work(true).await? else {
            break;
        };
        if D::work_slot(&next_work) != slot_key || seen_domains.contains(D::work_domain(&next_work))
        {
            break;
        }
        current = next_work;
    }
    let Some(first_dispatched) = dispatched.first() else {
        return Ok(true);
    };
    let read = driver.fetch_reconcile(first_dispatched).await;
    if matches!(read, Err(SedoError::AuthorityStale)) {
        return Ok(false);
    }
    let retry = matches!(read, Err(SedoError::RateLimited)).then_some(60);
    let shared_rows = read.as_deref().ok();
    for work in dispatched {
        if !driver.admit_read(&work) {
            return Ok(false);
        }
        let outcome = driver.classify(&work, shared_rows);
        driver.settle(work, outcome, retry).await?;
    }
    Ok(true)
}

async fn execute_listing_write_step<D: SedoBatchDriver>(driver: &mut D) -> Result<bool> {
    let Some(first_work) = driver.load_work(false).await? else {
        return Ok(false);
    };
    if D::work_reconcile_only(&first_work) {
        return execute_reconcile_batch(driver, first_work).await;
    }
    execute_dispatch_batch(driver, first_work).await
}

struct ProductionBatchDriver<'a> {
    run: &'a Arc<Run>,
    client: &'a SedoPortfolioClient,
    credential: Option<SedoCredential>,
}

impl SedoBatchDriver for ProductionBatchDriver<'_> {
    type Work = DesktopSedoListingWriteWork;
    type Claim = DesktopSedoListingWriteClaim;

    fn work_domain(work: &Self::Work) -> &str {
        work.domain()
    }
    fn work_slot(work: &Self::Work) -> Option<(String, String)> {
        work_slot_key(work)
    }
    fn work_reconcile_only(work: &Self::Work) -> bool {
        work.reconciliation_only()
    }
    async fn load_work(&mut self, queued_only: bool) -> Result<Option<Self::Work>> {
        let need_credential = self.credential.is_none();
        let Some((work, credential)) = self
            .run
            .load_listing_write_work(queued_only, need_credential)
            .await?
        else {
            return Ok(None);
        };
        if need_credential {
            self.credential = credential;
        }
        Ok(Some(work))
    }
    async fn fetch_preflight(
        &mut self,
        work: &Self::Work,
    ) -> std::result::Result<Option<Arc<[DesktopSedoListingObservation]>>, SedoError> {
        Ok(self
            .run
            .read_listing_write_preflight_inventory(self.client, work, self.credential.as_ref())
            .await?
            .map(Arc::from))
    }
    async fn commit_preflight(
        &mut self,
        work: Self::Work,
        inventory: Option<Arc<[DesktopSedoListingObservation]>>,
    ) -> Result<Option<Self::Claim>> {
        self.run
            .commit_listing_write_preflight(work, inventory)
            .await
    }
    async fn dispatch(&mut self, claim: &Self::Claim) -> DispatchOutcome {
        let Some(credential) = self.credential.as_ref() else {
            return DispatchOutcome::Stale;
        };
        self.run
            .dispatch_listing_write_mutation(self.client, claim, credential)
            .await
    }
    fn claim_into_work(&mut self, claim: Self::Claim) -> Self::Work {
        claim.into_work()
    }
    async fn fetch_reconcile(
        &mut self,
        work: &Self::Work,
    ) -> std::result::Result<Vec<SedoListing>, SedoError> {
        self.run
            .fetch_reconciliation_inventory(self.client, work, self.credential.as_ref())
            .await
    }
    fn admit_read(&self, work: &Self::Work) -> bool {
        self.run.listing_write_read_admission(work).is_ok()
    }
    fn classify(
        &self,
        work: &Self::Work,
        rows: Option<&[SedoListing]>,
    ) -> SedoListingWriteReadback {
        classify_reconcile_outcome(work.terms(), rows)
    }
    async fn settle(
        &mut self,
        work: Self::Work,
        outcome: SedoListingWriteReadback,
        retry: Option<u32>,
    ) -> Result<()> {
        self.run
            .settle_listing_write_work(work, outcome, retry)
            .await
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

    fn hold_power(&self) -> std::result::Result<NativePowerCommitGuard<'_>, SedoError> {
        let held = if self.recovering {
            self.power.hold_reconciliation_epoch(self.epoch)
        } else {
            self.power.hold_write_epoch(self.epoch)
        }
        .map_err(|_| SedoError::AuthorityStale)?;
        if self.cancel.is_cancelled() {
            return Err(SedoError::AuthorityStale);
        }
        Ok(held)
    }

    fn check(
        &self,
        connection: &DesktopSedoConnection,
    ) -> std::result::Result<Option<ProviderAdmission>, SedoError> {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_sedo_connection(connection)
            .map_err(|_| SedoError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(admission)
    }

    // `None` is reserved for revoked-slot purge and never authorizes Provider I/O.
    fn stored_admission(
        &self,
        connection: &DesktopSedoConnection,
    ) -> std::result::Result<ProviderAdmission, SedoError> {
        self.check(connection)?.ok_or(SedoError::AuthorityStale)
    }

    fn check_revoked(
        &self,
        connection: &DesktopSedoConnection,
    ) -> std::result::Result<(), SedoError> {
        if self.check(connection)?.is_some() {
            return Err(SedoError::AuthorityStale);
        }
        Ok(())
    }

    fn preparation_admission(
        &self,
        admission: &DesktopNativeCloudAdmission,
    ) -> Result<ProviderAdmission> {
        drop(self.hold_power().map_err(native_error)?);
        let provider_admission = self
            .host
            .recheck_sedo_connection_preparation(admission)
            .map_err(host_error)?;
        drop(self.hold_power().map_err(native_error)?);
        Ok(provider_admission)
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
        if !SedoCapture::supported() {
            return Err(ProviderCredentialError::Unavailable);
        }
        let capture = Arc::clone(self);
        let (admission, provider_admission, credential) =
            tauri::async_runtime::spawn_blocking(move || {
                let admission = capture.host.begin_native_cloud_run().map_err(host_error)?;
                let provider_admission = capture.preparation_admission(&admission)?;
                let credential = SedoCapture::capture_guarded(&mut || {
                    capture
                        .preparation_admission(&admission)
                        .map(|_| ())
                        .map_err(|_| SedoError::AuthorityStale)
                })
                .map_err(native_error)?;
                Ok::<_, ProviderCredentialError>((admission, provider_admission, credential))
            })
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)??;
        // A rejected or incomplete first read never creates a durable connection. Once custody
        // confirms the same candidate bytes, the scan can be published without a second request.
        let inventory = self
            .scan(&credential, &provider_admission, None, &mut || {
                self.preparation_admission(&admission)
                    .map(|_| ())
                    .map_err(|_| SedoError::AuthorityStale)
            })
            .await?;
        let publish = Arc::clone(self);
        let connection = tauri::async_runtime::spawn_blocking(move || {
            let connection =
                publish.commit(|host| host.prepare_sedo_connection(admission, &display_label))?;
            publish_sedo_credential_guarded(&Slot(&connection), &credential, &mut || {
                publish.stored_admission(&connection).map(|_| ())
            })
            .map_err(native_error)?;
            Ok::<_, ProviderCredentialError>(connection)
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        self.commit_inventory(connection, inventory).await
    }

    pub(crate) async fn refresh(self: &Arc<Self>, id: String) -> Result<()> {
        let run = Arc::clone(self);
        let work = tauri::async_runtime::spawn_blocking(move || {
            let connection = run
                .commit(|host| host.resume_sedo_connection(host.begin_native_cloud_run()?, &id))?;
            let credential = load_sedo_credential_guarded(&Slot(&connection), &mut || {
                run.stored_admission(&connection).map(|_| ())
            })
            .map_err(native_error)?;
            match credential {
                Some(credential) => {
                    let provider_admission =
                        run.stored_admission(&connection).map_err(native_error)?;
                    Ok(Some((connection, credential, provider_admission)))
                }
                None if connection.is_prepared() => {
                    let retired = run.commit(|host| host.abandon_sedo_preparation(connection))?;
                    run.purge_and_confirm(&retired)?;
                    Ok(None)
                }
                None => Err(ProviderCredentialError::Keychain),
            }
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let (connection, credential, provider_admission) =
            work.ok_or(ProviderCredentialError::Keychain)?;
        let binding = Slot(&connection).provider_binding().map_err(native_error)?;
        let inventory = self
            .scan(
                &credential,
                &provider_admission,
                Some(&binding),
                &mut || self.stored_admission(&connection).map(|_| ()),
            )
            .await?;
        drop(credential);
        self.commit_inventory(connection, inventory).await
    }

    pub(crate) async fn revoke(self: &Arc<Self>, id: String) -> Result<()> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || run.revoke_blocking(&id))
            .await
            .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    fn revoke_blocking(&self, id: &str) -> Result<()> {
        let connection =
            self.commit(|host| host.revoke_sedo_connection(host.begin_native_cloud_run()?, id))?;
        self.purge_and_confirm(&connection)
    }

    fn purge_and_confirm(&self, connection: &DesktopSedoConnection) -> Result<()> {
        purge_sedo_credential_guarded(&Slot(connection), &mut || self.check_revoked(connection))
            .map_err(native_error)?;
        self.commit(|host| host.confirm_sedo_purge(connection))
    }

    async fn scan(
        &self,
        credential: &SedoCredential,
        admission: &ProviderAdmission,
        expected_binding: Option<&ProviderStoredCredentialBinding>,
        guard: &mut SedoGuard<'_>,
    ) -> Result<Vec<SedoListing>> {
        let client = SedoPortfolioClient::production().map_err(native_error)?;
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(SedoError::AuthorityStale),
            result = client.inventory(credential, admission, expected_binding, guard) => result,
        }
        .map_err(native_error)
    }

    async fn commit_inventory(
        self: &Arc<Self>,
        connection: DesktopSedoConnection,
        inventory: Vec<SedoListing>,
    ) -> Result<()> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            let listings: Vec<_> = inventory.into_iter().map(listing_fact).collect();
            run.commit(|host| {
                host.commit_sedo_inventory(&connection, &listings)
                    .map(|_| ())
            })
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    async fn status(&self) -> Result<DesktopSedoMarketplaceStatus> {
        let host = Arc::clone(&self.host);
        tauri::async_runtime::spawn_blocking(move || host.read_sedo_marketplace_status())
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
            if row.state == DesktopSedoConnectionState::Revoked {
                let _ = self.revoke(row.connection_id).await;
            } else if status.observe_entitled && status.observe_qualified && row.scan_pending {
                let _ = self.refresh(row.connection_id).await;
            }
        }
        // A refresh can retire a preparation when custody proves the slot absent. Reread
        // durable state so a failed purge/confirmation in that branch also keeps the gate closed.
        let current = self.status().await?;
        drop(self.hold_power().map_err(native_error)?);
        if current
            .connections
            .iter()
            .any(|row| row.state == DesktopSedoConnectionState::Revoked)
        {
            return Err(ProviderCredentialError::Keychain);
        }
        Ok(())
    }

    pub(crate) async fn listing_write_step(self: &Arc<Self>) -> Result<bool> {
        let client = SedoPortfolioClient::production().map_err(native_error)?;
        let mut driver = ProductionBatchDriver {
            run: self,
            client: &client,
            credential: None,
        };
        execute_listing_write_step(&mut driver).await
    }

    async fn load_listing_write_work(
        self: &Arc<Self>,
        queued_only: bool,
        load_credential: bool,
    ) -> Result<Option<(DesktopSedoListingWriteWork, Option<SedoCredential>)>> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            let work = run.commit(|host| {
                let admission = host.begin_native_cloud_run()?;
                if queued_only {
                    host.next_sedo_queued_listing_write_work(admission)
                } else {
                    host.next_sedo_listing_write_work(admission)
                }
            })?;
            Ok::<_, ProviderCredentialError>(work.map(|work| {
                let credential = if load_credential {
                    work.connection().and_then(|slot| {
                        load_sedo_credential_guarded(&Slot(slot), &mut || {
                            run.listing_write_read_guard(&work)
                        })
                        .ok()
                        .flatten()
                    })
                } else {
                    None
                };
                (work, credential)
            }))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    async fn commit_listing_write_preflight(
        self: &Arc<Self>,
        work: DesktopSedoListingWriteWork,
        inventory: Option<Arc<[DesktopSedoListingObservation]>>,
    ) -> Result<Option<DesktopSedoListingWriteClaim>> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            let _power = run
                .power
                .hold_write_epoch(run.epoch)
                .map_err(|_| ProviderCredentialError::Host)?;
            run.cancel
                .commit(|| {
                    run.host
                        .commit_sedo_listing_write_preflight(work, inventory.as_deref())
                })
                .ok_or(ProviderCredentialError::Host)?
                .map_err(host_error)
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    async fn settle_listing_write_work(
        self: &Arc<Self>,
        work: DesktopSedoListingWriteWork,
        outcome: SedoListingWriteReadback,
        retry: Option<u32>,
    ) -> Result<()> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            run.commit(|host| host.settle_sedo_listing_write(&work, outcome, retry))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    async fn read_listing_write_preflight_inventory(
        &self,
        client: &SedoPortfolioClient,
        work: &DesktopSedoListingWriteWork,
        credential: Option<&SedoCredential>,
    ) -> std::result::Result<Option<Vec<DesktopSedoListingObservation>>, SedoError> {
        let Some(credential) = credential else {
            return Ok(None);
        };
        let mut guard = || self.listing_write_read_guard(work);
        let rows = tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(SedoError::AuthorityStale),
            result = async {
                let slot = work.connection().ok_or(SedoError::AuthorityStale)?;
                let binding = Slot(slot).provider_binding()?;
                let admission = self.listing_write_read_admission(work)?;
                client
                    .inventory(credential, &admission, Some(&binding), &mut guard)
                    .await
            } => result,
        }?;
        Ok(Some(rows.into_iter().map(listing_observation).collect()))
    }

    async fn dispatch_listing_write_mutation(
        &self,
        client: &SedoPortfolioClient,
        claim: &DesktopSedoListingWriteClaim,
        credential: &SedoCredential,
    ) -> DispatchOutcome {
        let terms = claim.terms().clone();
        let mut guard = || self.listing_write_dispatch_guard(claim);
        // The committed claim authorizes at most one mutation request; never retry the write.
        let sent = tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(SedoError::AuthorityStale),
            result = async {
                let slot = claim.connection().ok_or(SedoError::AuthorityStale)?;
                let binding = Slot(slot).provider_binding()?;
                let admission = self.listing_write_dispatch_admission(claim)?;
                match &terms {
                    DesktopSedoListingWriteTerms::DomainInsert { .. } => {
                        let entry = to_write_entry(&terms)?;
                        client
                            .insert_domain(
                                credential,
                                &entry,
                                &admission,
                                Some(&binding),
                                &mut guard,
                            )
                            .await
                    }
                    DesktopSedoListingWriteTerms::DomainEdit { .. } => {
                        let entry = to_write_entry(&terms)?;
                        client
                            .edit_domain(
                                credential,
                                &entry,
                                &admission,
                                Some(&binding),
                                &mut guard,
                            )
                            .await
                    }
                    DesktopSedoListingWriteTerms::DomainDelete { domain } => {
                        client
                            .delete_domain(
                                credential,
                                domain,
                                &admission,
                                Some(&binding),
                                &mut guard,
                            )
                            .await
                    }
                }
            } => result,
        };
        dispatch_outcome_from_result(sent)
    }

    async fn fetch_reconciliation_inventory(
        &self,
        client: &SedoPortfolioClient,
        work: &DesktopSedoListingWriteWork,
        credential: Option<&SedoCredential>,
    ) -> std::result::Result<Vec<SedoListing>, SedoError> {
        let Some(credential) = credential else {
            return Err(SedoError::CustodyMismatch);
        };
        let mut guard = || self.listing_write_read_guard(work);
        tokio::select! {
            biased;
            _ = self.power.wait_for_epoch_change(self.epoch) => Err(SedoError::AuthorityStale),
            result = async {
                let slot = work.connection().ok_or(SedoError::AuthorityStale)?;
                let binding = Slot(slot).provider_binding()?;
                let admission = self.listing_write_read_admission(work)?;
                client
                    .inventory(credential, &admission, Some(&binding), &mut guard)
                    .await
            } => result,
        }
    }

    fn listing_write_read_admission(
        &self,
        work: &DesktopSedoListingWriteWork,
    ) -> std::result::Result<ProviderAdmission, SedoError> {
        drop(self.hold_power()?);
        let admission = self
            .host
            .recheck_sedo_listing_write_read(work)
            .map_err(|_| SedoError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(admission)
    }

    fn listing_write_read_guard(
        &self,
        work: &DesktopSedoListingWriteWork,
    ) -> std::result::Result<(), SedoError> {
        self.listing_write_read_admission(work).map(|_| ())
    }

    fn listing_write_dispatch_admission(
        &self,
        claim: &DesktopSedoListingWriteClaim,
    ) -> std::result::Result<ProviderAdmission, SedoError> {
        let check_power = || {
            self.power
                .hold_write_epoch(self.epoch)
                .map_err(|_| SedoError::AuthorityStale)
        };
        drop(check_power()?);
        let admission = self
            .cancel
            .commit(|| self.host.recheck_sedo_listing_write_dispatch(claim))
            .ok_or(SedoError::AuthorityStale)?
            .map_err(|_| SedoError::AuthorityStale)?;
        drop(check_power()?);
        if self.cancel.is_cancelled() {
            return Err(SedoError::AuthorityStale);
        }
        Ok(admission)
    }

    fn listing_write_dispatch_guard(
        &self,
        claim: &DesktopSedoListingWriteClaim,
    ) -> std::result::Result<(), SedoError> {
        self.listing_write_dispatch_admission(claim).map(|_| ())
    }
}

fn to_sedo_currency(currency: DesktopSedoCurrency) -> SedoCurrency {
    match currency {
        DesktopSedoCurrency::Eur => SedoCurrency::Eur,
        DesktopSedoCurrency::Usd => SedoCurrency::Usd,
        DesktopSedoCurrency::Gbp => SedoCurrency::Gbp,
    }
}

fn to_desktop_currency(currency: SedoCurrency) -> DesktopSedoCurrency {
    match currency {
        SedoCurrency::Eur => DesktopSedoCurrency::Eur,
        SedoCurrency::Usd => DesktopSedoCurrency::Usd,
        SedoCurrency::Gbp => DesktopSedoCurrency::Gbp,
    }
}

fn to_write_entry(
    terms: &DesktopSedoListingWriteTerms,
) -> std::result::Result<SedoWriteEntry, SedoError> {
    match terms {
        DesktopSedoListingWriteTerms::DomainInsert {
            domain,
            for_sale,
            fixed_price,
            price_cents,
            minimum_price_cents,
            currency,
            domain_language,
            ..
        } => Ok(SedoWriteEntry {
            domain: domain.clone(),
            for_sale: *for_sale,
            fixed_price: *fixed_price,
            price_cents: *price_cents,
            minimum_price_cents: *minimum_price_cents,
            currency: to_sedo_currency(*currency),
            domain_language: Some(domain_language.clone()),
        }),
        DesktopSedoListingWriteTerms::DomainEdit {
            domain,
            for_sale,
            fixed_price,
            price_cents,
            minimum_price_cents,
            currency,
            domain_language,
        } => Ok(SedoWriteEntry {
            domain: domain.clone(),
            for_sale: *for_sale,
            fixed_price: *fixed_price,
            price_cents: *price_cents,
            minimum_price_cents: *minimum_price_cents,
            currency: to_sedo_currency(*currency),
            domain_language: domain_language.clone(),
        }),
        DesktopSedoListingWriteTerms::DomainDelete { .. } => Err(SedoError::InputRejected),
    }
}

fn classify_listing_write_readback(
    terms: &DesktopSedoListingWriteTerms,
    rows: &[SedoListing],
) -> SedoListingWriteReadback {
    let found = rows.iter().find(|row| row.domain == terms.domain());
    match terms {
        DesktopSedoListingWriteTerms::DomainDelete { .. } => {
            if found.is_none() {
                SedoListingWriteReadback::Matched
            } else {
                SedoListingWriteReadback::Different
            }
        }
        DesktopSedoListingWriteTerms::DomainEdit {
            for_sale,
            fixed_price,
            price_cents,
            minimum_price_cents,
            currency,
            ..
        } => match found {
            Some(row)
                if row.for_sale == *for_sale
                    && row.fixed_price == *fixed_price
                    && row.price_cents == *price_cents
                    && row.minimum_price_cents == *minimum_price_cents
                    && row.currency == to_sedo_currency(*currency) =>
            {
                SedoListingWriteReadback::Matched
            }
            _ => SedoListingWriteReadback::Different,
        },
        DesktopSedoListingWriteTerms::DomainInsert {
            for_sale,
            fixed_price,
            price_cents,
            minimum_price_cents,
            currency,
            ..
        } => match found {
            None => SedoListingWriteReadback::PendingReview,
            Some(row)
                if row.for_sale == *for_sale
                    && row.fixed_price == *fixed_price
                    && row.price_cents == *price_cents
                    && row.minimum_price_cents == *minimum_price_cents
                    && row.currency == to_sedo_currency(*currency) =>
            {
                SedoListingWriteReadback::Matched
            }
            Some(_) => SedoListingWriteReadback::Different,
        },
    }
}

fn listing_observation(row: SedoListing) -> DesktopSedoListingObservation {
    DesktopSedoListingObservation {
        domain: row.domain,
        for_sale: row.for_sale,
        fixed_price: row.fixed_price,
        price_cents: row.price_cents,
        minimum_price_cents: row.minimum_price_cents,
        currency: to_desktop_currency(row.currency),
    }
}

fn listing_fact(row: SedoListing) -> DesktopSedoMarketplaceListingFact {
    DesktopSedoMarketplaceListingFact {
        domain: row.domain,
        for_sale: row.for_sale,
        fixed_price: row.fixed_price,
        price_cents: row.price_cents,
        currency: to_desktop_currency(row.currency),
    }
}
fn host_error(error: DesktopLocalHostError) -> ProviderCredentialError {
    if error == DesktopLocalHostError::CapabilityUnqualified {
        ProviderCredentialError::Unqualified
    } else {
        ProviderCredentialError::Host
    }
}

const fn native_error(error: SedoError) -> ProviderCredentialError {
    match error {
        SedoError::AuthorityStale => ProviderCredentialError::Host,
        SedoError::CaptureCancelled | SedoError::InputRejected => ProviderCredentialError::Capture,
        SedoError::CustodyUnavailable
        | SedoError::CustodyMismatch
        | SedoError::CustodyOutcomeUnknown => ProviderCredentialError::Keychain,
        SedoError::AuthenticationRequired | SedoError::Forbidden => {
            ProviderCredentialError::CredentialRejected
        }
        SedoError::RateLimited => ProviderCredentialError::ProviderRetryLater,
        SedoError::Unavailable => ProviderCredentialError::ProviderUnreachable,
        SedoError::ProviderFault | SedoError::ListingRejected | SedoError::ProtocolRejected => {
            ProviderCredentialError::ProviderResponseRejected
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(domain: &str, price_cents: Option<u64>, currency: SedoCurrency) -> SedoListing {
        SedoListing {
            domain: domain.to_owned(),
            for_sale: true,
            fixed_price: price_cents.is_some(),
            price_cents,
            minimum_price_cents: Some(5_000),
            currency,
        }
    }

    #[test]
    fn readback_classification_distinguishes_insert_edit_and_delete() {
        let insert_terms = DesktopSedoListingWriteTerms::DomainInsert {
            domain: "new.test".to_owned(),
            for_sale: true,
            fixed_price: true,
            price_cents: Some(15_000),
            minimum_price_cents: Some(5_000),
            currency: DesktopSedoCurrency::Eur,
            domain_language: "en".to_owned(),
            parking_disclosure_acknowledged: true,
        };
        assert_eq!(
            classify_listing_write_readback(&insert_terms, &[]),
            SedoListingWriteReadback::PendingReview
        );
        assert_eq!(
            classify_listing_write_readback(
                &insert_terms,
                &[row("new.test", Some(15_000), SedoCurrency::Eur)],
            ),
            SedoListingWriteReadback::Matched
        );
        assert_eq!(
            classify_listing_write_readback(
                &insert_terms,
                &[row("new.test", Some(15_000), SedoCurrency::Usd)],
            ),
            SedoListingWriteReadback::Different
        );

        let edit_terms = DesktopSedoListingWriteTerms::DomainEdit {
            domain: "edit.test".to_owned(),
            for_sale: true,
            fixed_price: true,
            price_cents: Some(25_000),
            minimum_price_cents: Some(5_000),
            currency: DesktopSedoCurrency::Gbp,
            domain_language: None,
        };
        assert_eq!(
            classify_listing_write_readback(&edit_terms, &[]),
            SedoListingWriteReadback::Different
        );
        assert_eq!(
            classify_listing_write_readback(
                &edit_terms,
                &[row("edit.test", Some(25_000), SedoCurrency::Gbp)],
            ),
            SedoListingWriteReadback::Matched
        );

        let delete_terms = DesktopSedoListingWriteTerms::DomainDelete {
            domain: "gone.test".to_owned(),
        };
        assert_eq!(
            classify_listing_write_readback(&delete_terms, &[]),
            SedoListingWriteReadback::Matched
        );
        assert_eq!(
            classify_listing_write_readback(
                &delete_terms,
                &[row("gone.test", Some(25_000), SedoCurrency::Usd)],
            ),
            SedoListingWriteReadback::Different
        );
    }

    #[test]
    fn dispatch_outcome_isolates_synchronous_business_rejections() {
        assert_eq!(
            dispatch_outcome_from_result(Ok(())),
            DispatchOutcome::ProceedToReconcile
        );
        assert_eq!(
            dispatch_outcome_from_result(Err(SedoError::ListingRejected)),
            DispatchOutcome::ProviderRejected
        );
        assert_eq!(
            dispatch_outcome_from_result(Err(SedoError::AuthorityStale)),
            DispatchOutcome::Stale
        );
        for uncertain in [
            SedoError::Unavailable,
            SedoError::RateLimited,
            SedoError::ProtocolRejected,
            SedoError::ProviderFault,
            SedoError::AuthenticationRequired,
            SedoError::Forbidden,
        ] {
            assert_eq!(
                dispatch_outcome_from_result(Err(uncertain)),
                DispatchOutcome::ProceedToReconcile
            );
        }
    }

    #[derive(Clone)]
    struct MockWork {
        domain: String,
        slot: String,
        reconcile_only: bool,
        outcome: SedoListingWriteReadback,
    }

    struct MockDriver {
        items: std::collections::VecDeque<MockWork>,
        reject_domains: std::collections::HashSet<String>,
        preflight_scans: usize,
        reconcile_scans: usize,
        dispatched: Vec<String>,
        settled: Vec<(String, SedoListingWriteReadback)>,
    }

    impl MockDriver {
        fn new(items: Vec<MockWork>) -> Self {
            Self {
                items: items.into(),
                reject_domains: std::collections::HashSet::new(),
                preflight_scans: 0,
                reconcile_scans: 0,
                dispatched: Vec::new(),
                settled: Vec::new(),
            }
        }
    }

    impl SedoBatchDriver for MockDriver {
        type Work = MockWork;
        type Claim = MockWork;

        fn work_domain(work: &Self::Work) -> &str {
            &work.domain
        }
        fn work_slot(work: &Self::Work) -> Option<(String, String)> {
            Some((work.slot.clone(), "inc-1".to_owned()))
        }
        fn work_reconcile_only(work: &Self::Work) -> bool {
            work.reconcile_only
        }
        fn load_work(
            &mut self,
            queued_only: bool,
        ) -> impl Future<Output = Result<Option<Self::Work>>> {
            let result = if queued_only {
                let Some(pos) = self.items.iter().position(|w| !w.reconcile_only) else {
                    return std::future::ready(Ok(None));
                };
                Ok(self.items.remove(pos))
            } else {
                Ok(self.items.pop_front())
            };
            std::future::ready(result)
        }
        fn fetch_preflight(
            &mut self,
            _work: &Self::Work,
        ) -> impl Future<
            Output = std::result::Result<Option<Arc<[DesktopSedoListingObservation]>>, SedoError>,
        > {
            self.preflight_scans += 1;
            std::future::ready(Ok(Some(Arc::from(Vec::new()))))
        }
        fn commit_preflight(
            &mut self,
            work: Self::Work,
            _inventory: Option<Arc<[DesktopSedoListingObservation]>>,
        ) -> impl Future<Output = Result<Option<Self::Claim>>> {
            std::future::ready(Ok(Some(work)))
        }
        fn dispatch(&mut self, claim: &Self::Claim) -> impl Future<Output = DispatchOutcome> {
            self.dispatched.push(claim.domain.clone());
            std::future::ready(if self.reject_domains.contains(&claim.domain) {
                DispatchOutcome::ProviderRejected
            } else {
                DispatchOutcome::ProceedToReconcile
            })
        }
        fn claim_into_work(&mut self, claim: Self::Claim) -> Self::Work {
            claim
        }
        fn fetch_reconcile(
            &mut self,
            _work: &Self::Work,
        ) -> impl Future<Output = std::result::Result<Vec<SedoListing>, SedoError>> {
            self.reconcile_scans += 1;
            std::future::ready(Ok(Vec::new()))
        }
        fn admit_read(&self, _work: &Self::Work) -> bool {
            true
        }
        fn classify(
            &self,
            work: &Self::Work,
            _rows: Option<&[SedoListing]>,
        ) -> SedoListingWriteReadback {
            work.outcome
        }
        fn settle(
            &mut self,
            work: Self::Work,
            outcome: SedoListingWriteReadback,
            _retry: Option<u32>,
        ) -> impl Future<Output = Result<()>> {
            self.settled.push((work.domain, outcome));
            std::future::ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn shares_inventory_snapshots_and_skips_reconcile_scan_on_rejection() {
        let queued = (1..=5)
            .map(|idx| MockWork {
                domain: format!("q{idx}.test"),
                slot: "slot-a".to_owned(),
                reconcile_only: false,
                outcome: SedoListingWriteReadback::PendingReview,
            })
            .collect();
        let mut dispatch_driver = MockDriver::new(queued);
        assert!(
            execute_listing_write_step(&mut dispatch_driver)
                .await
                .unwrap()
        );
        assert_eq!(dispatch_driver.preflight_scans, 1);
        assert_eq!(dispatch_driver.reconcile_scans, 1);
        assert_eq!(dispatch_driver.dispatched.len(), 5);
        assert_eq!(dispatch_driver.settled.len(), 5);

        let waiting = (1..=5)
            .map(|idx| MockWork {
                domain: format!("w{idx}.test"),
                slot: "slot-a".to_owned(),
                reconcile_only: true,
                outcome: SedoListingWriteReadback::PendingReview,
            })
            .collect();
        let mut reconcile_driver = MockDriver::new(waiting);
        assert!(
            execute_listing_write_step(&mut reconcile_driver)
                .await
                .unwrap()
        );
        assert_eq!(reconcile_driver.preflight_scans, 0);
        assert_eq!(reconcile_driver.reconcile_scans, 1);
        assert_eq!(reconcile_driver.settled.len(), 5);

        let mut rejected_driver = MockDriver::new(vec![MockWork {
            domain: "rej.test".to_owned(),
            slot: "slot-a".to_owned(),
            reconcile_only: false,
            outcome: SedoListingWriteReadback::PendingReview,
        }]);
        rejected_driver.reject_domains.insert("rej.test".to_owned());
        assert!(
            execute_listing_write_step(&mut rejected_driver)
                .await
                .unwrap()
        );
        assert_eq!(rejected_driver.preflight_scans, 1);
        assert_eq!(rejected_driver.reconcile_scans, 0);
        assert_eq!(
            rejected_driver.settled,
            vec![("rej.test".to_owned(), SedoListingWriteReadback::Rejected)]
        );
    }
}
