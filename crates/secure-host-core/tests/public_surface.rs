use gooddealer_secure_host_core::{
    AdapterContext, AdapterError, AdapterRegistry, AliyunTaskStatus, CredentialSlotPlan,
    DnsZoneProvisionAdapter, MarketplaceListingWriteAdapter, ProviderCredentialCustodyError,
    ProviderSecret, RegistrarNameserverAdapter, VerifiedLocalWorkspaceBindingParams,
};

fn name_v2_adapter_surface(
    _registry: Option<&AdapterRegistry>,
    _context: Option<AdapterContext<'_>>,
    _error: Option<AdapterError>,
    _aliyun_status: Option<AliyunTaskStatus>,
    _dns_provision: Option<&dyn DnsZoneProvisionAdapter>,
    _marketplace_write: Option<&dyn MarketplaceListingWriteAdapter>,
    _registrar_ns: Option<&dyn RegistrarNameserverAdapter>,
) {
}

fn name_v2_credential_surface(
    _plan: Option<&CredentialSlotPlan>,
    _secret: Option<&ProviderSecret>,
    _error: Option<ProviderCredentialCustodyError>,
) {
}

fn name_workspace_binding_params(_params: Option<&VerifiedLocalWorkspaceBindingParams<'_>>) {}

#[test]
fn external_consumer_can_compile_the_nonsecret_public_surface() {
    name_v2_adapter_surface(None, None, None, None, None, None, None);
    name_v2_credential_surface(None, None, None);
    name_workspace_binding_params(None);
}

#[test]
fn gdbk_parser_key_registry_and_plaintext_port_are_not_public_exports() {
    let public_surface = include_str!("../src/lib.rs")
        .lines()
        .filter(|line| !line.trim_start().starts_with("//!"))
        .collect::<Vec<_>>()
        .join("\n");
    for forbidden in [
        "pub use backup_container",
        "DesktopBackupHost",
        "DesktopBackupExportSession",
        "DesktopBackupRestoreSession",
        "DesktopBackupExportStatus",
        "DesktopBackupRestoreStatus",
        "DesktopVerifiedBackupArtifact",
        "DesktopBackupError",
        "DesktopBackupBinding",
        "DesktopBackupCiphertext",
        "DesktopBackupContainer",
        "DesktopBackupExportInput",
        "ActiveBackupOperation",
        "BackupArtifactAdmission",
        "BackupExportOperation",
        "BackupOperationError",
        "SealedBackupFrame",
        "BackupContainerHost",
        "BackupKekRegistry",
        "BackupManifest",
        "ExportRequest",
        "SealedBackupArtifact",
        "VerifiedArtifact",
        "BindingDigests",
        "inspect_guarded",
        "load_installation",
    ] {
        assert!(
            !public_surface.contains(forbidden),
            "Host-private backup container symbol leaked: {forbidden}"
        );
    }
}

#[test]
fn database_key_custody_is_not_a_secure_host_core_capability() {
    let public_surface = include_str!("../src/lib.rs")
        .lines()
        .filter(|line| !line.trim_start().starts_with("//!"))
        .collect::<Vec<_>>()
        .join("\n");
    let source_files = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src"))
        .expect("secure-host source directory")
        .map(|entry| {
            entry
                .expect("secure-host source entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect::<Vec<_>>();
    assert!(
        !source_files
            .iter()
            .any(|name| name == "local_database_key.rs")
    );
    for forbidden in [
        "mod local_database_key",
        "LocalDatabaseKeyError",
        "LocalDatabaseKeyMaterial",
        "LocalDatabaseSlot",
        "LocalDatabaseSlotKeyRef",
        "SlotKeyCapability",
        "generate_local_database_key",
        "generate_slot_key",
        "load_local_database_key",
        "load_slot_key",
        "retire_slot_key",
        "slot_key_capability",
    ] {
        assert!(
            !public_surface.contains(forbidden),
            "database-key capability leaked from secure-host-core: {forbidden}"
        );
    }
}
