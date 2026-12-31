use std::{io::Write, sync::atomic::Ordering};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    OfflineDataset, PortableArtifactRejected, PortableConnectionSummary,
    PortableCredentialRestoreSummary, PortableVaultCredentialEntry, RecoveryMaterial, Selection,
    codec,
    native_file::{Publication, SelectedPath},
    vault_port,
};
use crate::desktop_local_host::{
    BusinessDatabaseError, DesktopBackupError, DesktopLocalHost, DesktopLocalHostError,
    RuntimeRestriction, WorkspaceAuthorityKind, WorkspaceAuthorityState, current_unix_seconds,
    format_timestamp, hex_digest, map_database_error, random_identifier,
    restore::{
        PortableImportDisposition, PortableImportRow, RestoreAuthoritySnapshot, RestoreRequest,
    },
    source::ALLOWLIST_VERSION,
};
use crate::portfolio_projection::DomainAssetProjectionRow;

#[derive(Clone, Copy, Deserialize)]
enum Locale {
    #[serde(rename = "zh-CN")]
    Zh,
    #[serde(rename = "en-US")]
    En,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Create {
        locale: Locale,
        #[serde(default)]
        include_provider_credentials: bool,
    },
    Open {
        locale: Locale,
    },
    Page {
        view_id: String,
        after: String,
    },
    Export {
        locale: Locale,
        view_id: String,
    },
    PreviewImport {
        view_id: String,
        #[serde(default)]
        fill_missing_fields: bool,
        #[serde(default)]
        restore_provider_credentials: bool,
    },
    ImportPage {
        plan_id: String,
        after: String,
    },
    ApplyImport {
        plan_id: String,
    },
    CancelImport {
        plan_id: String,
    },
    Close {
        view_id: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    schema_version: u8,
    intent: Action,
}

#[allow(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde skip_serializing_if passes reference"
)]
fn is_zero(value: &usize) -> bool {
    *value == 0
}

#[derive(Serialize)]
#[serde(
    tag = "state",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Response {
    Opened {
        view_id: String,
        created_at: String,
        rows: Vec<DomainAssetProjectionRow>,
        next: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        connections: Vec<PortableConnectionSummary>,
    },
    ImportPreview {
        plan_id: String,
        rows: Vec<PortableImportRow>,
        next: Option<String>,
        additions: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        filled: Option<std::num::NonZeroUsize>,
        #[serde(skip_serializing_if = "is_zero")]
        restorable_credentials: usize,
        total: usize,
    },
    ImportApplied {
        additions: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        filled: Option<std::num::NonZeroUsize>,
        #[serde(skip_serializing_if = "Option::is_none")]
        provider_restore: Option<PortableCredentialRestoreSummary>,
    },
    ImportCancelled,
    Cancelled,
    Closed,
    BackupSaved,
    MaterialSaved,
    ExportSaved,
    PublicationUnknown,
}

impl DesktopLocalHost {
    /// Runs a bounded portable backup intent. File selection, recovery material and artifact
    /// publication stay within this aggregate. Opening a backup needs no workspace authority.
    ///
    /// # Errors
    /// Rejects malformed intents, invalid or stale selections, failed authentication or I/O, and
    /// creation after current workspace export authority is lost.
    pub fn portable_backup(&self, wire: &[u8]) -> Result<Value, DesktopBackupError> {
        let request = parse(wire)?;
        let mut selection = self
            .portable_backup_selection
            .try_lock()
            .map_err(|_| DesktopBackupError::OperationRejected)?;
        let response = match request.intent {
            Action::Create {
                locale,
                include_provider_credentials,
            } => self.create_portable_backup(locale, include_provider_credentials)?,
            Action::Open { locale } => selection.open(locale)?,
            Action::Page { view_id, after } => {
                selection.get(&view_id)?.page(view_id, Some(&after))?
            }
            Action::Export { locale, view_id } => selection.get(&view_id)?.export(locale)?,
            Action::PreviewImport {
                view_id,
                fill_missing_fields,
                restore_provider_credentials,
            } => self.preview_portable_import(
                &mut selection,
                &view_id,
                fill_missing_fields,
                restore_provider_credentials,
            )?,
            Action::ImportPage { plan_id, after } => {
                self.page_portable_import(&selection, &plan_id, &after)?
            }
            Action::ApplyImport { plan_id } => self.apply_portable_import(&selection, &plan_id)?,
            Action::CancelImport { plan_id } => {
                let _ = selection.get_import_plan(&plan_id)?;
                selection.import_plan = None;
                Response::ImportCancelled
            }
            Action::Close { view_id } => {
                let _ = selection.get(&view_id)?;
                selection.opened = None;
                selection.import_plan = None;
                Response::Closed
            }
        };
        serde_json::to_value(response).map_err(|_| DesktopBackupError::StorageRejected)
    }

    fn create_portable_backup(
        &self,
        locale: Locale,
        include_provider_credentials: bool,
    ) -> Result<Response, DesktopBackupError> {
        // The authority epoch is captured before presenting the dialogs and checked again after
        // they close. Nothing from the old workspace can be exported under a replacement Grant.
        let epoch = {
            let state = self
                .authority_publication
                .lock()
                .map_err(|_| DesktopBackupError::StorageRejected)?;
            self.require_portable_export(&state, state.applied_authority_epoch)?;
            state.applied_authority_epoch
        };
        let Some(artifact) = select(locale, FilePurpose::SaveArtifact)? else {
            return Ok(Response::Cancelled);
        };
        let Some(key_file) = select(locale, FilePurpose::SaveMaterial)? else {
            return Ok(Response::Cancelled);
        };
        self.write_portable_backup(epoch, &artifact, &key_file, include_provider_credentials)
    }

    /// Admits read-only portable backup export (including optional encrypted provider vault
    /// snapshot) under either `Active` authority or an unexpired `VerifiedLocalContinuation`.
    ///
    /// # Errors
    ///
    /// Rejects `Standby`, locked, expired, or uninitialized workspace authority.
    pub fn begin_portable_export_epoch(&self) -> Result<u64, DesktopBackupError> {
        let state = self
            .authority_publication
            .lock()
            .map_err(|_| DesktopBackupError::StorageRejected)?;
        self.require_portable_export(&state, state.applied_authority_epoch)?;
        Ok(state.applied_authority_epoch)
    }

    /// Rechecks that the previously admitted portable export `epoch` remains authorized.
    ///
    /// # Errors
    ///
    /// Fails closed when authority transitions, locks, expires, or changes epoch.
    pub fn recheck_portable_export_epoch(&self, epoch: u64) -> Result<(), DesktopBackupError> {
        let state = self
            .authority_publication
            .lock()
            .map_err(|_| DesktopBackupError::StorageRejected)?;
        self.require_portable_export(&state, epoch)
    }

    fn require_portable_export(
        &self,
        state: &WorkspaceAuthorityState,
        epoch: u64,
    ) -> Result<(), DesktopBackupError> {
        let authority = state
            .authority
            .as_ref()
            .ok_or(DesktopBackupError::AuthorityRejected)?;
        let admitted = match (state.restriction, authority.kind) {
            (RuntimeRestriction::Active, WorkspaceAuthorityKind::Active) => true,
            (
                RuntimeRestriction::CommercialReadOnly,
                WorkspaceAuthorityKind::VerifiedLocalContinuation,
            ) => {
                let now = current_unix_seconds()?;
                state.continuity.is_some()
                    && state
                        .verified_continuation
                        .as_ref()
                        .is_some_and(|proof| proof.is_current_at(now))
            }
            _ => false,
        };
        if !admitted || self.installation_context_gate.load(Ordering::Acquire) {
            return Err(DesktopBackupError::AuthorityRejected);
        }
        self.require_captured_epoch(state, epoch, false)
    }

    fn write_portable_backup(
        &self,
        epoch: u64,
        artifact: &SelectedPath,
        key_file: &SelectedPath,
        include_provider_credentials: bool,
    ) -> Result<Response, DesktopBackupError> {
        if artifact.same_destination(key_file).map_err(file_error)? {
            return Err(DesktopBackupError::OperationRejected);
        }
        let (projection, active_connections) = {
            let state = self
                .authority_publication
                .lock()
                .map_err(|_| DesktopBackupError::StorageRejected)?;
            self.require_portable_export(&state, epoch)?;
            let mut runtime = self
                .runtime_state
                .lock()
                .map_err(|_| DesktopBackupError::StorageRejected)?;
            let business = runtime
                .as_mut()
                .ok_or(DesktopBackupError::AuthorityRejected)?
                .business
                .database_for_backup_mut();
            let projection = business
                .backup_source()
                .snapshot()
                .map_err(map_database_error)?;
            let connections = business
                .list_provider_connections()
                .map_err(map_database_error)?
                .into_iter()
                .filter(|record| {
                    record.lifecycle_status == "active" && record.credential_use_state == "active"
                })
                .collect::<Vec<_>>();
            drop(runtime);
            if state
                .authority
                .as_ref()
                .map(|authority| authority.workspace_id.as_str())
                != Some(projection.workspace_id())
            {
                return Err(DesktopBackupError::AuthorityRejected);
            }
            (projection, connections)
        };
        // Release `authority_publication` and `runtime_state` before invoking the vault port so
        // its native adapter can call `host.begin_portable_export_epoch()` without deadlocking.
        let vault_bytes =
            self.collect_vault_bytes(&active_connections, include_provider_credentials)?;

        let state = self
            .authority_publication
            .lock()
            .map_err(|_| DesktopBackupError::StorageRejected)?;
        let check = || self.require_portable_export(&state, epoch);
        check()?;
        let material = RecoveryMaterial::generate().map_err(file_error)?;
        let created_at = u64::try_from(current_unix_seconds()?)
            .map_err(|_| DesktopBackupError::OperationRejected)?;
        let ciphertext = codec::seal_v3(
            &material,
            codec::Manifest {
                created_at,
                allowlist_version: ALLOWLIST_VERSION,
                projection_digest: *projection.source_proof_digest(),
            },
            &projection.data_frames(),
            vault_bytes.as_deref().map(Vec::as_slice),
        )
        .map_err(file_error)?;
        drop(vault_bytes);
        let encoded = material.encode().map_err(file_error)?;
        check()?;
        let fence = || check().map_err(|_| PortableArtifactRejected);
        if key_file
            .publish(encoded.as_ref(), fence)
            .map_err(file_error)?
            != Publication::Durable
        {
            return Ok(Response::PublicationUnknown);
        }
        // The encrypted backup is published only after durable recovery material exists. When
        // the second destination fails, keep the first file and report that exact partial result.
        Ok(match artifact.publish(&ciphertext, fence) {
            Ok(Publication::Durable) => Response::BackupSaved,
            Ok(Publication::OutcomeUnknown) => Response::PublicationUnknown,
            Err(_) => Response::MaterialSaved,
        })
    }

    fn collect_vault_bytes(
        &self,
        active_connections: &[crate::ProviderConnectionRecord],
        include_provider_credentials: bool,
    ) -> Result<Option<zeroize::Zeroizing<Vec<u8>>>, DesktopBackupError> {
        let vault_entries: Vec<PortableVaultCredentialEntry> = if include_provider_credentials {
            if active_connections.is_empty() {
                Vec::new()
            } else {
                let port = self
                    .portable_credential_vault
                    .get()
                    .ok_or(DesktopBackupError::OperationRejected)?;
                let entries = port.snapshot_credentials(active_connections)?;
                if entries.len() != active_connections.len()
                    || entries
                        .iter()
                        .any(|entry| entry.credential_payload.is_none())
                {
                    return Err(DesktopBackupError::OperationRejected);
                }
                entries
            }
        } else {
            active_connections
                .iter()
                .map(|record| PortableVaultCredentialEntry {
                    platform: record.platform.clone(),
                    display_label: record.display_label.clone(),
                    roles: record.roles.clone(),
                    credential_payload: None,
                })
                .collect()
        };
        if vault_entries.is_empty() {
            Ok(None)
        } else {
            vault_port::encode_vault_bytes(&vault_entries)
                .map(Some)
                .map_err(file_error)
        }
    }
}

pub(super) struct ImportPlan {
    id: String,
    view_id: String,
    epoch: u64,
    authority_digest: [u8; 32],
    workspace_id: String,
    revision: u64,
    rows: Vec<PortableImportRow>,
    fill_missing_fields: bool,
    restore_provider_credentials: bool,
    restorable_credentials: usize,
}

impl ImportPlan {
    fn count(&self, disposition: PortableImportDisposition) -> usize {
        self.rows
            .iter()
            .filter(|row| row.disposition == disposition)
            .count()
    }

    fn fill_count(&self) -> Option<std::num::NonZeroUsize> {
        std::num::NonZeroUsize::new(self.count(PortableImportDisposition::FillMissingFields))
    }

    fn page(&self, after: Option<&str>) -> Result<Response, DesktopBackupError> {
        let start = if let Some(after) = after {
            self.rows
                .binary_search_by(|row| row.entity_id.as_str().cmp(after))
                .map_err(|_| DesktopBackupError::OperationRejected)?
                + 1
        } else {
            0
        };
        let end = start
            .saturating_add(PAGE_SIZE as usize)
            .min(self.rows.len());
        let rows = &self.rows[start..end];
        Ok(Response::ImportPreview {
            plan_id: self.id.clone(),
            next: (end < self.rows.len()).then(|| self.rows[end - 1].entity_id.clone()),
            additions: self.count(PortableImportDisposition::Add),
            filled: self.fill_count(),
            restorable_credentials: self.restorable_credentials,
            total: self.rows.len(),
            rows: rows.to_vec(),
        })
    }

    fn require_current(
        &self,
        epoch: u64,
        digest: &[u8; 32],
        workspace_id: &str,
    ) -> Result<(), BusinessDatabaseError> {
        if self.epoch != epoch
            || &self.authority_digest != digest
            || self.workspace_id != workspace_id
        {
            return Err(BusinessDatabaseError::MutationStale);
        }
        Ok(())
    }
}

impl DesktopLocalHost {
    fn preview_portable_import(
        &self,
        selection: &mut Selection,
        view_id: &str,
        fill_missing_fields: bool,
        restore_provider_credentials: bool,
    ) -> Result<Response, DesktopBackupError> {
        let offline = selection.get(view_id)?;
        let candidate = offline.import_candidate(view_id).map_err(file_error)?;
        let restorable_credentials = if restore_provider_credentials {
            offline
                .connections()
                .map_err(file_error)?
                .into_iter()
                .filter(|conn| conn.has_credential)
                .count()
        } else {
            0
        };
        let id = random_identifier("portable-import")?;
        let plan = self
            .with_authorized_business(false, |runtime, authority, epoch, restriction| {
                if restriction != RuntimeRestriction::Active {
                    return Err(BusinessDatabaseError::MutationStale);
                }
                let database = runtime.database_for_backup_mut();
                if database.workspace_id() != authority.workspace_id {
                    return Err(BusinessDatabaseError::WorkspaceRejected);
                }
                let (revision, rows) =
                    database.preview_portable_import(&candidate, fill_missing_fields)?;
                Ok(ImportPlan {
                    id,
                    view_id: view_id.to_owned(),
                    epoch,
                    authority_digest: authority.digest,
                    workspace_id: authority.workspace_id.clone(),
                    revision,
                    rows,
                    fill_missing_fields,
                    restore_provider_credentials,
                    restorable_credentials,
                })
            })
            .map_err(import_host_error)?;
        let response = plan.page(None)?;
        selection.import_plan = Some(plan);
        Ok(response)
    }

    fn page_portable_import(
        &self,
        selection: &Selection,
        plan_id: &str,
        after: &str,
    ) -> Result<Response, DesktopBackupError> {
        let plan = selection.get_import_plan(plan_id)?;
        self.with_authorized_business(false, |_, authority, epoch, restriction| {
            if restriction != RuntimeRestriction::Active {
                return Err(BusinessDatabaseError::MutationStale);
            }
            plan.require_current(epoch, &authority.digest, &authority.workspace_id)
        })
        .map_err(import_host_error)?;
        plan.page(Some(after))
    }

    fn apply_portable_import(
        &self,
        selection: &Selection,
        plan_id: &str,
    ) -> Result<Response, DesktopBackupError> {
        let plan = selection.get_import_plan(plan_id)?;
        let additions = plan.count(PortableImportDisposition::Add);
        let filled = plan.fill_count();
        let domain_changes = additions + filled.map_or(0, std::num::NonZeroUsize::get);
        let should_restore_creds =
            plan.restore_provider_credentials && plan.restorable_credentials > 0;
        if domain_changes == 0 && !should_restore_creds {
            return Err(DesktopBackupError::OperationRejected);
        }
        let offline = selection.get(&plan.view_id)?;
        let candidate = offline
            .import_candidate(&plan.view_id)
            .map_err(file_error)?;
        if domain_changes > 0 {
            self.with_authorized_business(true, |runtime, authority, epoch, _| {
                plan.require_current(epoch, &authority.digest, &authority.workspace_id)?;
                let has_generation_capacity = runtime.has_read_generation_capacity();
                let database = runtime.database_for_backup_mut();
                if database.workspace_id() != authority.workspace_id {
                    return Err(BusinessDatabaseError::WorkspaceRejected);
                }
                let snapshot = RestoreAuthoritySnapshot {
                    authority_snapshot_digest: hex_digest(&authority.digest),
                    source_device_id: authority.device_id.clone(),
                    active_lease_epoch: authority.lease_epoch,
                    committed_at: format_timestamp(
                        current_unix_seconds().map_err(|_| BusinessDatabaseError::MutationStale)?,
                    ),
                };
                let request = RestoreRequest {
                    operation_id: plan_id,
                    expected_current_revision: plan.revision,
                    expected_candidate_set_version: candidate.candidate_set_version,
                    expected_authority_snapshot_digest: &snapshot.authority_snapshot_digest,
                };
                let receipt = database.import_portable_backup_guarded(
                    &candidate,
                    &request,
                    &plan.rows,
                    plan.fill_missing_fields,
                    &snapshot,
                    |replay| {
                        if !replay && !has_generation_capacity {
                            return Err(BusinessDatabaseError::SequenceExhausted);
                        }
                        self.require_business_commit_fence(epoch, authority)
                    },
                )?;
                if receipt.disposition == "committed" {
                    runtime.advance_read_generation_after_sync_commit();
                }
                Ok(())
            })
            .map_err(import_host_error)?;
        } else {
            self.with_authorized_business(false, |_, authority, epoch, restriction| {
                if restriction != RuntimeRestriction::Active {
                    return Err(BusinessDatabaseError::MutationStale);
                }
                plan.require_current(epoch, &authority.digest, &authority.workspace_id)
            })
            .map_err(import_host_error)?;
        }
        // All `DesktopLocalHost` locks are released before invoking the vault port so its native
        // adapter can call `host.begin_native_cloud_run()` without deadlocking.
        let provider_restore = if should_restore_creds {
            let credential_entries = offline
                .vault_entries()
                .map_err(file_error)?
                .into_iter()
                .filter(|entry| entry.credential_payload.is_some())
                .collect::<Vec<_>>();
            let port = self
                .portable_credential_vault
                .get()
                .ok_or(DesktopBackupError::OperationRejected)?;
            Some(port.restore_credentials(&credential_entries)?)
        } else {
            None
        };
        Ok(Response::ImportApplied {
            additions,
            filled,
            provider_restore,
        })
    }
}

fn import_host_error(error: DesktopLocalHostError) -> DesktopBackupError {
    match error {
        DesktopLocalHostError::AuthorityRejected => DesktopBackupError::AuthorityRejected,
        _ => DesktopBackupError::OperationRejected,
    }
}

impl Selection {
    fn open(&mut self, locale: Locale) -> Result<Response, DesktopBackupError> {
        let Some(artifact) = select(locale, FilePurpose::OpenArtifact)? else {
            return Ok(Response::Cancelled);
        };
        let Some(material) = select(locale, FilePurpose::OpenMaterial)? else {
            return Ok(Response::Cancelled);
        };
        self.open_files(&artifact, &material)
    }

    fn open_files(
        &mut self,
        artifact: &SelectedPath,
        material: &SelectedPath,
    ) -> Result<Response, DesktopBackupError> {
        let material = material
            .read_bounded(codec::MATERIAL_LENGTH)
            .map_err(file_error)?;
        let material = RecoveryMaterial::parse(material.as_slice()).map_err(file_error)?;
        let bytes = artifact.read_artifact().map_err(file_error)?;
        let offline = OfflineDataset::open(&material, bytes.as_slice()).map_err(file_error)?;
        let view = random_identifier("portable")?;
        let first = offline.page(view.clone(), None)?;
        self.opened = Some((view, offline));
        self.import_plan = None;
        Ok(first)
    }

    fn get(&self, view_id: &str) -> Result<&OfflineDataset, DesktopBackupError> {
        match self.opened.as_ref() {
            Some((id, offline)) if id == view_id => Ok(offline),
            _ => Err(DesktopBackupError::OperationRejected),
        }
    }

    fn get_import_plan(&self, plan_id: &str) -> Result<&ImportPlan, DesktopBackupError> {
        match self.import_plan.as_ref() {
            Some(plan) if plan.id == plan_id => Ok(plan),
            _ => Err(DesktopBackupError::OperationRejected),
        }
    }
}

const PAGE_SIZE: u32 = 50;

impl OfflineDataset {
    fn page(&self, view_id: String, after: Option<&str>) -> Result<Response, DesktopBackupError> {
        let mut rows = self.read(after, PAGE_SIZE + 1).map_err(file_error)?;
        let next = if rows.len() > PAGE_SIZE as usize {
            rows.pop();
            rows.last().map(|row| row.entity_id.clone())
        } else {
            None
        };
        Ok(Response::Opened {
            view_id,
            created_at: format_timestamp(
                i64::try_from(self.created_at).map_err(|_| DesktopBackupError::ArtifactRejected)?,
            ),
            rows,
            next,
            connections: self.connections().map_err(file_error)?,
        })
    }

    fn export(&self, locale: Locale) -> Result<Response, DesktopBackupError> {
        let Some(destination) = select(locale, FilePurpose::SaveCopy)? else {
            return Ok(Response::Cancelled);
        };
        Ok(
            match destination
                .publish_with(|out| self.write_copy(out), || Ok(()))
                .map_err(file_error)?
            {
                Publication::Durable => Response::ExportSaved,
                Publication::OutcomeUnknown => Response::PublicationUnknown,
            },
        )
    }

    fn write_copy(&self, out: &mut dyn Write) -> Result<(), PortableArtifactRejected> {
        out.write_all(b"{\"schemaVersion\":1,\"domains\":[")
            .map_err(|_| PortableArtifactRejected)?;
        let mut after = None::<String>;
        loop {
            let rows = self.read(after.as_deref(), PAGE_SIZE)?;
            if rows.is_empty() {
                break;
            }
            for row in rows {
                if after.is_some() {
                    out.write_all(b",").map_err(|_| PortableArtifactRejected)?;
                }
                serde_json::to_writer(&mut *out, &row).map_err(|_| PortableArtifactRejected)?;
                after = Some(row.entity_id);
            }
        }
        out.write_all(b"]}\n").map_err(|_| PortableArtifactRejected)
    }
}

#[derive(Clone, Copy)]
enum FilePurpose {
    OpenArtifact,
    OpenMaterial,
    SaveArtifact,
    SaveMaterial,
    SaveCopy,
}

fn select(
    locale: Locale,
    purpose: FilePurpose,
) -> Result<Option<SelectedPath>, DesktopBackupError> {
    use FilePurpose::{OpenArtifact, OpenMaterial, SaveArtifact, SaveCopy, SaveMaterial};
    let (en, zh, extension, name) = match purpose {
        OpenArtifact => (
            "Open GoodDealer backup",
            "打开 GoodDealer 备份",
            "gdbk",
            None,
        ),
        OpenMaterial => (
            "Open separate recovery key",
            "打开单独保存的恢复密钥",
            "gdkey",
            None,
        ),
        SaveArtifact => (
            "Save encrypted GoodDealer backup",
            "保存 GoodDealer 加密备份",
            "gdbk",
            Some("GoodDealer.gdbk"),
        ),
        SaveMaterial => (
            "Save recovery key separately",
            "单独保存恢复密钥",
            "gdkey",
            Some("GoodDealer-recovery.gdkey"),
        ),
        SaveCopy => (
            "Export readable domain data as JSON",
            "导出可直接读取的域名 JSON",
            "json",
            Some("GoodDealer-domains.json"),
        ),
    };
    let title = match locale {
        Locale::En => en,
        Locale::Zh => zh,
    };
    let selection = super::dialog::choose(title, extension, name).map_err(file_error)?;
    selection
        .map(|path| SelectedPath::admit(&path).map_err(file_error))
        .transpose()
}

fn file_error(_: PortableArtifactRejected) -> DesktopBackupError {
    DesktopBackupError::ArtifactRejected
}

fn parse(wire: &[u8]) -> Result<Request, DesktopBackupError> {
    if wire.is_empty() || wire.len() > 1_024 {
        return Err(DesktopBackupError::OperationRejected);
    }
    let request: Request =
        serde_json::from_slice(wire).map_err(|_| DesktopBackupError::OperationRejected)?;
    if request.schema_version != 1 {
        return Err(DesktopBackupError::OperationRejected);
    }
    Ok(request)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    use crate::{BusinessDatabase, DomainAssetWrite, LocalDatabaseKey};

    #[test]
    fn ipc_rejects_paths_extra_fields_and_actions_outside_the_backup_workflow() {
        let host = DesktopLocalHost::production_unavailable();
        for wire in [
            r#"{"schemaVersion":2,"intent":{"action":"open","locale":"en-US"}}"#,
            r#"{"schemaVersion":1,"intent":{"action":"open","locale":"en-US","path":"arbitrary"}}"#,
            r#"{"schemaVersion":1,"intent":{"action":"open","locale":"en-US","recoveryKey":"arbitrary"}}"#,
            r#"{"schemaVersion":1,"intent":{"action":"create","locale":"en-US","apiKey":"secret"}}"#,
            r#"{"schemaVersion":1,"intent":{"action":"create","locale":"en-US","credentialPayload":"secret"}}"#,
            r#"{"schemaVersion":1,"intent":{"action":"import","locale":"en-US"}}"#,
            r#"{"schemaVersion":1,"intent":{"action":"preview_import","viewId":"portable-fixture","fillMissingFields":"true"}}"#,
        ] {
            assert_eq!(
                host.portable_backup(wire.as_bytes()),
                Err(DesktopBackupError::OperationRejected)
            );
        }
        assert_eq!(
            host.portable_backup(
                br#"{"schemaVersion":1,"intent":{"action":"create","locale":"en-US"}}"#
            ),
            Err(DesktopBackupError::AuthorityRejected)
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "one test verifies the file pair through source removal and offline close"
    )]
    fn full_host_creation_and_offline_export_after_source_removal() {
        let output = crate::test_tempdir::tempdir().unwrap();
        let select = |name| SelectedPath::admit(&output.path().join(name)).unwrap();
        let artifact = select("fixture.gdbk");
        let key = select("fixture.gdkey");
        {
            let original = crate::test_tempdir::tempdir().unwrap();
            let storage_key = LocalDatabaseKey::from_bytes([0x13; 32]);
            let mut db = BusinessDatabase::open(
                &original.path().join("workspace.db"),
                &storage_key,
                "workspace-local",
            )
            .unwrap();
            for name in ["second.example", "first.example"] {
                db.upsert_domain_asset(
                    name,
                    "2026-11-20T00:00:00Z",
                    &DomainAssetWrite {
                        entity_id: name.into(),
                        note: Some("offline owned content".into()),
                        portfolio_id: None,
                        tags: Vec::new(),
                        target_price: None,
                    },
                )
                .unwrap();
            }
            let host = DesktopLocalHost::development(
                db,
                original.path().join("native-v1"),
                "account-local",
                "workspace-local",
                "device-local",
            )
            .unwrap();
            let epoch = host.transition_requested_epoch.load(Ordering::Acquire);
            host.installation_context_gate
                .store(true, Ordering::Release);
            assert_eq!(
                host.write_portable_backup(epoch, &artifact, &key, false)
                    .err(),
                Some(DesktopBackupError::AuthorityRejected)
            );
            host.installation_context_gate
                .store(false, Ordering::Release);
            assert!(matches!(
                host.write_portable_backup(epoch, &artifact, &key, false),
                Ok(Response::BackupSaved)
            ));
            let partial_key = select("partial.gdkey");
            let saved_artifact = artifact.read_artifact().unwrap();
            assert!(matches!(
                host.write_portable_backup(epoch, &artifact, &partial_key, false),
                Ok(Response::MaterialSaved)
            ));
            assert_eq!(*artifact.read_artifact().unwrap(), *saved_artifact);
            let partial_material = partial_key.read_bounded(codec::MATERIAL_LENGTH).unwrap();
            assert!(RecoveryMaterial::parse(partial_material.as_slice()).is_ok());
            assert_eq!(
                host.write_portable_backup(
                    epoch + 1,
                    &select("stale.gdbk"),
                    &select("stale.gdkey"),
                    false
                )
                .err(),
                Some(DesktopBackupError::AuthorityRejected)
            );
        }
        let host = DesktopLocalHost::production_unavailable();
        let id = {
            let mut selection = host.portable_backup_selection.lock().unwrap();
            let Response::Opened { view_id, rows, .. } =
                selection.open_files(&artifact, &key).unwrap()
            else {
                panic!("missing offline view");
            };
            assert_eq!(rows.len(), 2);
            for invalid_key in ["partial.gdkey", "missing.gdkey"] {
                assert!(matches!(
                    selection.open_files(&artifact, &select(invalid_key)),
                    Err(DesktopBackupError::ArtifactRejected)
                ));
            }
            let destination = select("domains.json");
            let offline = selection.get(&view_id).unwrap();
            assert_eq!(
                destination.publish_with(|out| offline.write_copy(out), || Ok(())),
                Ok(Publication::Durable)
            );
            let read = destination.read_bounded(10_000).unwrap();
            let document: Value = serde_json::from_slice(read.as_slice()).unwrap();
            assert_eq!(document["domains"][0]["entityId"], "first.example");
            assert_eq!(document["domains"][1]["note"], "offline owned content");
            assert!(document.get("workspaceId").is_none());
            assert!(document.get("recoveryKey").is_none());
            view_id
        };
        let wire = serde_json::to_vec(
            &serde_json::json!({"schemaVersion":1,"intent":{"action":"close","viewId":id}}),
        )
        .unwrap();
        assert_eq!(host.portable_backup(&wire).unwrap()["state"], "closed");
        assert_eq!(
            host.portable_backup(&wire),
            Err(DesktopBackupError::OperationRejected)
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "one fixture verifies stale approval, atomic rollback, replay and SQLCipher reopen"
    )]
    fn import_preview_applies_approved_additions_and_fills_with_a_durable_receipt() {
        let files = crate::test_tempdir::tempdir().unwrap();
        let artifact = SelectedPath::admit(&files.path().join("restore.gdbk")).unwrap();
        let key_file = SelectedPath::admit(&files.path().join("restore.gdkey")).unwrap();
        let asset = |domain: &str, note: &str| DomainAssetWrite {
            entity_id: domain.to_owned(),
            note: Some(note.to_owned()),
            portfolio_id: None,
            tags: vec!["recovered".to_owned()],
            target_price: None,
        };
        let time = "2026-11-20T00:00:00Z";
        {
            let source = crate::test_tempdir::tempdir().unwrap();
            let key = LocalDatabaseKey::from_bytes([0x24; 32]);
            let mut database = BusinessDatabase::open(
                &source.path().join("workspace.db"),
                &key,
                "original-workspace",
            )
            .unwrap();
            for domain in [
                "archived.example",
                "conflict.example",
                "fill.example",
                "new.example",
                "second.example",
            ] {
                let mut row = asset(domain, "backup note");
                if domain == "fill.example" {
                    row.target_price = Some(crate::portfolio_projection::Money {
                        currency: "USD".into(),
                        amount: "3000".into(),
                    });
                }
                database.upsert_domain_asset(domain, time, &row).unwrap();
            }
            let host = DesktopLocalHost::development(
                database,
                source.path().join("native"),
                "old-account",
                "original-workspace",
                "old-device",
            )
            .unwrap();
            let epoch = host.transition_requested_epoch.load(Ordering::Acquire);
            assert!(matches!(
                host.write_portable_backup(epoch, &artifact, &key_file, false),
                Ok(Response::BackupSaved)
            ));
        }
        let open = |host: &DesktopLocalHost| {
            let mut selection = host.portable_backup_selection.lock().unwrap();
            let Response::Opened { view_id, .. } =
                selection.open_files(&artifact, &key_file).unwrap()
            else {
                panic!("missing offline view");
            };
            view_id
        };
        let call = |host: &DesktopLocalHost, intent: Value| {
            let wire = serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"intent":intent}))
                .unwrap();
            host.portable_backup(&wire)
        };
        let offline = DesktopLocalHost::production_unavailable();
        let offline_id = open(&offline);
        assert_eq!(
            call(
                &offline,
                serde_json::json!({"action":"preview_import", "viewId":offline_id})
            ),
            Err(DesktopBackupError::AuthorityRejected)
        );

        let target_dir = crate::test_tempdir::tempdir().unwrap();
        let target_path = target_dir.path().join("workspace.db");
        let target_key = LocalDatabaseKey::from_bytes([0x48; 32]);
        {
            let mut target =
                BusinessDatabase::open(&target_path, &target_key, "current-workspace").unwrap();
            target
                .upsert_domain_asset("edited", time, &asset("conflict.example", "current note"))
                .unwrap();
            target
                .upsert_domain_asset(
                    "fill",
                    time,
                    &DomainAssetWrite {
                        note: None,
                        tags: vec!["current label".to_owned()],
                        ..asset("fill.example", "unused")
                    },
                )
                .unwrap();
            target
                .upsert_domain_asset("unrelated", time, &asset("untouched.example", "stay here"))
                .unwrap();
            let created = target
                .create_domain_asset_guarded(
                    "archive-add",
                    "new-device",
                    1,
                    time,
                    &asset("archived.example", "retired"),
                    true,
                    |_| Ok(()),
                    |(), _| Ok(()),
                )
                .unwrap();
            target
                .delete_domain_asset_guarded(
                    "archive-delete",
                    created.local_commit_sequence,
                    "new-device",
                    1,
                    time,
                    "archived.example",
                    true,
                    |_| Ok(()),
                    |(), _| Ok(()),
                )
                .unwrap();
            let host = DesktopLocalHost::development(
                target,
                target_dir.path().join("native"),
                "new-account",
                "current-workspace",
                "new-device",
            )
            .unwrap();
            let view_id = open(&host);
            let preview_intent = serde_json::json!({"action":"preview_import", "viewId":view_id});
            let preview = call(&host, preview_intent.clone()).unwrap();
            assert_eq!(preview["additions"], 2);
            assert!(preview.get("filled").is_none());
            assert_eq!(
                preview["rows"],
                serde_json::json!([
                    {"entityId":"archived.example", "disposition":"blocked_by_asset_history"},
                    {"entityId":"conflict.example", "disposition":"preserve_existing"},
                    {"entityId":"fill.example", "disposition":"preserve_existing"},
                    {"entityId":"new.example", "disposition":"add"},
                    {"entityId":"second.example", "disposition":"add"}
                ])
            );
            let old_id = preview["planId"].clone();
            let merge_intent = serde_json::json!({
                "action":"preview_import", "viewId":view_id, "fillMissingFields":true
            });
            let stale_plan = call(&host, merge_intent.clone()).unwrap()["planId"].clone();
            assert_eq!(
                call(
                    &host,
                    serde_json::json!({"action":"apply_import", "planId":old_id})
                ),
                Err(DesktopBackupError::OperationRejected)
            );
            let edit_fill_note = |mutation: &str, note: Option<String>| {
                host.with_authorized_business(true, |runtime, _, _, _| {
                    runtime.database_for_backup_mut().upsert_domain_asset(
                        mutation,
                        time,
                        &DomainAssetWrite {
                            note,
                            tags: vec!["current label".to_owned()],
                            ..asset("fill.example", "unused")
                        },
                    )
                })
                .unwrap();
            };
            edit_fill_note("fill-after-preview", Some("new current note".into()));
            assert_eq!(
                call(
                    &host,
                    serde_json::json!({"action":"apply_import", "planId":stale_plan})
                ),
                Err(DesktopBackupError::OperationRejected)
            );
            edit_fill_note("clear-for-new-preview", None);
            let preview = call(&host, merge_intent).unwrap();
            assert_eq!(preview["filled"], 1);
            assert_eq!(
                preview["rows"][2],
                serde_json::json!({
                    "entityId":"fill.example", "disposition":"fill_missing_fields",
                    "fill": {"entityId":"fill.example", "note":"backup note", "tags":[], "portfolioId":null,
                        "targetPrice":{"currency":"USD","amount":"3000"}}
                })
            );
            let plan = preview["planId"].clone();
            let apply = serde_json::json!({"action":"apply_import", "planId":plan});
            let writes = || {
                host.with_authorized_business(false, |runtime, _, _, _| {
                runtime.database_for_backup_mut().backup_connection_mut().query_row(
                    "SELECT (SELECT count(*) FROM domain_assets WHERE entity_id IN ('new.example','second.example')),
                        (SELECT count(*) FROM sync_outbox WHERE entity_id IN ('new.example','second.example','fill.example')),
                        (SELECT count(*) FROM domain_asset_desired_state WHERE entity_id='fill.example' AND note IS NOT NULL),
                        (SELECT count(*) FROM business_history_events WHERE event_kind='backup_restore_completed')",
                    [], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?)),
                ).map_err(|_| BusinessDatabaseError::StorageRejected)
            }).unwrap()
            };
            let baseline = writes();
            let epoch = host.transition_requested_epoch.load(Ordering::Acquire);
            host.business_commit_transition_epoch
                .store(epoch + 1, Ordering::Release);
            assert_eq!(
                call(&host, apply.clone()),
                Err(DesktopBackupError::AuthorityRejected)
            );
            host.transition_requested_epoch
                .store(epoch, Ordering::Release);
            assert_eq!(writes(), baseline);
            let applied = serde_json::json!({"state":"import_applied", "additions":2, "filled":1});
            assert_eq!(call(&host, apply.clone()).unwrap(), applied);
            assert_eq!(call(&host, apply).unwrap(), applied);
        }
        let mut target =
            BusinessDatabase::open(&target_path, &target_key, "current-workspace").unwrap();
        let connection = target.backup_connection_mut();
        let count: i64 = connection.query_row(
            "SELECT count(*) FROM sync_outbox o JOIN sync_outbox_local_creations c USING (workspace_id, mutation_id)
                WHERE o.entity_id IN ('new.example', 'second.example') AND o.workspace_id='current-workspace' AND o.source_device_id='new-device'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(count, 2);
        let read = |domain: &str| {
            connection.query_row(
            "SELECT note FROM domain_asset_desired_state d JOIN domain_assets a USING (workspace_id,entity_id)
              WHERE d.entity_id=?1 AND a.deleted_at IS NULL", [domain], |row| row.get::<_,String>(0),
        )
        };
        assert_eq!(read("new.example").unwrap(), "backup note");
        assert_eq!(read("second.example").unwrap(), "backup note");
        assert_eq!(read("conflict.example").unwrap(), "current note");
        assert_eq!(read("fill.example").unwrap(), "backup note");
        assert_eq!(read("untouched.example").unwrap(), "stay here");
        assert!(read("archived.example").is_err());
        let kept: (String, String, i64, i64) = connection.query_row(
            "SELECT p.tags_json,p.target_price_amount,a.entity_generation,
                    (SELECT count(*) FROM sync_outbox_local_creations c JOIN sync_outbox o USING(workspace_id,mutation_id)
                        WHERE o.entity_id='fill.example')
               FROM portfolio_domain_assets p JOIN domain_assets a USING(workspace_id,entity_id)
               WHERE p.entity_id='fill.example'",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).unwrap();
        assert_eq!(kept, (r#"["current label"]"#.into(), "3000".into(), 1, 0));
        let receipts: i64 = connection.query_row("SELECT count(*) FROM business_history_events WHERE event_kind='backup_restore_completed'", [], |row| row.get(0)).unwrap();
        assert_eq!(receipts, 1);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn seed_investor_portable_backup(artifact: &SelectedPath, key_file: &SelectedPath) {
        let src = crate::test_tempdir::tempdir().unwrap();
        let mut db = BusinessDatabase::open(
            &src.path().join("workspace.db"),
            &LocalDatabaseKey::from_bytes([0x31; 32]),
            "source-workspace",
        )
        .unwrap();
        for (domain, note, tag, usd) in [
            ("aie.cc", "Cloudflare test domain", "cloudflare", "8888"),
            ("biteyou.com", "Dual-market baseline", "dual-market", "2000"),
        ] {
            db.upsert_domain_asset(
                domain,
                "2026-12-10T00:00:00Z",
                &DomainAssetWrite {
                    entity_id: domain.to_owned(),
                    note: Some(note.to_owned()),
                    portfolio_id: None,
                    tags: vec![tag.to_owned()],
                    target_price: Some(crate::portfolio_projection::Money {
                        currency: "USD".into(),
                        amount: usd.into(),
                    }),
                },
            )
            .unwrap();
        }
        let src_host = DesktopLocalHost::development(
            db,
            src.path().join("native"),
            "acct-live",
            "source-workspace",
            "device-src",
        )
        .unwrap();
        let epoch = src_host.transition_requested_epoch.load(Ordering::Acquire);
        assert!(matches!(
            src_host.write_portable_backup(epoch, artifact, key_file, false),
            Ok(Response::BackupSaved)
        ));
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn portable_backup_roundtrip_exports_and_imports_aie_and_biteyou_metadata_into_fresh_workspace()
    {
        let files = crate::test_tempdir::tempdir().unwrap();
        let artifact = SelectedPath::admit(&files.path().join("investor.gdbk")).unwrap();
        let key_file = SelectedPath::admit(&files.path().join("investor.gdkey")).unwrap();
        seed_investor_portable_backup(&artifact, &key_file);
        let target_dir = crate::test_tempdir::tempdir().unwrap();
        let target_db = BusinessDatabase::open(
            &target_dir.path().join("workspace.db"),
            &LocalDatabaseKey::from_bytes([0x32; 32]),
            "fresh-workspace",
        )
        .unwrap();
        let target_host = DesktopLocalHost::development(
            target_db,
            target_dir.path().join("native"),
            "acct-live",
            "fresh-workspace",
            "device-fresh",
        )
        .unwrap();
        let view_id = {
            let mut selection = target_host.portable_backup_selection.lock().unwrap();
            let Response::Opened { view_id, rows, .. } =
                selection.open_files(&artifact, &key_file).unwrap()
            else {
                panic!("missing offline view");
            };
            assert_eq!(rows.len(), 2);
            view_id
        };
        let call = |intent: Value| {
            let wire = serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"intent":intent}))
                .unwrap();
            target_host.portable_backup(&wire).unwrap()
        };
        let preview = call(serde_json::json!({"action":"preview_import","viewId":view_id}));
        assert_eq!(preview["additions"], 2);
        let applied = call(serde_json::json!({"action":"apply_import","planId":preview["planId"]}));
        assert_eq!(
            applied,
            serde_json::json!({"state":"import_applied","additions":2})
        );

        let lib = target_host
            .read_asset_library(crate::DesktopAssetLibraryReadRequest {
                start_index: 0,
                size: 10,
                query: String::new(),
            })
            .unwrap();
        assert_eq!(lib.total_rows, 2);
        for (domain, note, tag, usd) in [
            ("aie.cc", "Cloudflare test domain", "cloudflare", "8888"),
            ("biteyou.com", "Dual-market baseline", "dual-market", "2000"),
        ] {
            let detail = target_host
                .read_domain_detail(crate::DesktopDomainDetailReadRequest {
                    entity_id: domain.to_owned(),
                })
                .unwrap();
            assert_eq!(detail.asset.note.as_deref(), Some(note));
            assert_eq!(detail.asset.tags, vec![tag.to_owned()]);
            assert_eq!(
                detail.asset.target_price,
                Some(crate::portfolio_projection::Money {
                    currency: "USD".into(),
                    amount: usd.into(),
                })
            );
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "verifies v3 vault snapshot, zero-secret view/export, credential-only restore, manifest-only mode, and fail-closed guards"
    )]
    fn v3_portable_backup_vault_round_trips_credentials_without_leaking_to_renderer_or_json() {
        use std::sync::{Arc, Mutex};
        use zeroize::Zeroizing;

        struct MockVault {
            snapshot_calls: Mutex<usize>,
            restored: Mutex<Vec<PortableVaultCredentialEntry>>,
            fail_snapshot: bool,
        }

        impl super::super::PortableCredentialVaultPort for MockVault {
            fn snapshot_credentials(
                &self,
                connections: &[crate::ProviderConnectionRecord],
            ) -> Result<Vec<PortableVaultCredentialEntry>, DesktopBackupError> {
                *self.snapshot_calls.lock().unwrap() += 1;
                if self.fail_snapshot {
                    return Err(DesktopBackupError::OperationRejected);
                }
                Ok(connections
                    .iter()
                    .map(|c| PortableVaultCredentialEntry {
                        platform: c.platform.clone(),
                        display_label: c.display_label.clone(),
                        roles: c.roles.clone(),
                        credential_payload: Some(Zeroizing::new(
                            format!("secret-payload-for-{}", c.platform).into_bytes(),
                        )),
                    })
                    .collect())
            }

            fn restore_credentials(
                &self,
                entries: &[PortableVaultCredentialEntry],
            ) -> Result<PortableCredentialRestoreSummary, DesktopBackupError> {
                *self.restored.lock().unwrap() = entries.to_vec();
                Ok(PortableCredentialRestoreSummary {
                    restored: entries.len(),
                    already_connected: 0,
                    failed: Vec::new(),
                })
            }
        }

        let seed_source = |dir: &std::path::Path| {
            let mut db = BusinessDatabase::open(
                &dir.join("workspace.db"),
                &LocalDatabaseKey::from_bytes([0x51; 32]),
                "source-ws",
            )
            .unwrap();
            db.upsert_domain_asset(
                "vault-domain",
                "2026-12-25T00:00:00Z",
                &DomainAssetWrite {
                    entity_id: "vault.example".into(),
                    note: Some("owned".into()),
                    portfolio_id: None,
                    tags: vec!["core".into()],
                    target_price: None,
                },
            )
            .unwrap();
            db.connect_provider_connection_guarded(
                &crate::active_workspace::business::ConnectProviderInput {
                    connection_id: "11111111-1111-4111-8111-111111111111",
                    connection_incarnation_id: Some("22222222-2222-4222-8222-222222222222"),
                    platform: "cloudflare",
                    display_label: "Main CF",
                    roles: &["registrar".to_owned(), "dns".to_owned()],
                    granted_capabilities: &[
                        "cloudflare:dns:observe".to_owned(),
                        "cloudflare:registrar:observe".to_owned(),
                    ],
                    account_fingerprint:
                        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                    credential_proof: Some(
                        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    ),
                    validation_status: "valid",
                    at: "2026-12-25T00:00:00Z",
                },
                || Ok(()),
            )
            .unwrap();
            db
        };

        let files = crate::test_tempdir::tempdir().unwrap();
        let artifact = SelectedPath::admit(&files.path().join("vault.gdbk")).unwrap();
        let key_file = SelectedPath::admit(&files.path().join("vault.gdkey")).unwrap();
        let manifest_artifact = SelectedPath::admit(&files.path().join("manifest.gdbk")).unwrap();
        let manifest_key = SelectedPath::admit(&files.path().join("manifest.gdkey")).unwrap();

        // Fail closed when include_provider_credentials=true with active connections and no port.
        {
            let src = crate::test_tempdir::tempdir().unwrap();
            let host = DesktopLocalHost::development(
                seed_source(src.path()),
                src.path().join("native-no-port"),
                "acct",
                "source-ws",
                "dev",
            )
            .unwrap();
            let epoch = host.transition_requested_epoch.load(Ordering::Acquire);
            assert_eq!(
                host.write_portable_backup(epoch, &artifact, &key_file, true)
                    .err(),
                Some(DesktopBackupError::OperationRejected)
            );
            // Manifest-only export still succeeds without a vault port.
            assert!(matches!(
                host.write_portable_backup(epoch, &manifest_artifact, &manifest_key, false),
                Ok(Response::BackupSaved)
            ));
        }

        // Fail closed when vault snapshot errors.
        {
            let src = crate::test_tempdir::tempdir().unwrap();
            let host = DesktopLocalHost::development(
                seed_source(src.path()),
                src.path().join("native-fail-port"),
                "acct",
                "source-ws",
                "dev",
            )
            .unwrap();
            host.attach_portable_credential_vault(Arc::new(MockVault {
                snapshot_calls: Mutex::new(0),
                restored: Mutex::new(Vec::new()),
                fail_snapshot: true,
            }))
            .unwrap();
            let epoch = host.transition_requested_epoch.load(Ordering::Acquire);
            assert_eq!(
                host.write_portable_backup(epoch, &artifact, &key_file, true)
                    .err(),
                Some(DesktopBackupError::OperationRejected)
            );
        }

        // Successful export with encrypted vault.
        {
            let src = crate::test_tempdir::tempdir().unwrap();
            let host = DesktopLocalHost::development(
                seed_source(src.path()),
                src.path().join("native-ok"),
                "acct",
                "source-ws",
                "dev",
            )
            .unwrap();
            let vault = Arc::new(MockVault {
                snapshot_calls: Mutex::new(0),
                restored: Mutex::new(Vec::new()),
                fail_snapshot: false,
            });
            host.attach_portable_credential_vault(Arc::clone(&vault) as _)
                .unwrap();
            assert_eq!(
                host.attach_portable_credential_vault(Arc::clone(&vault) as _),
                Err(DesktopBackupError::OperationRejected)
            );
            let epoch = host.transition_requested_epoch.load(Ordering::Acquire);
            assert!(matches!(
                host.write_portable_backup(epoch, &artifact, &key_file, true),
                Ok(Response::BackupSaved)
            ));
            assert_eq!(*vault.snapshot_calls.lock().unwrap(), 1);
        }

        // Target already has `vault.example` so restore is credential-only (additions=0, filled=0).
        let target_dir = crate::test_tempdir::tempdir().unwrap();
        let mut target_db = BusinessDatabase::open(
            &target_dir.path().join("workspace.db"),
            &LocalDatabaseKey::from_bytes([0x52; 32]),
            "target-ws",
        )
        .unwrap();
        target_db
            .upsert_domain_asset(
                "existing",
                "2026-12-25T00:00:00Z",
                &DomainAssetWrite {
                    entity_id: "vault.example".into(),
                    note: Some("owned".into()),
                    portfolio_id: None,
                    tags: vec!["core".into()],
                    target_price: None,
                },
            )
            .unwrap();
        let target_host = DesktopLocalHost::development(
            target_db,
            target_dir.path().join("native-target"),
            "acct",
            "target-ws",
            "dev-target",
        )
        .unwrap();
        let target_vault = Arc::new(MockVault {
            snapshot_calls: Mutex::new(0),
            restored: Mutex::new(Vec::new()),
            fail_snapshot: false,
        });
        target_host
            .attach_portable_credential_vault(Arc::clone(&target_vault) as _)
            .unwrap();

        let call = |intent: Value| {
            let wire = serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"intent":intent}))
                .unwrap();
            target_host.portable_backup(&wire)
        };

        // Open manifest-only backup: hasCredential must be false.
        {
            let mut sel = target_host.portable_backup_selection.lock().unwrap();
            let resp = sel.open_files(&manifest_artifact, &manifest_key).unwrap();
            let json = serde_json::to_value(resp).unwrap();
            assert_eq!(json["connections"][0]["platform"], "cloudflare");
            assert_eq!(json["connections"][0]["hasCredential"], false);
        }

        // Open vaulted backup: Renderer response and JSON export must never contain secrets.
        let view_id = {
            let mut sel = target_host.portable_backup_selection.lock().unwrap();
            let resp = sel.open_files(&artifact, &key_file).unwrap();
            let json = serde_json::to_value(&resp).unwrap();
            assert!(!json.to_string().contains("secret-payload-for-cloudflare"));
            assert_eq!(json["connections"][0]["platform"], "cloudflare");
            assert_eq!(json["connections"][0]["displayLabel"], "Main CF");
            assert_eq!(json["connections"][0]["hasCredential"], true);
            let Response::Opened { view_id, .. } = resp else {
                panic!("expected opened");
            };
            let copy_dest = SelectedPath::admit(&files.path().join("domains-only.json")).unwrap();
            let offline = sel.get(&view_id).unwrap();
            assert_eq!(
                copy_dest.publish_with(|out| offline.write_copy(out), || Ok(())),
                Ok(Publication::Durable)
            );
            let copy_text =
                String::from_utf8(copy_dest.read_bounded(10_000).unwrap().to_vec()).unwrap();
            assert!(!copy_text.contains("secret-payload-for-cloudflare"));
            assert!(!copy_text.contains("Main CF"));
            view_id
        };

        let preview = call(serde_json::json!({
            "action": "preview_import",
            "viewId": view_id,
            "restoreProviderCredentials": true
        }))
        .unwrap();
        assert_eq!(preview["additions"], 0);
        assert_eq!(preview["restorableCredentials"], 1);

        let applied = call(serde_json::json!({
            "action": "apply_import",
            "planId": preview["planId"]
        }))
        .unwrap();
        assert_eq!(
            applied,
            serde_json::json!({
                "state": "import_applied",
                "additions": 0,
                "providerRestore": {
                    "restored": 1,
                    "alreadyConnected": 0,
                    "failed": []
                }
            })
        );
        let restored = target_vault.restored.lock().unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].platform, "cloudflare");
        assert_eq!(
            restored[0].credential_payload.as_deref().map(Vec::as_slice),
            Some(b"secret-payload-for-cloudflare".as_slice())
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    struct EpochCheckingVault {
        host: std::sync::Arc<DesktopLocalHost>,
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    impl super::super::PortableCredentialVaultPort for EpochCheckingVault {
        fn snapshot_credentials(
            &self,
            connections: &[crate::ProviderConnectionRecord],
        ) -> Result<Vec<PortableVaultCredentialEntry>, DesktopBackupError> {
            let epoch = self.host.begin_portable_export_epoch()?;
            self.host.recheck_portable_export_epoch(epoch)?;
            Ok(connections
                .iter()
                .map(|record| PortableVaultCredentialEntry {
                    platform: record.platform.clone(),
                    display_label: record.display_label.clone(),
                    roles: record.roles.clone(),
                    credential_payload: Some(zeroize::Zeroizing::new(b"cont-secret".to_vec())),
                })
                .collect())
        }

        fn restore_credentials(
            &self,
            _entries: &[PortableVaultCredentialEntry],
        ) -> Result<PortableCredentialRestoreSummary, DesktopBackupError> {
            Err(DesktopBackupError::AuthorityRejected)
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn portable_export_epoch_admits_verified_local_continuation_and_rejects_other_states() {
        use std::sync::Arc;
        let src = crate::test_tempdir::tempdir().unwrap();
        let files = crate::test_tempdir::tempdir().unwrap();
        let mut db = BusinessDatabase::open(
            &src.path().join("workspace.db"),
            &LocalDatabaseKey::from_bytes([0x61; 32]),
            "cont-ws",
        )
        .unwrap();
        db.upsert_domain_asset(
            "cont",
            "2026-12-25T00:00:00Z",
            &DomainAssetWrite {
                entity_id: "continuation.example".into(),
                note: None,
                portfolio_id: None,
                tags: Vec::new(),
                target_price: None,
            },
        )
        .unwrap();
        db.connect_provider_connection_guarded(
            &crate::active_workspace::business::ConnectProviderInput {
                connection_id: "11111111-1111-4111-8111-111111111111",
                connection_incarnation_id: None,
                platform: "cloudflare",
                display_label: "CF Cont",
                roles: &["dns".to_owned()],
                granted_capabilities: &["cloudflare:dns:observe".to_owned()],
                account_fingerprint: &"a".repeat(64),
                credential_proof: None,
                validation_status: "valid",
                at: "2026-12-25T00:00:00Z",
            },
            || Ok(()),
        )
        .unwrap();
        let host = Arc::new(
            DesktopLocalHost::development(
                db,
                src.path().join("native-cont"),
                "acct",
                "cont-ws",
                "dev",
            )
            .unwrap(),
        );
        {
            let mut state = host.authority_publication.lock().unwrap();
            state.restriction = RuntimeRestriction::CommercialReadOnly;
            state.authority.as_mut().unwrap().kind =
                WorkspaceAuthorityKind::VerifiedLocalContinuation;
        }
        host.attach_portable_credential_vault(Arc::new(EpochCheckingVault {
            host: Arc::clone(&host),
        }))
        .unwrap();
        let epoch = host.begin_portable_export_epoch().unwrap();
        assert_eq!(host.recheck_portable_export_epoch(epoch), Ok(()));
        assert_eq!(
            host.recheck_portable_export_epoch(epoch + 1),
            Err(DesktopBackupError::AuthorityRejected)
        );
        let artifact = SelectedPath::admit(&files.path().join("cont.gdbk")).unwrap();
        let key_file = SelectedPath::admit(&files.path().join("cont.gdkey")).unwrap();
        assert!(matches!(
            host.write_portable_backup(epoch, &artifact, &key_file, true),
            Ok(Response::BackupSaved)
        ));

        for (restriction, kind) in [
            (RuntimeRestriction::Standby, WorkspaceAuthorityKind::Standby),
            (
                RuntimeRestriction::SecurityLocked,
                WorkspaceAuthorityKind::Active,
            ),
        ] {
            let mut state = host.authority_publication.lock().unwrap();
            state.restriction = restriction;
            state.authority.as_mut().unwrap().kind = kind;
            drop(state);
            assert_eq!(
                host.begin_portable_export_epoch(),
                Err(DesktopBackupError::AuthorityRejected)
            );
            assert_eq!(
                host.recheck_portable_export_epoch(epoch),
                Err(DesktopBackupError::AuthorityRejected)
            );
        }
    }
}
