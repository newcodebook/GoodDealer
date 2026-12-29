//! Unified domain-capability Provider runtime built on `AdapterRegistry` and `DurableWorkflowEngine`.

pub(crate) mod connections;
mod crypto;
mod webview_session_capture;
mod workflow_dns;
pub(crate) mod workflow_runner;

pub(crate) use workflow_dns::verify_and_resolve_manual_task;

use gooddealer_local_storage::{
    DesktopLocalHost, DesktopLocalHostError, DesktopNativeCloudAdmission, ProviderAdmission,
    ProviderConnectionRecord, ProviderExecution, ProviderPlatform, ProviderRole,
    ProviderStoredCredentialBinding,
};
use gooddealer_secure_host_core::{
    AdapterError, AdapterGuard, CredentialGuard, CredentialSlotPlan, ProviderCredentialCustodyError,
};

use crate::native_cloud_runtime::NativeCloudCancelFence;

pub(crate) use crypto::{new_uuid_v4, sha256_hex};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProviderRuntimeError {
    AuthorityStale,
    InputRejected,
    CaptureCancelled,
    KeychainUnavailable,
    CredentialAccountMismatch,
    CredentialRejected,
    InsufficientScope,
    Unqualified,
    NotFound,
    RateLimited(u32),
    Unreachable,
    ProtocolRejected,
    ProviderRejected,
    OutcomeUnknown,
    OfficialApiAbsent,
    HostRejected,
}

impl ProviderRuntimeError {
    /// Returns the closed, non-secret status/error code safe to return over IPC or status views.
    pub(crate) const fn code(&self) -> &'static str {
        match self {
            Self::AuthorityStale => "authority_stale",
            Self::InputRejected => "input_rejected",
            Self::CaptureCancelled => "capture_cancelled",
            Self::KeychainUnavailable => "credential_store_unavailable",
            Self::CredentialAccountMismatch => "credential_account_mismatch",
            Self::CredentialRejected => "credential_rejected",
            Self::InsufficientScope => "insufficient_scope",
            Self::Unqualified => "unqualified",
            Self::NotFound => "not_found",
            Self::RateLimited(_) => "retry_later",
            Self::Unreachable => "unreachable",
            Self::ProtocolRejected => "provider_response_rejected",
            Self::ProviderRejected => "provider_rejected",
            Self::OutcomeUnknown => "outcome_unknown",
            Self::OfficialApiAbsent => "official_api_absent",
            Self::HostRejected => "local_operation_blocked",
        }
    }

    pub(crate) fn from_adapter(err: AdapterError) -> Self {
        match err {
            AdapterError::AuthorityStale => Self::AuthorityStale,
            AdapterError::InputRejected => Self::InputRejected,
            AdapterError::AuthenticationRequired => Self::CredentialRejected,
            AdapterError::Forbidden => Self::InsufficientScope,
            AdapterError::NotFound => Self::NotFound,
            AdapterError::RateLimited {
                retry_after_seconds,
            } => Self::RateLimited(retry_after_seconds),
            AdapterError::ProviderRejected => Self::ProviderRejected,
            AdapterError::ProtocolRejected => Self::ProtocolRejected,
            AdapterError::OutcomeUnknown => Self::OutcomeUnknown,
            AdapterError::Unavailable => Self::Unreachable,
            AdapterError::OfficialApiAbsent => Self::OfficialApiAbsent,
            AdapterError::CaptureCancelled => Self::CaptureCancelled,
        }
    }

    pub(crate) fn from_custody(err: ProviderCredentialCustodyError) -> Self {
        match err {
            ProviderCredentialCustodyError::AuthorityStale => Self::AuthorityStale,
            ProviderCredentialCustodyError::InputRejected => Self::InputRejected,
            ProviderCredentialCustodyError::CaptureCancelled => Self::CaptureCancelled,
            ProviderCredentialCustodyError::CustodyUnavailable => Self::KeychainUnavailable,
            ProviderCredentialCustodyError::CustodyMismatch => Self::CredentialAccountMismatch,
            ProviderCredentialCustodyError::CustodyOutcomeUnknown => Self::OutcomeUnknown,
        }
    }

    pub(crate) fn from_host(err: DesktopLocalHostError) -> Self {
        match err {
            DesktopLocalHostError::CapabilityUnqualified => Self::Unqualified,
            DesktopLocalHostError::AuthorityRejected | DesktopLocalHostError::Unavailable => {
                Self::AuthorityStale
            }
            DesktopLocalHostError::ZoneUnimportable => Self::InputRejected,
            DesktopLocalHostError::ApplicationRootRejected
            | DesktopLocalHostError::StorageRejected
            | DesktopLocalHostError::CloudProtocolRejected
            | DesktopLocalHostError::AssetExists
            | DesktopLocalHostError::AssetDeleted
            | DesktopLocalHostError::AssetReAddBlocked
            | DesktopLocalHostError::AssetReAddPending => Self::HostRejected,
        }
    }
}

pub(crate) fn parse_platform(raw: &str) -> Result<ProviderPlatform, ProviderRuntimeError> {
    match raw {
        "22cn" => Ok(ProviderPlatform::TwentyTwoCn),
        "afternic" => Ok(ProviderPlatform::Afternic),
        "aliyun" => Ok(ProviderPlatform::Aliyun),
        "atom" => Ok(ProviderPlatform::Atom),
        "cloudflare" => Ok(ProviderPlatform::Cloudflare),
        "ename" => Ok(ProviderPlatform::Ename),
        "godaddy" => Ok(ProviderPlatform::Godaddy),
        "namecheap" => Ok(ProviderPlatform::Namecheap),
        "porkbun" => Ok(ProviderPlatform::Porkbun),
        "sedo" => Ok(ProviderPlatform::Sedo),
        "spaceship" => Ok(ProviderPlatform::Spaceship),
        _ => Err(ProviderRuntimeError::InputRejected),
    }
}

pub(crate) fn parse_role(raw: &str) -> Result<ProviderRole, ProviderRuntimeError> {
    match raw {
        "registrar" => Ok(ProviderRole::Registrar),
        "dns" => Ok(ProviderRole::Dns),
        "marketplace" => Ok(ProviderRole::Marketplace),
        "acquisition" => Ok(ProviderRole::Acquisition),
        _ => Err(ProviderRuntimeError::InputRejected),
    }
}

pub(crate) fn slot_plan_from_record(
    record: &ProviderConnectionRecord,
) -> Result<CredentialSlotPlan, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    Ok(CredentialSlotPlan {
        platform,
        connection_id: record.connection_id.clone(),
        connection_incarnation: record.connection_incarnation_id.clone(),
        connection_digest: sha256_hex(record.connection_id.as_bytes()),
        generation: record.credential_generation,
        public_proof: record
            .credential_proof
            .clone()
            .ok_or(ProviderRuntimeError::CredentialRejected)?,
        expected_account_fingerprint: record.account_fingerprint.clone(),
    })
}

pub(crate) fn binding_from_record(
    record: &ProviderConnectionRecord,
) -> Result<ProviderStoredCredentialBinding, ProviderRuntimeError> {
    let public_proof = record
        .credential_proof
        .clone()
        .ok_or(ProviderRuntimeError::CredentialRejected)?;
    ProviderStoredCredentialBinding::new(
        record.connection_incarnation_id.clone(),
        sha256_hex(record.connection_id.as_bytes()),
        Some(record.credential_generation),
        public_proof,
    )
    .map_err(|_| ProviderRuntimeError::CredentialRejected)
}

pub(crate) fn record_roles(
    record: &ProviderConnectionRecord,
) -> Result<Vec<ProviderRole>, ProviderRuntimeError> {
    record.roles.iter().map(|r| parse_role(r)).collect()
}

pub(crate) fn admit_record_execution(
    host: &DesktopLocalHost,
    admission: &DesktopNativeCloudAdmission,
    record: &ProviderConnectionRecord,
    execution: ProviderExecution,
) -> Result<ProviderAdmission, ProviderRuntimeError> {
    let platform = parse_platform(&record.platform)?;
    let roles = record_roles(record)?;
    let binding = binding_from_record(record)?;
    host.admit_provider_execution(admission, platform, execution, &roles, Some(binding))
        .map_err(ProviderRuntimeError::from_host)
}

pub(crate) fn make_adapter_guard<'a>(
    host: &'a DesktopLocalHost,
    admission: &'a DesktopNativeCloudAdmission,
    cancel: &'a NativeCloudCancelFence,
) -> Box<AdapterGuard<'a>> {
    Box::new(move || {
        if cancel.is_cancelled() || host.recheck_native_cloud(admission).is_err() {
            return Err(AdapterError::AuthorityStale);
        }
        Ok(())
    })
}

pub(crate) fn make_credential_guard<'a>(
    host: &'a DesktopLocalHost,
    admission: &'a DesktopNativeCloudAdmission,
    cancel: &'a NativeCloudCancelFence,
) -> Box<CredentialGuard<'a>> {
    Box::new(move || {
        if cancel.is_cancelled() || host.recheck_native_cloud(admission).is_err() {
            return Err(ProviderCredentialCustodyError::AuthorityStale);
        }
        Ok(())
    })
}
