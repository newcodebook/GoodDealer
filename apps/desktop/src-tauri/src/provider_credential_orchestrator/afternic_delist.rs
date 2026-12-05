//! Afternic's single-item runner. The Host owns durable plans, claims, retries and results.
use super::{
    ProviderCredentialError,
    afternic::{ConnectionPlan, observation},
};
use crate::native_cloud_runtime::NativeCloudCancelFence;
use gooddealer_local_storage::{
    DesktopAfternicDelistClaim, DesktopAfternicDelistWork, DesktopAfternicDelistWorkKind,
    DesktopAfternicListingObservation, DesktopLocalHost, ProviderAdmission,
};
use gooddealer_secure_host_core::{
    AfternicCredential, AfternicError, AfternicListingIntent, AfternicProviderClient,
    NativePowerGate, load_afternic_credential_guarded,
};
use std::sync::Arc;

type Result<T> = std::result::Result<T, ProviderCredentialError>;

struct Run {
    host: Arc<DesktopLocalHost>,
    cancel: Arc<NativeCloudCancelFence>,
    power: NativePowerGate,
    epoch: u64,
}
impl Run {
    fn power_guard(
        &self,
        write: bool,
    ) -> std::result::Result<gooddealer_secure_host_core::NativePowerCommitGuard<'_>, AfternicError>
    {
        hold_current_power(&self.power, &self.cancel, self.epoch, write)
    }
    fn work_admission(
        &self,
        work: &DesktopAfternicDelistWork,
    ) -> std::result::Result<ProviderAdmission, AfternicError> {
        recheck_with_power(
            &self.power,
            &self.cancel,
            self.epoch,
            matches!(work.kind(), DesktopAfternicDelistWorkKind::Preflight),
            || self.host.recheck_afternic_delist_work(work),
        )
    }
    fn work_guard(
        &self,
        work: &DesktopAfternicDelistWork,
    ) -> std::result::Result<(), AfternicError> {
        self.work_admission(work).map(|_| ())
    }
    fn claim_admission(
        &self,
        claim: &DesktopAfternicDelistClaim,
    ) -> std::result::Result<ProviderAdmission, AfternicError> {
        recheck_with_power(&self.power, &self.cancel, self.epoch, true, || {
            self.host.recheck_afternic_delist_claim(claim)
        })
    }
    fn claim_guard(
        &self,
        claim: &DesktopAfternicDelistClaim,
    ) -> std::result::Result<(), AfternicError> {
        self.claim_admission(claim).map(|_| ())
    }
}
fn hold_current_power<'a>(
    power: &'a NativePowerGate,
    cancel: &NativeCloudCancelFence,
    epoch: u64,
    write: bool,
) -> std::result::Result<gooddealer_secure_host_core::NativePowerCommitGuard<'a>, AfternicError> {
    let guard = if write {
        power.hold_write_epoch(epoch)
    } else {
        power.hold_reconciliation_epoch(epoch)
    }
    .map_err(|_| AfternicError::AuthorityStale)?;
    // Cancellation is checked after the potentially contended power lock, in power -> cancel order.
    if cancel.is_cancelled() {
        return Err(AfternicError::AuthorityStale);
    }
    Ok(guard)
}
fn recheck_with_power<T>(
    power: &NativePowerGate,
    cancel: &NativeCloudCancelFence,
    epoch: u64,
    write: bool,
    host_recheck: impl FnOnce() -> std::result::Result<
        T,
        gooddealer_local_storage::DesktopLocalHostError,
    >,
) -> std::result::Result<T, AfternicError> {
    drop(hold_current_power(power, cancel, epoch, write)?);
    let value = host_recheck().map_err(|_| AfternicError::AuthorityStale)?;
    // The Host can wait for publication/SQLite locks. A pause or cancellation during that wait
    // must be seen by the last transport guard before it starts another request.
    drop(hold_current_power(power, cancel, epoch, write)?);
    Ok(value)
}

/// True wakes this same Provider lane for another due item. No second runner or write retry exists.
pub(crate) async fn step(
    host: Arc<DesktopLocalHost>,
    cancel: Arc<NativeCloudCancelFence>,
    power: NativePowerGate,
) -> Result<bool> {
    let epoch = power.snapshot().epoch;
    let run = Arc::new(Run {
        host,
        cancel,
        power,
        epoch,
    });
    let prepare = Arc::clone(&run);
    let work = tauri::async_runtime::spawn_blocking(move || {
        let _power_commit = prepare
            .power_guard(false)
            .map_err(|_| ProviderCredentialError::Host)?;
        prepare
            .cancel
            .commit(|| {
                let admission = prepare.host.begin_native_cloud_run()?;
                prepare.host.next_afternic_delist_work(admission)
            })
            .ok_or(ProviderCredentialError::Host)?
            .map_err(|_| ProviderCredentialError::Host)
    })
    .await
    .map_err(|_| ProviderCredentialError::Unavailable)??;
    let Some(work) = work else {
        return Ok(false);
    };
    if matches!(work.kind(), DesktopAfternicDelistWorkKind::Preflight)
        && run.power_guard(true).is_err()
    {
        // Monitoring failure forbids a new claim but leaves already-dispatched reconciliation usable.
        return Ok(false);
    }
    let load = Arc::clone(&run);
    let (work, credential) = tauri::async_runtime::spawn_blocking(move || {
        let credential =
            load_afternic_credential_guarded(&ConnectionPlan(work.connection()), &mut || {
                load.work_guard(&work)
            });
        (work, credential)
    })
    .await
    .map_err(|_| ProviderCredentialError::Unavailable)?;
    let credential = match credential {
        Ok(value) => value,
        Err(error) => {
            credential_failure(run, work, error).await?;
            return Ok(true);
        }
    };
    let mut provider =
        AfternicProviderClient::production().map_err(|_| ProviderCredentialError::Unavailable)?;
    if matches!(work.kind(), DesktopAfternicDelistWorkKind::Reconcile) {
        reconcile(run, work, &mut provider, &credential).await?;
    } else {
        preflight_and_remove(run, work, &mut provider, &credential).await?;
    }
    Ok(true)
}

const fn requires_credential_remediation(error: AfternicError) -> bool {
    matches!(error, AfternicError::CustodyMismatch)
}
async fn credential_failure(
    run: Arc<Run>,
    work: DesktopAfternicDelistWork,
    error: AfternicError,
) -> Result<()> {
    if !requires_credential_remediation(error) {
        return defer(run, work, error).await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _power_commit = run
            .power_guard(false)
            .map_err(|_| ProviderCredentialError::Host)?;
        // A missing/malformed exact slot is never recaptured or substituted. Keep dispatched
        // uncertainty; subsequent Host maintenance records the connection conflict separately.
        run.cancel
            .commit(|| run.host.mark_afternic_remediation(work.connection()))
            .ok_or(ProviderCredentialError::Host)?
            .map_err(|_| ProviderCredentialError::Host)
    })
    .await
    .map_err(|_| ProviderCredentialError::Unavailable)?
}

async fn preflight_and_remove(
    run: Arc<Run>,
    work: DesktopAfternicDelistWork,
    provider: &mut AfternicProviderClient,
    credential: &AfternicCredential,
) -> Result<()> {
    let observed = match exact_get(&run, &work, provider, credential).await {
        Ok(value) => value,
        Err(error) => return defer(run, work, error).await,
    };
    let claim_run = Arc::clone(&run);
    let claim = tauri::async_runtime::spawn_blocking(move || {
        let _power_commit = claim_run
            .power_guard(true)
            .map_err(|_| ProviderCredentialError::Host)?;
        claim_run
            .cancel
            .commit(|| claim_run.host.claim_afternic_delist(work, observed))
            .ok_or(ProviderCredentialError::Host)?
            .map_err(|_| ProviderCredentialError::Host)
    })
    .await
    .map_err(|_| ProviderCredentialError::Unavailable)??;
    let Some(claim) = claim else {
        return Ok(());
    };
    let intent = AfternicListingIntent::Remove {
        domain: claim.domain().to_owned(),
    };
    let mut guard = || run.claim_guard(&claim);
    // A power event may drop this HTTP future. The durable claim survives for GET on resume.
    let outcome = tokio::select! {
        biased;
        _ = run.power.wait_for_epoch_change(run.epoch) => Err(AfternicError::AuthorityStale),
        result = async {
            let binding = ConnectionPlan(claim.connection()).stored_binding()?;
            let admission = run.claim_admission(&claim)?;
            provider.execute(credential, &intent, &admission, Some(&binding), &mut guard).await
        } => result,
    };
    let work = claim.into_reconciliation();
    if let Err(error @ AfternicError::RateLimited { .. }) = outcome {
        return defer(run, work, error).await;
    }
    reconcile(run, work, provider, credential).await
}

async fn exact_get(
    run: &Run,
    work: &DesktopAfternicDelistWork,
    provider: &mut AfternicProviderClient,
    credential: &AfternicCredential,
) -> std::result::Result<Option<DesktopAfternicListingObservation>, AfternicError> {
    let domains = [work.domain().to_owned()];
    let binding = ConnectionPlan(work.connection()).stored_binding()?;
    let admission = run.work_admission(work)?;
    let mut guard = || run.work_guard(work);
    let mut result = tokio::select! {
        biased;
        _ = run.power.wait_for_epoch_change(run.epoch) => return Err(AfternicError::AuthorityStale),
        result = provider.observe(credential, &domains, &admission, Some(&binding), &mut guard) => result?,
    };
    if result.len() != 1 {
        return Err(AfternicError::ProtocolRejected);
    }
    let row = result.remove(0);
    if row.domain != work.domain() {
        return Err(AfternicError::ProtocolRejected);
    }
    Ok(row.listing.map(observation))
}

async fn reconcile(
    run: Arc<Run>,
    work: DesktopAfternicDelistWork,
    provider: &mut AfternicProviderClient,
    credential: &AfternicCredential,
) -> Result<()> {
    let observed = match exact_get(&run, &work, provider, credential).await {
        Ok(value) => value,
        Err(error) => return defer(run, work, error).await,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _power_commit = run
            .power_guard(false)
            .map_err(|_| ProviderCredentialError::Host)?;
        run.cancel
            .commit(|| run.host.reconcile_afternic_delist(&work, observed))
            .ok_or(ProviderCredentialError::Host)?
            .map_err(|_| ProviderCredentialError::Host)
    })
    .await
    .map_err(|_| ProviderCredentialError::Unavailable)?
}
async fn defer(run: Arc<Run>, work: DesktopAfternicDelistWork, error: AfternicError) -> Result<()> {
    let retry = if let AfternicError::RateLimited {
        retry_after_seconds,
    } = error
    {
        Some(retry_after_seconds)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _power_commit = run
            .power_guard(false)
            .map_err(|_| ProviderCredentialError::Host)?;
        run.cancel
            .commit(|| run.host.defer_afternic_delist_read(&work, retry))
            .ok_or(ProviderCredentialError::Host)?
            .map_err(|_| ProviderCredentialError::Host)
    })
    .await
    .map_err(|_| ProviderCredentialError::Unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_or_malformed_slot_requires_remediation_but_locked_custody_remains_retryable() {
        assert!(requires_credential_remediation(
            AfternicError::CustodyMismatch
        ));
        for transient in [
            AfternicError::CustodyUnavailable,
            AfternicError::AuthorityStale,
            AfternicError::OutcomeUnknown,
            AfternicError::Retryable,
        ] {
            assert!(!requires_credential_remediation(transient));
        }
    }

    #[test]
    fn power_change_during_host_recheck_cannot_reach_network() {
        let mut monitor = gooddealer_secure_host_core::NativePowerMonitor::start();
        let power = monitor.gate();
        let cancel = NativeCloudCancelFence::default();
        let epoch = power.snapshot().epoch;
        assert!(recheck_with_power(&power, &cancel, epoch, false, || Ok(())).is_ok());
        assert_eq!(
            recheck_with_power(&power, &cancel, epoch, false, || {
                monitor.stop();
                Ok(())
            }),
            Err(AfternicError::AuthorityStale)
        );
    }
    #[test]
    fn cancellation_during_host_recheck_cannot_reach_network() {
        let monitor = gooddealer_secure_host_core::NativePowerMonitor::start();
        let power = monitor.gate();
        let cancel = NativeCloudCancelFence::default();
        assert_eq!(
            recheck_with_power(&power, &cancel, power.snapshot().epoch, false, || {
                cancel.cancel();
                Ok(())
            }),
            Err(AfternicError::AuthorityStale)
        );
    }
}
