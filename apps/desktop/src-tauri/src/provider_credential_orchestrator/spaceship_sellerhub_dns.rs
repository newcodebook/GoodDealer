//! Native `SellerHub` verification with one independently claimed Cloudflare TXT publication.
use super::{
    Arc, ProviderCredentialError, Result, Run, Slot, SpaceshipClient, SpaceshipError, host_error,
    load_spaceship_credential_guarded, native_error,
};
use crate::provider_credential_orchestrator::{
    cloudflare::ForwardedObservationPlan,
    cloudflare_registrar_account::Slot as CloudflareAccountSlot,
};
use gooddealer_local_storage::{
    DesktopSellerHubDnsSlot, DesktopSellerHubDnsWork, ProviderAdmission,
    ProviderStoredCredentialBinding, SellerHubDnsObservation, SellerHubDnsPreview,
    SellerHubDnsRecord, SellerHubDnsRequest,
};
use gooddealer_secure_host_core::{
    CloudflareProviderClient, CloudflareProviderError, CloudflareRegistrarCredential,
    CloudflareRegistrarCredentialError, CloudflareVerificationDelegation,
    CloudflareVerificationTxt, CloudflareVerificationTxtPresence, SpaceshipCredential,
    SpaceshipSellerHubTxtOption, load_cloudflare_registrar_credential,
};

enum TxtReadOutcome {
    Matched(CloudflareVerificationTxt),
    OptionsChanged,
    Unavailable,
    AuthorityStale,
}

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
                        .map(|_| ())
                })
                .map_err(native_error)?
                .ok_or(ProviderCredentialError::Unavailable)?;
            Ok::<_, ProviderCredentialError>((target, credential))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let client = SpaceshipClient::production().map_err(native_error)?;
        let binding = Slot(target.sellerhub())
            .stored_binding()
            .map_err(native_error)?;
        let mut guard = || {
            self.check_dns_marketplace(|| self.host.recheck_sellerhub_dns_target(&target))
                .map(|_| ())
        };
        let options = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(SpaceshipError::AuthorityStale),
            options=async {
                let admission = self.check_dns_marketplace(|| self.host.recheck_sellerhub_dns_target(&target))?;
                client.read_sellerhub_txt_verification_options(&credential,&admission,Some(&binding),&mut guard).await
            }=>options,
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
                        .map(|_| ())
                })
                .ok()
                .flatten()
            });
            let prepared = run.commit(|host| {
                host.prepare_sellerhub_dns_observation(host.begin_native_cloud_run()?, &work)
            })?;
            let cf_credential = run.load_account_dns_credential(&work, &prepared)?;
            Ok::<_, ProviderCredentialError>((
                false,
                Some((work, credential, prepared, cf_credential)),
            ))
        })
        .await
        .map_err(|_| ProviderCredentialError::Unavailable)??;
        let (closed, pending) = pending;
        let Some((work, credential, prepared, cf_credential)) = pending else {
            return Ok(closed);
        };
        if work.reconciliation_only() {
            return self.reconcile_dns(work, prepared, cf_credential).await;
        }
        let Some(credential) = credential else {
            drop(cf_credential);
            return self
                .settle_dns(work, SellerHubDnsObservation::Unavailable)
                .await;
        };
        self.preflight_and_send_dns(work, &credential, prepared, cf_credential)
            .await
    }

    fn load_account_dns_credential(
        &self,
        work: &DesktopSellerHubDnsWork,
        prepared: &DesktopSellerHubDnsSlot,
    ) -> Result<Option<CloudflareRegistrarCredential>> {
        let DesktopSellerHubDnsSlot::Account { slot, .. } = prepared else {
            return Ok(None);
        };
        match load_cloudflare_registrar_credential(&CloudflareAccountSlot(slot), &mut || {
            self.check_sellerhub_dns_read(work, prepared)
                .map(|_| ())
                .map_err(|_| CloudflareRegistrarCredentialError::AuthorityStale)
        }) {
            Ok(credential) => Ok(credential),
            Err(CloudflareRegistrarCredentialError::AuthorityStale) => {
                Err(ProviderCredentialError::Host)
            }
            Err(_) => Ok(None),
        }
    }

    async fn preflight_and_send_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        credential: &SpaceshipCredential,
        prepared: DesktopSellerHubDnsSlot,
        cf_credential: Option<CloudflareRegistrarCredential>,
    ) -> Result<bool> {
        let txt = match self.read_matching_verification_txt(&work, credential).await? {
            TxtReadOutcome::Matched(txt) => txt,
            TxtReadOutcome::OptionsChanged => {
                drop(cf_credential);
                return self
                    .settle_dns(work, SellerHubDnsObservation::OptionsChanged)
                    .await;
            }
            TxtReadOutcome::Unavailable => {
                drop(cf_credential);
                return self
                    .settle_dns(work, SellerHubDnsObservation::Unavailable)
                    .await;
            }
            TxtReadOutcome::AuthorityStale => {
                drop(cf_credential);
                return Ok(false);
            }
        };

        if matches!(prepared, DesktopSellerHubDnsSlot::Account { .. }) && cf_credential.is_none() {
            return self
                .settle_dns(work, SellerHubDnsObservation::Unavailable)
                .await;
        }
        let binding =
            Self::sellerhub_dns_binding(&prepared).map_err(|_| ProviderCredentialError::Host)?;
        let observed = self
            .read_txt_for_preflight(&work, &prepared, cf_credential.as_ref(), &txt, &binding)
            .await;
        let delegation = match observed {
            Ok((CloudflareVerificationTxtPresence::Present, _)) => {
                drop(cf_credential);
                return self
                    .settle_dns(work, SellerHubDnsObservation::Present)
                    .await;
            }
            Ok((CloudflareVerificationTxtPresence::DelegationMismatch, _)) => {
                drop(cf_credential);
                return self
                    .settle_dns(work, SellerHubDnsObservation::DelegationMismatch)
                    .await;
            }
            Ok((CloudflareVerificationTxtPresence::Absent, delegation)) => delegation,
            Err(CloudflareProviderError::AuthorityStale) => {
                drop(cf_credential);
                return Ok(false);
            }
            Err(err) => {
                eprintln!("[gooddealer::sellerhub::dns] preflight error={err:?}");
                drop(cf_credential);
                return self
                    .settle_dns(work, SellerHubDnsObservation::Unavailable)
                    .await;
            }
        };
        // The TXT list can run across several pages. Refresh the public NS observation before
        // claiming so a change during that read can't authorize a dispatch.
        let mut read_guard = || self.check_sellerhub_dns_read(&work, &prepared).map(|_| ());
        let current = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            current=async {
                let admission=self.check_sellerhub_dns_read(&work,&prepared)?;
                CloudflareVerificationDelegation::observe_guarded(work.domain(),&admission,Some(&binding),&mut read_guard).await
            }=>current,
        };
        match current {
            Ok(current) if current == delegation => {
                self.send_dns(work, prepared, cf_credential, &txt, &current)
                    .await
            }
            Ok(_) => {
                drop(cf_credential);
                self.settle_dns(work, SellerHubDnsObservation::DelegationMismatch)
                    .await
            }
            Err(CloudflareProviderError::AuthorityStale) => {
                drop(cf_credential);
                Ok(false)
            }
            Err(err) => {
                eprintln!("[gooddealer::sellerhub::dns] preflight delegation error={err:?}");
                drop(cf_credential);
                self.settle_dns(work, SellerHubDnsObservation::Unavailable)
                    .await
            }
        }
    }

    async fn read_txt_for_preflight(
        &self,
        work: &DesktopSellerHubDnsWork,
        prepared: &DesktopSellerHubDnsSlot,
        cf_credential: Option<&CloudflareRegistrarCredential>,
        txt: &CloudflareVerificationTxt,
        binding: &ProviderStoredCredentialBinding,
    ) -> std::result::Result<
        (CloudflareVerificationTxtPresence, CloudflareVerificationDelegation),
        CloudflareProviderError,
    > {
        let mut provider = CloudflareProviderClient::production();
        let mut read_guard = || self.check_sellerhub_dns_read(work, prepared).map(|_| ());
        tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            result=async {
                let admission=self.check_sellerhub_dns_read(work,prepared)?;
                let delegation=CloudflareVerificationDelegation::observe_guarded(work.domain(),&admission,Some(binding),&mut read_guard).await?;
                let admission=self.check_sellerhub_dns_read(work,prepared)?;
                let read = match prepared {
                    DesktopSellerHubDnsSlot::Account { slot, scope_digest, zone_digest } => {
                        let cf_cred = cf_credential.ok_or(CloudflareProviderError::AuthorityStale)?;
                        provider.read_account_verification_txt_guarded(
                            cf_cred,
                            &admission,
                            Some(binding),
                            slot.connection_digest(),
                            scope_digest,
                            zone_digest,
                            txt,
                            &delegation,
                            &mut read_guard,
                        ).await?
                    }
                    DesktopSellerHubDnsSlot::LegacyZone(legacy) => {
                        let cf_plan = ForwardedObservationPlan(legacy);
                        provider.read_verification_txt_guarded(&cf_plan,&admission,Some(binding),txt,&delegation,&mut read_guard).await?
                    }
                };
                Ok((read,delegation))
            }=>result,
        }
    }

    async fn read_matching_verification_txt(
        self: &Arc<Self>,
        work: &DesktopSellerHubDnsWork,
        credential: &SpaceshipCredential,
    ) -> Result<TxtReadOutcome> {
        let Some(connection) = work.sellerhub() else {
            return Ok(TxtReadOutcome::AuthorityStale);
        };
        let spaceship_binding = Slot(connection).stored_binding().map_err(native_error)?;
        let client = SpaceshipClient::production().map_err(native_error)?;
        let mut guard = || {
            self.check_dns_marketplace(|| self.host.recheck_sellerhub_dns_work(work))
                .map(|_| ())
        };
        let options = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(SpaceshipError::AuthorityStale),
            options=async {
                let admission = self
                    .check_dns_marketplace(|| self.host.recheck_sellerhub_dns_work(work))?
                    .ok_or(SpaceshipError::AuthorityStale)?;
                client
                    .read_sellerhub_txt_verification_options(
                        credential,
                        &admission,
                        Some(&spaceship_binding),
                        &mut guard,
                    )
                    .await
            }=>options,
        };
        match options {
            Ok(options) => {
                let matched = options
                    .iter()
                    .filter_map(|option| VerificationOption::from_provider(work.domain(), option))
                    .find_map(|option| option.matching(work));
                Ok(matched.map_or(TxtReadOutcome::OptionsChanged, TxtReadOutcome::Matched))
            }
            Err(SpaceshipError::AuthorityStale) => Ok(TxtReadOutcome::AuthorityStale),
            Err(err) => {
                eprintln!("[gooddealer::sellerhub::dns] spaceship txt options error={err:?}");
                Ok(TxtReadOutcome::Unavailable)
            }
        }
    }

    async fn send_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        prepared: DesktopSellerHubDnsSlot,
        cf_credential: Option<CloudflareRegistrarCredential>,
        txt: &CloudflareVerificationTxt,
        delegation: &CloudflareVerificationDelegation,
    ) -> Result<bool> {
        let binding =
            Self::sellerhub_dns_binding(&prepared).map_err(|_| ProviderCredentialError::Host)?;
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
                self.host.recheck_sellerhub_dns_dispatch(&claim, &prepared)?;
                self.host
                    .recheck_sellerhub_dns_observation(&prepared)
                    .map(|_| ())
            })
        };
        // A possible dispatch leaves the durable claim in place for a separate read turn.
        let dispatch_result = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            result=async {
                let admission = self.check_dns_provider(|| {
                    self.host.recheck_sellerhub_dns_observation(&prepared)?;
                    self.host.recheck_sellerhub_dns_dispatch(&claim, &prepared)
                })?;
                match &prepared {
                    DesktopSellerHubDnsSlot::Account { slot, scope_digest, zone_digest } => {
                        let cf_cred = cf_credential.as_ref().ok_or(CloudflareProviderError::AuthorityStale)?;
                        provider
                            .add_account_verification_txt_guarded(
                                cf_cred,
                                &admission,
                                Some(&binding),
                                slot.connection_digest(),
                                scope_digest,
                                zone_digest,
                                txt,
                                delegation,
                                &mut dispatch_guard,
                            )
                            .await
                    }
                    DesktopSellerHubDnsSlot::LegacyZone(legacy) => {
                        let cf_plan = ForwardedObservationPlan(legacy);
                        provider
                            .add_verification_txt_guarded(
                                &cf_plan,
                                &admission,
                                Some(&binding),
                                txt,
                                delegation,
                                &mut dispatch_guard,
                            )
                            .await
                    }
                }
            }=>result,
        };
        if let Err(err) = dispatch_result {
            eprintln!("[gooddealer::sellerhub::dns] dispatch error={err:?}");
        }
        drop(cf_credential);
        Ok(true)
    }

    async fn reconcile_dns(
        self: &Arc<Self>,
        work: DesktopSellerHubDnsWork,
        prepared: DesktopSellerHubDnsSlot,
        cf_credential: Option<CloudflareRegistrarCredential>,
    ) -> Result<bool> {
        if matches!(prepared, DesktopSellerHubDnsSlot::Account { .. }) && cf_credential.is_none() {
            return self
                .settle_dns(work, SellerHubDnsObservation::Unavailable)
                .await;
        }
        let binding =
            Self::sellerhub_dns_binding(&prepared).map_err(|_| ProviderCredentialError::Host)?;
        let mut provider = CloudflareProviderClient::production();
        let mut guard = || self.check_sellerhub_dns_read(&work, &prepared).map(|_| ());
        let check = tokio::select! {
            biased;
            _=self.power.wait_for_epoch_change(self.epoch)=>Err(CloudflareProviderError::AuthorityStale),
            result=async {
                let admission=self.check_sellerhub_dns_read(&work,&prepared)?;
                let delegation=CloudflareVerificationDelegation::observe_guarded(work.domain(),&admission,Some(&binding),&mut guard).await?;
                let admission=self.check_sellerhub_dns_read(&work,&prepared)?;
                match &prepared {
                    DesktopSellerHubDnsSlot::Account { slot, scope_digest, zone_digest } => {
                        let cf_cred = cf_credential.as_ref().ok_or(CloudflareProviderError::AuthorityStale)?;
                        provider.read_account_verification_digest_guarded(
                            cf_cred,
                            &admission,
                            Some(&binding),
                            slot.connection_digest(),
                            scope_digest,
                            zone_digest,
                            work.domain(),
                            &work.record().owner,
                            &work.record().digest,
                            &delegation,
                            &mut guard,
                        ).await
                    }
                    DesktopSellerHubDnsSlot::LegacyZone(legacy) => {
                        let cf_plan = ForwardedObservationPlan(legacy);
                        provider.read_verification_digest_guarded(
                            &cf_plan,&admission,Some(&binding),work.domain(),&work.record().owner,&work.record().digest,&delegation,&mut guard,
                        ).await
                    }
                }
            }=>result,
        };
        drop(cf_credential);
        let outcome = match check {
            Ok(CloudflareVerificationTxtPresence::Present) => SellerHubDnsObservation::Present,
            Ok(CloudflareVerificationTxtPresence::Absent) => SellerHubDnsObservation::Missing,
            Ok(CloudflareVerificationTxtPresence::DelegationMismatch) => {
                SellerHubDnsObservation::DelegationMismatch
            }
            Err(CloudflareProviderError::AuthorityStale) => return Ok(false),
            Err(err) => {
                eprintln!("[gooddealer::sellerhub::dns] reconcile error={err:?}");
                SellerHubDnsObservation::Unavailable
            }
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

    fn check_sellerhub_dns_read(
        &self,
        work: &DesktopSellerHubDnsWork,
        prepared: &DesktopSellerHubDnsSlot,
    ) -> std::result::Result<ProviderAdmission, CloudflareProviderError> {
        self.check_dns_provider(|| {
            self.host.recheck_sellerhub_dns_work(work)?;
            self.host.recheck_sellerhub_dns_observation(prepared)
        })
    }

    fn sellerhub_dns_binding(
        prepared: &DesktopSellerHubDnsSlot,
    ) -> std::result::Result<ProviderStoredCredentialBinding, CloudflareProviderError> {
        prepared
            .stored_credential_binding()
            .map_err(|_| CloudflareProviderError::AuthorityStale)
    }

    fn check_dns_marketplace<T>(
        &self,
        validate: impl FnOnce() -> std::result::Result<
            T,
            gooddealer_local_storage::DesktopLocalHostError,
        >,
    ) -> std::result::Result<T, SpaceshipError> {
        drop(self.hold_power()?);
        let checked = validate().map_err(|_| SpaceshipError::AuthorityStale)?;
        drop(self.hold_power()?);
        Ok(checked)
    }

    fn check_dns_provider<T>(
        &self,
        validate: impl FnOnce() -> std::result::Result<
            T,
            gooddealer_local_storage::DesktopLocalHostError,
        >,
    ) -> std::result::Result<T, CloudflareProviderError> {
        self.check_dns_marketplace(validate)
            .map_err(|_| CloudflareProviderError::AuthorityStale)
    }
}
