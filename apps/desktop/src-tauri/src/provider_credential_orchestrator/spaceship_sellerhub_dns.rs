//! Native `SellerHub` verification with one independently claimed Cloudflare TXT publication.
use super::{
    Arc, ProviderCredentialError, Result, Run, Slot, SpaceshipClient, SpaceshipError, host_error,
    load_spaceship_credential_guarded, native_error,
};
use crate::provider_credential_orchestrator::cloudflare::ForwardedObservationPlan;
use gooddealer_local_storage::{
    DesktopSellerHubDnsWork, PreparedCloudflareObservation, SellerHubDnsObservation,
    SellerHubDnsPreview, SellerHubDnsRecord, SellerHubDnsRequest,
};
use gooddealer_secure_host_core::{
    CloudflareProviderClient, CloudflareProviderError, CloudflareVerificationDelegation,
    CloudflareVerificationTxt, CloudflareVerificationTxtPresence, SpaceshipCredential,
    SpaceshipSellerHubTxtOption,
};

struct VerificationOption {
    records: Vec<(SellerHubDnsRecord, CloudflareVerificationTxt)>,
}

impl VerificationOption {
    fn from_provider(zone: &str, option: &SpaceshipSellerHubTxtOption) -> Option<Self> {
        let mut records = Vec::new();
        for item in option.records() {
            let txt =
                CloudflareVerificationTxt::new(zone, item.relative_name(), item.value()).ok()?;
            let digest: String =
                txt.plan_digest()
                    .iter()
                    .fold(String::with_capacity(64), |mut output, byte| {
                        use std::fmt::Write as _;
                        write!(&mut output, "{byte:02x}").expect("writing into String");
                        output
                    });
            records.push((
                SellerHubDnsRecord {
                    owner: txt.owner_name().to_owned(),
                    digest,
                },
                txt,
            ));
        }
        records
            .sort_unstable_by(|(a, _), (b, _)| (&a.owner, &a.digest).cmp(&(&b.owner, &b.digest)));
        Some(Self { records })
    }

    fn matching(self, work: &DesktopSellerHubDnsWork) -> Option<CloudflareVerificationTxt> {
        if !self
            .records
            .iter()
            .map(|(record, _)| record)
            .eq(work.approved_records().iter())
        {
            return None;
        }
        self.records
            .into_iter()
            .find_map(|(entry, txt)| (entry == *work.record()).then_some(txt))
    }
}

impl Run {
    pub(crate) async fn sellerhub_dns_preview(
        self: &Arc<Self>,
        request: SellerHubDnsRequest,
    ) -> Result<SellerHubDnsPreview> {
        if request.schema_version != 1 {
            return Err(ProviderCredentialError::Host);
        }
        let run = Arc::clone(self);
        let (target, credential) = tauri::async_runtime::spawn_blocking(move || {
            let target = run.commit(|host| {
                host.prepare_sellerhub_dns_target(
                    host.begin_native_cloud_run()?,
                    &request.parent_plan_id,
                    &request.domain,
                )
            })?;
            let credential =
                load_spaceship_credential_guarded(&Slot(target.sellerhub()), &mut || {
                    run.check_dns_marketplace(|| run.host.recheck_sellerhub_dns_target(&target))
                })
                .map_err(native_error)?
                .ok_or(ProviderCredentialError::Unavailable)?;
            Ok::<_, ProviderCredentialError>((target, credential))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let client = SpaceshipClient::production().map_err(native_error)?;
        let mut guard =
            || self.check_dns_marketplace(|| self.host.recheck_sellerhub_dns_target(&target));
        let options = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(SpaceshipError::AuthorityStale),
            options=client.read_sellerhub_txt_verification_options(&credential,&mut guard)=>options,
        }
        .map_err(native_error)?;
        let complete = options
            .iter()
            .find_map(|option| VerificationOption::from_provider(target.domain(), option))
            .ok_or(ProviderCredentialError::Unavailable)?;
        let records = complete
            .records
            .into_iter()
            .map(|(record, _)| record)
            .collect::<Vec<_>>();
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            run.commit(|host| host.preview_sellerhub_dns(&target, &records))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)?
    }

    pub(crate) async fn sellerhub_dns_step(self: &Arc<Self>) -> Result<bool> {
        let run = Arc::clone(self);
        let pending = tauri::async_runtime::spawn_blocking(move || {
            if run.commit(|host| {
                host.close_stale_sellerhub_dns_scope(&host.begin_native_cloud_run()?)
            })? {
                return Ok((true, None));
            }
            let Some(work) =
                run.commit(|host| host.next_sellerhub_dns_work(host.begin_native_cloud_run()?))?
            else {
                return Ok((false, None));
            };
            let credential = work.sellerhub().and_then(|connection| {
                load_spaceship_credential_guarded(&Slot(connection), &mut || {
                    run.check_dns_marketplace(|| run.host.recheck_sellerhub_dns_work(&work))
                })
                .ok()
                .flatten()
            });
            let prepared = run.commit(|host| {
                host.prepare_sellerhub_dns_observation(host.begin_native_cloud_run()?, &work)
            })?;
            Ok::<_, ProviderCredentialError>((false, Some((work, credential, prepared))))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let (closed, pending) = pending;
        let Some((work, credential, prepared)) = pending else {
            return Ok(closed);
        };
        if work.reconciliation_only() {
            return self.reconcile_dns(work, prepared).await;
        }
        let Some(credential) = credential else {
            return self
                .settle_dns(work, SellerHubDnsObservation::Unavailable)
                .await;
        };
        self.preflight_and_send_dns(work, &credential, prepared)
            .await
    }

    async fn preflight_and_send_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        credential: &SpaceshipCredential,
        prepared: PreparedCloudflareObservation,
    ) -> Result<bool> {
        let client = SpaceshipClient::production().map_err(native_error)?;
        let mut guard =
            || self.check_dns_marketplace(|| self.host.recheck_sellerhub_dns_work(&work));
        let options = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(SpaceshipError::AuthorityStale),
            options=client.read_sellerhub_txt_verification_options(credential,&mut guard)=>options,
        };
        let options = match options {
            Ok(options) => options,
            Err(SpaceshipError::AuthorityStale) => return Ok(false),
            Err(_) => {
                return self
                    .settle_dns(work, SellerHubDnsObservation::Unavailable)
                    .await;
            }
        };
        let txt = options
            .iter()
            .filter_map(|option| VerificationOption::from_provider(work.domain(), option))
            .find_map(|option| option.matching(&work));
        let Some(txt) = txt else {
            return self
                .settle_dns(work, SellerHubDnsObservation::OptionsChanged)
                .await;
        };

        let cf_plan = ForwardedObservationPlan(&prepared);
        let mut provider = CloudflareProviderClient::production();
        let mut read_guard = || {
            self.check_dns_provider(|| {
                self.host.recheck_sellerhub_dns_work(&work)?;
                self.host.recheck_cloudflare_observation(&prepared)
            })
        };
        let observed = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            result=async {
                let delegation=CloudflareVerificationDelegation::observe_guarded(work.domain(),&mut read_guard).await?;
                let read=provider.read_verification_txt_guarded(&cf_plan,&txt,&delegation,&mut read_guard).await?;
                Ok((read,delegation))
            }=>result,
        };
        let delegation = match observed {
            Ok((CloudflareVerificationTxtPresence::Present, _)) => {
                return self
                    .settle_dns(work, SellerHubDnsObservation::Present)
                    .await;
            }
            Ok((CloudflareVerificationTxtPresence::DelegationMismatch, _)) => {
                return self
                    .settle_dns(work, SellerHubDnsObservation::DelegationMismatch)
                    .await;
            }
            Ok((CloudflareVerificationTxtPresence::Absent, delegation)) => delegation,
            Err(CloudflareProviderError::AuthorityStale) => return Ok(false),
            Err(_) => {
                return self
                    .settle_dns(work, SellerHubDnsObservation::Unavailable)
                    .await;
            }
        };
        // The TXT list can run across several pages. Refresh the public NS observation before
        // claiming so a change during that read can't authorize a dispatch.
        let current = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            current=CloudflareVerificationDelegation::observe_guarded(work.domain(),&mut read_guard)=>current,
        };
        match current {
            Ok(current) if current == delegation => {
                self.send_dns(work, prepared, &txt, &current).await
            }
            Ok(_) => {
                self.settle_dns(work, SellerHubDnsObservation::DelegationMismatch)
                    .await
            }
            Err(CloudflareProviderError::AuthorityStale) => Ok(false),
            Err(_) => {
                self.settle_dns(work, SellerHubDnsObservation::Unavailable)
                    .await
            }
        }
    }

    async fn send_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        prepared: PreparedCloudflareObservation,
        txt: &CloudflareVerificationTxt,
        delegation: &CloudflareVerificationDelegation,
    ) -> Result<bool> {
        let cf_plan = ForwardedObservationPlan(&prepared);
        let mut provider = CloudflareProviderClient::production();
        let run = Arc::clone(self);
        let claim = tauri::async_runtime::spawn_blocking(move || {
            let _power = run
                .power
                .hold_write_epoch(run.epoch)
                .map_err(|_| ProviderCredentialError::Host)?;
            run.cancel
                .commit(|| run.host.claim_sellerhub_dns(work))
                .ok_or(ProviderCredentialError::Host)?
                .map_err(host_error)
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;

        let mut dispatch_guard = || {
            drop(
                self.power
                    .hold_write_epoch(self.epoch)
                    .map_err(|_| CloudflareProviderError::AuthorityStale)?,
            );
            self.check_dns_provider(|| {
                self.host.recheck_sellerhub_dns_dispatch(&claim)?;
                self.host.recheck_cloudflare_observation(&prepared)
            })
        };
        // A possible dispatch leaves the durable claim in place for a separate read turn.
        let _ = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            result=provider.add_verification_txt_guarded(&cf_plan,txt,delegation,&mut dispatch_guard)=>result,
        };
        Ok(true)
    }

    async fn reconcile_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        prepared: PreparedCloudflareObservation,
    ) -> Result<bool> {
        let cf_plan = ForwardedObservationPlan(&prepared);
        let mut provider = CloudflareProviderClient::production();
        let mut guard = || {
            self.check_dns_provider(|| {
                self.host.recheck_sellerhub_dns_work(&work)?;
                self.host.recheck_cloudflare_observation(&prepared)
            })
        };
        let check = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            result=async {
                let delegation=CloudflareVerificationDelegation::observe_guarded(work.domain(),&mut guard).await?;
                provider.read_verification_digest_guarded(
                    &cf_plan,work.domain(),&work.record().owner,&work.record().digest,&delegation,&mut guard,
                ).await
            }=>result,
        };
        let outcome = match check {
            Ok(CloudflareVerificationTxtPresence::Present) => SellerHubDnsObservation::Present,
            Ok(CloudflareVerificationTxtPresence::Absent) => SellerHubDnsObservation::Missing,
            Ok(CloudflareVerificationTxtPresence::DelegationMismatch) => {
                SellerHubDnsObservation::DelegationMismatch
            }
            Err(CloudflareProviderError::AuthorityStale) => return Ok(false),
            Err(_) => SellerHubDnsObservation::Unavailable,
        };
        self.settle_dns(work, outcome).await
    }

    async fn settle_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        observation: SellerHubDnsObservation,
    ) -> Result<bool> {
        let run = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            run.commit(|host| host.settle_sellerhub_dns(&work, observation))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        Ok(true)
    }

    fn check_dns_marketplace(
        &self,
        validate: impl FnOnce() -> std::result::Result<
            (),
            gooddealer_local_storage::DesktopLocalHostError,
        >,
    ) -> std::result::Result<(), SpaceshipError> {
        drop(self.hold_power()?);
        validate().map_err(|_| SpaceshipError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(())
    }

    fn check_dns_provider(
        &self,
        validate: impl FnOnce() -> std::result::Result<
            (),
            gooddealer_local_storage::DesktopLocalHostError,
        >,
    ) -> std::result::Result<(), CloudflareProviderError> {
        self.check_dns_marketplace(validate)
            .map_err(|_| CloudflareProviderError::AuthorityStale)
    }
}
