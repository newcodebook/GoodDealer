#![deny(unsafe_code)]
#![recursion_limit = "256"]
//! Non-backup native capabilities for the Desktop adapter.
//!
//! `SQLCipher` database-key custody is owned wholly by `gooddealer-local-storage`; no database key,
//! slot, or key-lifecycle primitive is exposed from this crate.
//!
//! ```compile_fail
//! use gooddealer_secure_host_core::LocalDatabaseKeyMaterial;
//! ```
//! ```compile_fail
//! use gooddealer_secure_host_core::{LocalDatabaseSlot, LocalDatabaseSlotKeyRef};
//! ```
//! ```compile_fail
//! use gooddealer_secure_host_core::{generate_local_database_key, load_slot_key, retire_slot_key};
//! ```

#[cfg(windows)]
mod windows_credential_capture;
#[cfg(windows)]
mod windows_custody;
#[cfg(all(test, not(windows)))]
#[path = "windows_custody/format.rs"]
mod windows_custody_format_tests;
#[cfg(windows)]
mod windows_private_files;
#[cfg(all(test, not(windows)))]
#[path = "windows_private_files/protected_acl.rs"]
mod windows_protected_acl_tests;

mod adapters;
mod credentials;
mod desktop_authorization_verifier;
mod desktop_device_directory;
mod desktop_device_identity;
mod desktop_oauth;
#[cfg(target_os = "linux")]
mod linux_credential_capture;
mod local_workspace_binding;
#[cfg(target_os = "macos")]
mod macos_pair_capture;
mod provider_credential_slot;
// ADR-0027 / ADR-0036 platform capability manifest and admission boundary. Crate-private: nothing
// outside the crate reaches `provider_services`, while the protocol mirror test inspects `CATALOG`.
#[allow(dead_code)]
mod provider_services;
#[cfg(target_os = "linux")]
mod secret_service_custody;

pub use adapters::{
    AdapterContext, AdapterError, AdapterGuard, AdapterRegistry, AliyunTaskStatus, BoxFuture,
    DnsImportReceipt, DnsImportRecord, DnsRecordReadAdapter, DnsVerificationTxtAdapter,
    DnsZoneInventoryAdapter, DnsZoneProvisionAdapter, MarketplaceInventoryAdapter,
    MarketplaceListingWriteAdapter, MarketplaceOwnershipChallengeAdapter, MarketplaceWriteReceipt,
    NameserverUpdateReceipt, ProvisionedDnsZone, PublicDelegationProbe, RegistrarInventoryAdapter,
    RegistrarNameserverAdapter, VerificationTxtSpec,
};
pub use credentials::{
    CredentialGuard, CredentialSlotPlan, ProviderCredentialCapture, ProviderCredentialCustodyError,
    ProviderCredentialPlan, ProviderSecret, capture_provider_credential_guarded,
    load_provider_credential_guarded, publish_provider_credential_guarded,
    purge_provider_credential_guarded, rotate_provider_credential_guarded,
};
pub use desktop_authorization_verifier::{
    AuthorizationVerificationKeyError, DesktopAuthorizationCredentialPurpose,
    DesktopAuthorizationVerificationKey, DesktopAuthorizationVerifier,
    parse_desktop_authorization_verifier_registry,
};
pub use desktop_device_directory::{
    DesktopDeviceDirectory, DeviceDirectoryRejected, parse_desktop_device_directory,
    prepare_desktop_device_self_report,
};
pub use desktop_device_identity::{
    DESKTOP_DEVICE_PROOF_DOMAIN, DesktopDeviceIdentity, DesktopDeviceIdentityError,
    DesktopDeviceProofTranscript, load_or_create_desktop_device_identity,
};
pub use desktop_oauth::{
    DesktopAccessToken, DesktopAuthorizationCodeExchange, DesktopOAuthAttempt,
    DesktopOAuthContinuation, DesktopOAuthError, DesktopRefreshRequestId, DesktopRefreshToken,
    clear_desktop_refresh_request_id, clear_desktop_refresh_token, load_desktop_refresh_request_id,
    load_desktop_refresh_token, store_desktop_refresh_request_id, store_desktop_refresh_token,
};
pub use local_workspace_binding::{
    LocalWorkspaceBindingError, VerifiedLocalWorkspaceBinding, VerifiedLocalWorkspaceBindingParams,
    clear_verified_local_workspace_binding, load_verified_local_workspace_binding,
    store_verified_local_workspace_binding,
};

mod native_power;
pub use native_power::{
    NativePowerCommitGuard, NativePowerGate, NativePowerMonitor, NativePowerSnapshot,
    NativePowerUnavailable,
};

mod native_continuous_clock;
pub use native_continuous_clock::{
    NativeContinuousClockError, NativeContinuousClockKind, NativeContinuousClockSample,
    capture_native_continuous_clock,
};
