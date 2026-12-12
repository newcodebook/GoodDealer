//! Admission and exact publication of unified Cloudflare account connections (Registrar + DNS Zones).
use super::{
    DesktopLocalHost, DesktopLocalHostError, RuntimeRestriction, current_unix_seconds,
    format_timestamp,
};
use crate::{
    BusinessDatabase, BusinessDatabaseError, CloudflareAccountRoles, DesktopCloudflareAccountZone,
    DesktopCloudflareRegistrarAccountState as State, DesktopCloudflareRegistrarAccountSummary,
    DesktopNativeCloudAdmission, ProviderAdmission, ProviderExecution, ProviderPlatform,
    ProviderRole, ProviderStoredCredentialBinding,
    active_workspace::{
        business::{
            CloudflareAccountDnsCommit, DesktopRegistrationFact, RegistrarAccountCommit,
            RegistrarAccountRequest, RegistrarAccountSeed, random_id,
        },
        capability_qualification::{
            CLOUDFLARE_DNS_OBSERVE as DNS_OBSERVE, CLOUDFLARE_REGISTRAR_OBSERVE as OBSERVE,
            capability_qualified,
        },
    },
    desktop_sync_runtime::{
        DesktopSyncError, DesktopSyncRunAdmission, DesktopSyncRuntime, require_provider_dispatch,
    },
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RegistrarAccountScope {
    Candidate,
    Stored,
    Revoked,
}

fn cloudflare_slot_digest(workspace_id: &str, connection_id: &str, incarnation_id: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"GoodDealer/Cloudflare/RegistrarSlot/v1\0");
    for field in [workspace_id, connection_id, incarnation_id] {
        hash.update((field.len() as u64).to_be_bytes());
        hash.update(field.as_bytes());
    }
    let mut digest = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(digest, "{byte:02x}").expect("writing into String");
    }
    digest
}

/// Pre-slot preparation holding pre-generated connection IDs and offered roles so connect-time
/// probes derive the exact `connection_digest` before committing DB rows.
pub struct DesktopCloudflareAccountPreparation {
    admission: DesktopNativeCloudAdmission,
    connection_id: String,
    incarnation_id: String,
    digest: String,
    offered: CloudflareAccountRoles,
}

impl DesktopCloudflareAccountPreparation {
    #[must_use]
    pub const fn offered(&self) -> CloudflareAccountRoles {
        self.offered
    }

    #[must_use]
    pub fn connection_digest(&self) -> &str {
        &self.digest
    }
}

pub struct DesktopCloudflareRegistrarAccount {
    admission: DesktopNativeCloudAdmission,
    seed: RegistrarAccountSeed,
    digest: String,
    scope: RegistrarAccountScope,
}

impl DesktopCloudflareRegistrarAccount {
    fn new(
        admission: DesktopNativeCloudAdmission,
        seed: RegistrarAccountSeed,
        scope: RegistrarAccountScope,
    ) -> Self {
        let digest = cloudflare_slot_digest(
            admission.workspace_id(),
            &seed.connection_id,
            &seed.incarnation_id,
        );
        Self {
            admission,
            seed,
            digest,
            scope,
        }
    }

    fn stored_credential_binding(
        &self,
    ) -> Result<ProviderStoredCredentialBinding, DesktopSyncError> {
        ProviderStoredCredentialBinding::new(
            self.seed.incarnation_id.clone(),
            self.digest.clone(),
            None,
            self.seed.credential_proof.clone(),
        )
        .map_err(|_| DesktopSyncError::StaleAuthority)
    }

    /// Exact candidate/stored scope issued by the Host path that created this handle.
    ///
    /// # Errors
    /// Rejects a malformed stored binding instead of weakening it into candidate scope.
    pub fn expected_credential_binding(
        &self,
    ) -> Result<Option<ProviderStoredCredentialBinding>, DesktopLocalHostError> {
        match self.scope {
            RegistrarAccountScope::Candidate | RegistrarAccountScope::Revoked => Ok(None),
            RegistrarAccountScope::Stored => self
                .stored_credential_binding()
                .map(Some)
                .map_err(|_| DesktopLocalHostError::AuthorityRejected),
        }
    }

    #[must_use]
    pub const fn roles(&self) -> CloudflareAccountRoles {
        self.seed.roles
    }

    #[must_use]
    pub fn connection_id(&self) -> &str {
        &self.seed.connection_id
    }

    #[must_use]
    pub fn connection_incarnation(&self) -> &str {
        &self.seed.incarnation_id
    }

    #[must_use]
    pub fn connection_digest(&self) -> &str {
        &self.digest
    }

    #[must_use]
    pub fn public_proof(&self) -> &str {
        &self.seed.credential_proof
    }

    #[must_use]
    pub fn is_prepared(&self) -> bool {
        self.seed.state == State::Prepared
    }

    #[must_use]
    pub fn is_dns_prepared(&self) -> bool {
        self.seed.dns_state == Some(State::Prepared)
    }

    #[must_use]
    pub fn is_revoked(&self) -> bool {
        self.seed.state == State::Revoked
    }

    #[must_use]
    pub fn expected_account_digest(&self) -> Option<&str> {
        self.seed.account_scope_digest.as_deref()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "explicit per-role qualification, entitlement, and availability flags match IPC contract"
)]
pub struct DesktopCloudflareRegistrarAccountStatus {
    pub schema_version: u8,
    pub observe_qualified: bool,
    pub observe_entitled: bool,
    pub dns_observe_qualified: bool,
    pub dns_observe_entitled: bool,
    pub connect_available: bool,
    pub connections: Vec<DesktopCloudflareRegistrarAccountSummary>,
}

fn now() -> Result<String, DesktopLocalHostError> {
    Ok(format_timestamp(
        current_unix_seconds().map_err(|_| DesktopLocalHostError::AuthorityRejected)?,
    ))
}

fn rejected(error: BusinessDatabaseError) -> DesktopSyncError {
    match error {
        BusinessDatabaseError::MutationStale => DesktopSyncError::StaleAuthority,
        BusinessDatabaseError::InvalidInput => DesktopSyncError::InvalidInput,
        _ => DesktopSyncError::StorageRejected,
    }
}

fn require_role(
    sync: &DesktopSyncRuntime,
    run: &DesktopSyncRunAdmission,
    capability: &str,
) -> Result<(), DesktopSyncError> {
    if !capability_qualified(capability) {
        return Err(DesktopSyncError::CapabilityUnqualified);
    }
    sync.require_provider_capability(run, capability)
}

fn authorize_capability(
    sync: &DesktopSyncRuntime,
    database: &BusinessDatabase,
    run: &DesktopSyncRunAdmission,
    capability: &str,
) -> Result<(), DesktopSyncError> {
    sync.recheck_sync_run(database, run)?;
    require_role(sync, run, capability)?;
    require_provider_dispatch(database)
}

fn authorize(
    sync: &DesktopSyncRuntime,
    database: &BusinessDatabase,
    run: &DesktopSyncRunAdmission,
) -> Result<(), DesktopSyncError> {
    authorize_capability(sync, database, run, OBSERVE)
}

fn admitted_roles(
    sync: &DesktopSyncRuntime,
    run: &DesktopSyncRunAdmission,
    required: Option<CloudflareAccountRoles>,
) -> Result<CloudflareAccountRoles, DesktopSyncError> {
    let registrar = require_role(sync, run, OBSERVE);
    let dns = require_role(sync, run, DNS_OBSERVE);
    let roles = CloudflareAccountRoles {
        registrar: registrar.is_ok(),
        dns: dns.is_ok(),
    };
    match required {
        Some(required) => {
            if required.registrar {
                registrar?;
            }
            if required.dns {
                dns?;
            }
            if !required.registrar && !required.dns {
                return Err(DesktopSyncError::InvalidInput);
            }
            Ok(required)
        }
        None if roles.registrar || roles.dns => Ok(roles),
        None => registrar.and(dns).map(|()| roles),
    }
}

fn current_request(
    request: Option<&RegistrarAccountRequest>,
    run: &DesktopSyncRunAdmission,
) -> Result<(), DesktopSyncError> {
    if request.is_none_or(|req| !req.matches(run.device_id(), run.lease_epoch())) {
        return Err(DesktopSyncError::StaleAuthority);
    }
    Ok(())
}

fn validate_account_dns_verification_seed(
    seed: &RegistrarAccountSeed,
    expected_incarnation: &str,
    expected_scope_digest: &str,
    expected_proof: &str,
) -> Result<(), DesktopSyncError> {
    if !seed.roles.dns
        || seed.state != State::Active
        || seed.dns_state != Some(State::Active)
        || seed.incarnation_id != expected_incarnation
        || seed.credential_proof != expected_proof
        || seed.account_scope_digest.as_deref() != Some(expected_scope_digest)
    {
        return Err(DesktopSyncError::StaleAuthority);
    }
    Ok(())
}

pub(super) fn verify_cloudflare_account_dns_verification_in_tx(
    database: &BusinessDatabase,
    slot: &DesktopCloudflareRegistrarAccount,
    expected_scope_digest: &str,
) -> Result<ProviderStoredCredentialBinding, DesktopSyncError> {
    let current = database
        .cloudflare_registrar_account(slot.connection_id())
        .map_err(rejected)?;
    validate_account_dns_verification_seed(
        &current,
        slot.connection_incarnation(),
        expected_scope_digest,
        slot.public_proof(),
    )?;
    slot.stored_credential_binding()
}

impl DesktopLocalHost {
    /// Reports direct Cloudflare account statuses and independent Registrar/DNS scan receipts.
    /// # Errors
    /// Refuses unavailable authority or unreadable storage.
    pub fn read_cloudflare_registrar_account_status(
        &self,
    ) -> Result<DesktopCloudflareRegistrarAccountStatus, DesktopLocalHostError> {
        self.with_authorized_business(false, |runtime, authority, _, restriction| {
            let active = restriction == RuntimeRestriction::Active;
            let observe_qualified = capability_qualified(OBSERVE);
            let observe_entitled =
                active && authority.capabilities.iter().any(|cap| cap == OBSERVE);
            let dns_observe_qualified = capability_qualified(DNS_OBSERVE);
            let dns_observe_entitled =
                active && authority.capabilities.iter().any(|cap| cap == DNS_OBSERVE);
            Ok(DesktopCloudflareRegistrarAccountStatus {
                schema_version: 1,
                observe_qualified,
                observe_entitled,
                dns_observe_qualified,
                dns_observe_entitled,
                connect_available: (observe_qualified && observe_entitled)
                    || (dns_observe_qualified && dns_observe_entitled),
                connections: runtime
                    .database_for_backup()
                    .cloudflare_registrar_account_summaries(
                        active.then_some((&authority.device_id, authority.lease_epoch)),
                    )?,
            })
        })
    }

    /// Admits Native capture and pre-generates slot IDs so connect-time probes derive exact digests.
    /// # Errors
    /// Refuses stale authority, handoff barriers, or a run with no qualified & entitled Cloudflare role.
    pub fn prepare_cloudflare_account_probe(
        &self,
        admission: DesktopNativeCloudAdmission,
    ) -> Result<DesktopCloudflareAccountPreparation, DesktopLocalHostError> {
        let (offered, connection_id, incarnation_id) =
            self.with_sync_runtime(Some(&admission.inner), |sync, database, run| {
                let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
                sync.recheck_sync_run(database, run)?;
                let offered = admitted_roles(sync, run, None)?;
                require_provider_dispatch(database)?;
                let connection_id = random_id().map_err(rejected)?;
                let incarnation_id = random_id().map_err(rejected)?;
                Ok((offered, connection_id, incarnation_id))
            })?;
        let digest = cloudflare_slot_digest(
            admission.workspace_id(),
            &connection_id,
            &incarnation_id,
        );
        Ok(DesktopCloudflareAccountPreparation {
            admission,
            connection_id,
            incarnation_id,
            digest,
            offered,
        })
    }

    /// Re-validates candidate probe admission for one offered Cloudflare role before/around I/O.
    /// # Errors
    /// Refuses stale authority, unsupported role, or a role not offered in this preparation.
    pub fn recheck_cloudflare_account_preparation(
        &self,
        prep: &DesktopCloudflareAccountPreparation,
        role: ProviderRole,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&prep.admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(database, run)?;
            require_provider_dispatch(database)?;
            match role {
                ProviderRole::Registrar if prep.offered.registrar => {
                    require_role(sync, run, OBSERVE)?;
                    prep.admission.admit_provider_execution(
                        sync,
                        database,
                        ProviderPlatform::Cloudflare,
                        ProviderExecution::RegistrarObserve,
                        &[ProviderRole::Registrar],
                        None,
                        false,
                    )
                }
                ProviderRole::Dns if prep.offered.dns => {
                    require_role(sync, run, DNS_OBSERVE)?;
                    prep.admission.admit_provider_execution(
                        sync,
                        database,
                        ProviderPlatform::Cloudflare,
                        ProviderExecution::DnsObserve,
                        &[ProviderRole::Dns],
                        None,
                        false,
                    )
                }
                _ => Err(DesktopSyncError::InvalidInput),
            }
        })
    }

    /// Re-validates that at least one offered probe role remains admitted during interactive capture.
    /// # Errors
    /// Refuses stale authority, dispatch barriers, or total revocation of offered Cloudflare rights.
    pub fn recheck_cloudflare_account_preparation_active(
        &self,
        prep: &DesktopCloudflareAccountPreparation,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_runtime(Some(&prep.admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(database, run)?;
            require_provider_dispatch(database)?;
            let current = admitted_roles(sync, run, None)?;
            if (prep.offered.registrar && current.registrar) || (prep.offered.dns && current.dns) {
                Ok(())
            } else {
                Err(DesktopSyncError::CapabilityUnqualified)
            }
        })
    }

    /// Stages one connection with the exact proven roles using the IDs generated at probe time.
    /// # Errors
    /// Refuses an empty or unoffered role set, stale authorization, handoff, or storage failure.
    pub fn prepare_cloudflare_account(
        &self,
        prep: DesktopCloudflareAccountPreparation,
        label: &str,
        roles: CloudflareAccountRoles,
    ) -> Result<DesktopCloudflareRegistrarAccount, DesktopLocalHostError> {
        if (!roles.registrar && !roles.dns)
            || (roles.registrar && !prep.offered.registrar)
            || (roles.dns && !prep.offered.dns)
        {
            return Err(DesktopLocalHostError::AuthorityRejected);
        }
        let at = now()?;
        let DesktopCloudflareAccountPreparation {
            admission,
            connection_id,
            incarnation_id,
            ..
        } = prep;
        let seed =
            self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
                sync.recheck_sync_run(business.database_for_backup(), run)?;
                admitted_roles(sync, run, Some(roles))?;
                require_provider_dispatch(business.database_for_backup())?;
                if !business.has_read_generation_capacity() {
                    return Err(DesktopSyncError::StorageRejected);
                }
                let seed = business
                    .database_for_backup_mut()
                    .prepare_cloudflare_account_with_ids(
                        &connection_id,
                        &incarnation_id,
                        label,
                        roles,
                        run.device_id(),
                        run.lease_epoch(),
                        &at,
                        || fence.verify(sync, run),
                    )
                    .map_err(rejected)?;
                business.advance_read_generation_after_sync_commit();
                Ok(seed)
            })?;
        Ok(DesktopCloudflareRegistrarAccount::new(
            admission,
            seed,
            RegistrarAccountScope::Candidate,
        ))
    }

    /// Holds a durable, current-lease Registrar-only preparation before collecting Native credentials.
    /// # Errors
    /// Refuses stale or unqualified authorization, handoff, or storage failure.
    pub fn prepare_cloudflare_registrar_account(
        &self,
        admission: DesktopNativeCloudAdmission,
        label: &str,
    ) -> Result<DesktopCloudflareRegistrarAccount, DesktopLocalHostError> {
        let at = now()?;
        let seed =
            self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
                authorize(sync, business.database_for_backup(), run)?;
                if !business.has_read_generation_capacity() {
                    return Err(DesktopSyncError::StorageRejected);
                }
                let seed = business
                    .database_for_backup_mut()
                    .prepare_cloudflare_registrar_account(
                        label,
                        run.device_id(),
                        run.lease_epoch(),
                        &at,
                        || fence.verify(sync, run),
                    )
                    .map_err(rejected)?;
                business.advance_read_generation_after_sync_commit();
                Ok(seed)
            })?;
        Ok(DesktopCloudflareRegistrarAccount::new(
            admission,
            seed,
            RegistrarAccountScope::Candidate,
        ))
    }

    /// Checks the exact persisted connection across all declared roles before Native custody operations.
    /// # Errors
    /// Refuses expired authority, lost rights on an active connection, or modified storage state.
    pub fn recheck_cloudflare_account(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_runtime(Some(&slot.admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(database, run)?;
            if slot.seed.state != State::Revoked {
                admitted_roles(sync, run, Some(slot.seed.roles))?;
                require_provider_dispatch(database)?;
            }
            if database
                .cloudflare_registrar_account(slot.connection_id())
                .map_err(rejected)?
                != slot.seed
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            Ok(())
        })
    }

    /// Durably accepts an explicit Registrar refresh for exactly this device and lease.
    /// # Errors
    /// Refuses inactive/DNS-only slots, handoff, or stale authority.
    pub fn queue_cloudflare_registrar_account_scan(
        &self,
        admission: &DesktopNativeCloudAdmission,
        connection_id: &str,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
            authorize(sync, business.database_for_backup(), run)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            business
                .database_for_backup_mut()
                .queue_cloudflare_registrar_account_scan(
                    connection_id,
                    run.device_id(),
                    run.lease_epoch(),
                    || fence.verify(sync, run),
                )
                .map_err(rejected)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Durably accepts an explicit DNS zone refresh for exactly this device and lease.
    /// # Errors
    /// Refuses inactive/Registrar-only slots, handoff, or stale authority.
    pub fn queue_cloudflare_account_dns_scan(
        &self,
        admission: &DesktopNativeCloudAdmission,
        connection_id: &str,
    ) -> Result<(), DesktopLocalHostError> {
        self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
            authorize_capability(sync, business.database_for_backup(), run, DNS_OBSERVE)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            business
                .database_for_backup_mut()
                .queue_cloudflare_account_dns_scan(
                    connection_id,
                    run.device_id(),
                    run.lease_epoch(),
                    || fence.verify(sync, run),
                )
                .map_err(rejected)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Recovers only the persisted exact Registrar request for current execution authority.
    /// # Errors
    /// Refuses any old, cleared, DNS-only, or revoked request, and a handoff barrier.
    pub fn resume_cloudflare_registrar_account(
        &self,
        admission: DesktopNativeCloudAdmission,
        connection_id: &str,
    ) -> Result<DesktopCloudflareRegistrarAccount, DesktopLocalHostError> {
        let seed = self.with_sync_runtime(Some(&admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            authorize(sync, database, run)?;
            let seed = database
                .cloudflare_registrar_account(connection_id)
                .map_err(rejected)?;
            if !seed.roles.registrar || seed.state == State::Revoked {
                return Err(DesktopSyncError::StaleAuthority);
            }
            current_request(seed.request.as_ref(), run)?;
            Ok(seed)
        })?;
        Ok(DesktopCloudflareRegistrarAccount::new(
            admission,
            seed,
            RegistrarAccountScope::Stored,
        ))
    }

    /// Recovers only the persisted exact DNS request for current execution authority.
    /// # Errors
    /// Refuses any old, cleared, Registrar-only, or revoked request, and a handoff barrier.
    pub fn resume_cloudflare_account_dns(
        &self,
        admission: DesktopNativeCloudAdmission,
        connection_id: &str,
    ) -> Result<DesktopCloudflareRegistrarAccount, DesktopLocalHostError> {
        let seed = self.with_sync_runtime(Some(&admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            authorize_capability(sync, database, run, DNS_OBSERVE)?;
            let seed = database
                .cloudflare_registrar_account(connection_id)
                .map_err(rejected)?;
            if !seed.roles.dns
                || seed.state == State::Revoked
                || seed.dns_state == Some(State::Revoked)
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            current_request(seed.dns_request.as_ref(), run)?;
            Ok(seed)
        })?;
        Ok(DesktopCloudflareRegistrarAccount::new(
            admission,
            seed,
            RegistrarAccountScope::Stored,
        ))
    }

    /// Checks the exact persisted slot and Registrar request around Native/Provider I/O.
    /// # Errors
    /// Refuses late authority, credential or request replacement.
    /// Revoked slots return no Provider admission so custody purge can still proceed.
    pub fn recheck_cloudflare_registrar_account(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
    ) -> Result<Option<ProviderAdmission>, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&slot.admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            let provider_allowed = slot.seed.state != State::Revoked;
            if provider_allowed {
                if !slot.seed.roles.registrar {
                    return Err(DesktopSyncError::StaleAuthority);
                }
                authorize(sync, database, run)?;
                current_request(slot.seed.request.as_ref(), run)?;
            } else {
                sync.recheck_sync_run(database, run)?;
            }
            if database
                .cloudflare_registrar_account(slot.connection_id())
                .map_err(rejected)?
                != slot.seed
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            if !provider_allowed {
                return Ok(None);
            }
            let binding = match slot.scope {
                RegistrarAccountScope::Candidate => None,
                RegistrarAccountScope::Stored => Some(slot.stored_credential_binding()?),
                RegistrarAccountScope::Revoked => return Err(DesktopSyncError::StaleAuthority),
            };
            slot.admission
                .admit_provider_execution(
                    sync,
                    database,
                    ProviderPlatform::Cloudflare,
                    ProviderExecution::RegistrarObserve,
                    &[ProviderRole::Registrar],
                    binding,
                    false,
                )
                .map(Some)
        })
    }

    /// Checks the exact persisted slot and DNS request around Native/Provider I/O.
    /// # Errors
    /// Refuses late authority, revoked/non-DNS slot, or request replacement.
    pub fn recheck_cloudflare_account_dns(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&slot.admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            if !slot.seed.roles.dns
                || slot.seed.state == State::Revoked
                || slot.seed.dns_state == Some(State::Revoked)
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            authorize_capability(sync, database, run, DNS_OBSERVE)?;
            current_request(slot.seed.dns_request.as_ref(), run)?;
            if database
                .cloudflare_registrar_account(slot.connection_id())
                .map_err(rejected)?
                != slot.seed
            {
                return Err(DesktopSyncError::StaleAuthority);
            }
            let binding = match slot.scope {
                RegistrarAccountScope::Candidate => None,
                RegistrarAccountScope::Stored => Some(slot.stored_credential_binding()?),
                RegistrarAccountScope::Revoked => return Err(DesktopSyncError::StaleAuthority),
            };
            slot.admission.admit_provider_execution(
                sync,
                database,
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsObserve,
                &[ProviderRole::Dns],
                binding,
                false,
            )
        })
    }

    pub(super) fn is_cloudflare_account_slot(
        &self,
        admission: &DesktopNativeCloudAdmission,
        connection_id: &str,
    ) -> Result<bool, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            sync.recheck_sync_run(database, run)?;
            require_role(sync, run, DNS_OBSERVE)?;
            require_provider_dispatch(database)?;
            database
                .has_cloudflare_registrar_account_slot(connection_id)
                .map_err(rejected)
        })
    }

    pub(super) fn prepare_cloudflare_account_dns_verification(
        &self,
        admission: DesktopNativeCloudAdmission,
        connection_id: &str,
        expected_incarnation: &str,
        expected_scope_digest: &str,
        expected_proof: &str,
    ) -> Result<DesktopCloudflareRegistrarAccount, DesktopLocalHostError> {
        let seed = self.with_sync_runtime(Some(&admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            authorize_capability(sync, database, run, DNS_OBSERVE)?;
            let seed = database
                .cloudflare_registrar_account(connection_id)
                .map_err(rejected)?;
            validate_account_dns_verification_seed(
                &seed,
                expected_incarnation,
                expected_scope_digest,
                expected_proof,
            )?;
            Ok(seed)
        })?;
        Ok(DesktopCloudflareRegistrarAccount::new(
            admission,
            seed,
            RegistrarAccountScope::Stored,
        ))
    }

    pub(super) fn recheck_cloudflare_account_dns_verification(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
        expected_scope_digest: &str,
    ) -> Result<ProviderAdmission, DesktopLocalHostError> {
        self.with_sync_runtime(Some(&slot.admission.inner), |sync, database, run| {
            let run = run.ok_or(DesktopSyncError::StaleAuthority)?;
            authorize_capability(sync, database, run, DNS_OBSERVE)?;
            let binding = verify_cloudflare_account_dns_verification_in_tx(
                database,
                slot,
                expected_scope_digest,
            )?;
            slot.admission.admit_provider_execution(
                sync,
                database,
                ProviderPlatform::Cloudflare,
                ProviderExecution::DnsObserve,
                &[ProviderRole::Dns],
                Some(binding),
                false,
            )
        })
    }

    /// Installs or refreshes a complete Registrar inventory in the sole asset transaction.
    /// # Errors
    /// Stale authorization, changed scope and invalid or late facts abort the whole commit.
    pub fn commit_cloudflare_registrar_account(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
        scope_digest: &str,
        registrations: &[DesktopRegistrationFact],
    ) -> Result<(), DesktopLocalHostError> {
        let at = now()?;
        self.with_sync_business_write(&slot.admission.inner, |sync, business, run, fence| {
            authorize(sync, business.database_for_backup(), run)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            business
                .database_for_backup_mut()
                .import_cloudflare_registrar_account(
                    &RegistrarAccountCommit {
                        seed: &slot.seed,
                        registrations,
                        scope_digest,
                        device_id: run.device_id(),
                        lease_epoch: run.lease_epoch(),
                        at: &at,
                    },
                    || fence.verify(sync, run),
                )
                .map_err(rejected)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Installs or refreshes all Zones' DNS observations, projections, and bindings atomically.
    /// # Errors
    /// Stale authorization, changed scope and invalid or late facts abort the whole commit.
    pub fn commit_cloudflare_account_dns(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
        scope_digest: &str,
        zones: &[DesktopCloudflareAccountZone],
    ) -> Result<(), DesktopLocalHostError> {
        let at = now()?;
        self.with_sync_business_write(&slot.admission.inner, |sync, business, run, fence| {
            authorize_capability(sync, business.database_for_backup(), run, DNS_OBSERVE)?;
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            business
                .database_for_backup_mut()
                .import_cloudflare_account_dns(
                    &CloudflareAccountDnsCommit {
                        seed: &slot.seed,
                        zones,
                        scope_digest,
                        device_id: run.device_id(),
                        lease_epoch: run.lease_epoch(),
                        at: &at,
                    },
                    || fence.verify(sync, run),
                )
                .map_err(rejected)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }

    /// Permanently disables all roles on the slot before custody removal.
    /// # Errors
    /// Refuses stale workspace authority or an unknown connection.
    pub fn revoke_cloudflare_registrar_account(
        &self,
        admission: DesktopNativeCloudAdmission,
        connection_id: &str,
    ) -> Result<DesktopCloudflareRegistrarAccount, DesktopLocalHostError> {
        let at = now()?;
        let seed =
            self.with_sync_business_write(&admission.inner, |sync, business, run, fence| {
                if !business.has_read_generation_capacity() {
                    return Err(DesktopSyncError::StorageRejected);
                }
                let database = business.database_for_backup_mut();
                sync.recheck_sync_run(database, run)?;
                let slot = database
                    .cloudflare_registrar_account(connection_id)
                    .map_err(rejected)?;
                let seed = database
                    .revoke_cloudflare_registrar_account(&slot, &at, || fence.verify(sync, run))
                    .map_err(rejected)?;
                business.advance_read_generation_after_sync_commit();
                Ok(seed)
            })?;
        Ok(DesktopCloudflareRegistrarAccount::new(
            admission,
            seed,
            RegistrarAccountScope::Revoked,
        ))
    }

    /// Records confirmed absence of the exact retired custody slot across all roles.
    /// # Errors
    /// Refuses a live or replaced slot and stale authority.
    pub fn confirm_cloudflare_registrar_account_purge(
        &self,
        slot: &DesktopCloudflareRegistrarAccount,
    ) -> Result<(), DesktopLocalHostError> {
        let at = now()?;
        self.with_sync_business_write(&slot.admission.inner, |sync, business, run, fence| {
            if !business.has_read_generation_capacity() {
                return Err(DesktopSyncError::StorageRejected);
            }
            let database = business.database_for_backup_mut();
            sync.recheck_sync_run(database, run)?;
            database
                .confirm_cloudflare_registrar_account_purge(&slot.seed, &at, || {
                    fence.verify(sync, run)
                })
                .map_err(rejected)?;
            business.advance_read_generation_after_sync_commit();
            Ok(())
        })
    }
}
