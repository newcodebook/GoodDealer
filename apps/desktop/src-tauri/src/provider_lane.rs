//! One Native Provider execution slot with independent credential recovery gates.

use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::{
    sync::{Notify, mpsc, watch},
    time::Instant,
};

const ACTIVATION_WINDOW: Duration = Duration::from_mins(1);
const OBSERVATION_WINDOW: Duration = Duration::from_mins(1);
const OBSERVATION_MINIMUM_SPACING: Duration = Duration::from_secs(15);
const OBSERVATION_LIMIT: usize = 4;

// Each durable market capability gets a turn in the same slot.
const DURABLE_MARKET_STEPS: [ProviderOperation; 9] = [
    ProviderOperation::AfternicDelistStep,
    ProviderOperation::AfternicListingWriteStep,
    ProviderOperation::AtomStandardDelistStep,
    ProviderOperation::AtomStandardListingStep,
    ProviderOperation::SedoListingWriteStep,
    ProviderOperation::SellerHubDelistStep,
    ProviderOperation::SellerHubBinStep,
    ProviderOperation::SellerHubCreateStep,
    ProviderOperation::SellerHubDnsStep,
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProviderOperation {
    /// Internal wake only: picks one durable due Afternic item, never receives Renderer plans.
    AfternicDelistStep,
    AfternicListingWriteStep,
    AtomStandardDelistStep,
    AtomStandardListingStep,
    SedoListingWriteStep,
    SellerHubDelistStep,
    SellerHubBinStep,
    SellerHubCreateStep,
    SellerHubDnsStep,
    SellerHubDnsPreview(crate::command_handlers::sellerhub_dns::DnsPreviewOperation),
    AfternicConnect {
        display_label: String,
    },
    AfternicRefresh {
        connection_id: String,
    },
    AfternicRevoke {
        connection_id: String,
    },
    SpaceshipConnect {
        display_label: String,
    },
    SpaceshipRefresh {
        connection_id: String,
    },
    SpaceshipRevoke {
        connection_id: String,
    },
    SellerHubRefresh {
        connection_id: String,
    },
    SellerHubRevoke {
        connection_id: String,
    },
    AliyunConnect {
        display_label: String,
    },
    AliyunRefresh {
        connection_id: String,
    },
    AliyunRevoke {
        connection_id: String,
    },
    GoDaddyConnect {
        display_label: String,
    },
    GoDaddyRefresh {
        connection_id: String,
    },
    GoDaddyRevoke {
        connection_id: String,
    },
    PorkbunConnect {
        display_label: String,
    },
    PorkbunRefresh {
        connection_id: String,
    },
    PorkbunRevoke {
        connection_id: String,
    },
    /// One read-only Zone record read through an inventory connection's key pair.
    PorkbunDnsObserve {
        connection_id: String,
        entity_id: String,
    },
    /// One read-only registry nameserver read through an inventory connection's key pair.
    PorkbunDelegationObserve {
        connection_id: String,
        entity_id: String,
    },
    AtomConnect {
        display_label: String,
    },
    AtomRefresh {
        connection_id: String,
    },
    AtomRevoke {
        connection_id: String,
    },
    Activate {
        connection_id: String,
    },
    Observe {
        connection_id: String,
        entity_id: String,
    },
    CloudflareRegistrarRefresh {
        connection_id: String,
    },
    SedoConnect {
        display_label: String,
    },
    SedoRefresh {
        connection_id: String,
    },
    SedoRevoke {
        connection_id: String,
    },
    CloudflareRegistrarAccountConnect {
        display_label: String,
    },
    CloudflareRegistrarAccountRefresh {
        connection_id: String,
    },
    CloudflareRegistrarAccountRefreshDns {
        connection_id: String,
    },
    CloudflareRegistrarAccountRevoke {
        connection_id: String,
    },
    /// Revokes the connection's credential. It shares the single in-flight slot so it never races
    /// a provision of the same custody, but it is never rate limited: withdrawing access must
    /// always be possible.
    Revoke {
        connection_id: String,
    },
    /// May queue behind recovery, including a failed scan, but never overlaps custody work.
    Purge {
        connection_id: String,
        action: RetirementAction,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RetirementAction {
    ConfirmRetirement,
    RetryPending,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum ProviderFamily {
    Cloudflare,
    Afternic,
    Spaceship,
    SellerHub,
    Aliyun,
    GoDaddy,
    Porkbun,
    Atom,
    Sedo,
}

const DURABLE_FAMILY_ORDER: [ProviderFamily; 4] = [
    ProviderFamily::Afternic,
    ProviderFamily::Atom,
    ProviderFamily::Sedo,
    ProviderFamily::SellerHub,
];

impl ProviderOperation {
    pub(crate) fn family(&self) -> ProviderFamily {
        match self {
            Self::AfternicDelistStep
            | Self::AfternicListingWriteStep
            | Self::AfternicConnect { .. }
            | Self::AfternicRefresh { .. }
            | Self::AfternicRevoke { .. } => ProviderFamily::Afternic,
            Self::SpaceshipConnect { .. }
            | Self::SpaceshipRefresh { .. }
            | Self::SpaceshipRevoke { .. } => ProviderFamily::Spaceship,
            Self::SellerHubRefresh { .. }
            | Self::SellerHubRevoke { .. }
            | Self::SellerHubDelistStep
            | Self::SellerHubBinStep
            | Self::SellerHubCreateStep
            | Self::SellerHubDnsStep
            | Self::SellerHubDnsPreview(_) => ProviderFamily::SellerHub,
            Self::AliyunConnect { .. }
            | Self::AliyunRefresh { .. }
            | Self::AliyunRevoke { .. } => ProviderFamily::Aliyun,
            Self::GoDaddyConnect { .. }
            | Self::GoDaddyRefresh { .. }
            | Self::GoDaddyRevoke { .. } => ProviderFamily::GoDaddy,
            Self::PorkbunConnect { .. }
            | Self::PorkbunRefresh { .. }
            | Self::PorkbunRevoke { .. }
            | Self::PorkbunDnsObserve { .. }
            | Self::PorkbunDelegationObserve { .. } => ProviderFamily::Porkbun,
            Self::AtomStandardDelistStep
            | Self::AtomStandardListingStep
            | Self::AtomConnect { .. }
            | Self::AtomRefresh { .. }
            | Self::AtomRevoke { .. } => ProviderFamily::Atom,
            Self::SedoListingWriteStep
            | Self::SedoConnect { .. }
            | Self::SedoRefresh { .. }
            | Self::SedoRevoke { .. } => ProviderFamily::Sedo,
            Self::Activate { .. }
            | Self::Observe { .. }
            | Self::CloudflareRegistrarRefresh { .. }
            | Self::CloudflareRegistrarAccountConnect { .. }
            | Self::CloudflareRegistrarAccountRefresh { .. }
            | Self::CloudflareRegistrarAccountRefreshDns { .. }
            | Self::CloudflareRegistrarAccountRevoke { .. }
            | Self::Revoke { .. }
            | Self::Purge { .. } => ProviderFamily::Cloudflare,
        }
    }

    fn is_revoke(&self) -> bool {
        matches!(
            self,
            Self::AfternicRevoke { .. }
                | Self::SpaceshipRevoke { .. }
                | Self::SellerHubRevoke { .. }
                | Self::AliyunRevoke { .. }
                | Self::GoDaddyRevoke { .. }
                | Self::PorkbunRevoke { .. }
                | Self::CloudflareRegistrarAccountRevoke { .. }
                | Self::SedoRevoke { .. }
                | Self::AtomRevoke { .. }
        )
    }

    fn is_afternic(&self) -> bool {
        matches!(
            self,
            Self::AfternicDelistStep
                | Self::AfternicListingWriteStep
                | Self::AfternicConnect { .. }
                | Self::AfternicRefresh { .. }
                | Self::AfternicRevoke { .. }
        )
    }

    fn is_durable_market_step(&self) -> bool {
        matches!(
            self,
            Self::AfternicDelistStep
                | Self::AfternicListingWriteStep
                | Self::AtomStandardDelistStep
                | Self::AtomStandardListingStep
                | Self::SedoListingWriteStep
                | Self::SellerHubDelistStep
                | Self::SellerHubBinStep
                | Self::SellerHubCreateStep
                | Self::SellerHubDnsStep
        )
    }

    fn connection_id(&self) -> &str {
        match self {
            Self::AfternicDelistStep => "afternic:delist",
            Self::AfternicListingWriteStep => "afternic:listing-write",
            Self::SellerHubCreateStep => "spaceship:sellerhub-create-listing",
            Self::SellerHubDnsPreview(_) => "spaceship:sellerhub-dns-preview",
            Self::SellerHubDnsStep => "spaceship:sellerhub-dns-verification",
            Self::SellerHubBinStep => "spaceship:sellerhub-bin-price",
            Self::AtomStandardDelistStep => "atom:standard-delist",
            Self::AtomStandardListingStep => "atom:standard-listing",
            Self::SedoListingWriteStep => "sedo:listing-write",
            Self::SellerHubDelistStep => "spaceship:sellerhub-delist",
            Self::AfternicConnect { .. } => "afternic:new-connection",
            Self::SpaceshipConnect { .. } => "spaceship:new-connection",
            Self::AliyunConnect { .. } => "aliyun:new-connection",
            Self::GoDaddyConnect { .. } => "godaddy:new-connection",
            Self::PorkbunConnect { .. } => "porkbun:new-connection",
            Self::AtomConnect { .. } => "atom:new-connection",
            Self::SedoConnect { .. } => "sedo:new-connection",
            Self::CloudflareRegistrarAccountConnect { .. } => "cloudflare-registrar:new-connection",
            Self::AfternicRefresh { connection_id } | Self::AfternicRevoke { connection_id } => {
                connection_id
            }
            Self::Activate { connection_id }
            | Self::SpaceshipRefresh { connection_id }
            | Self::SellerHubRefresh { connection_id }
            | Self::AliyunRefresh { connection_id }
            | Self::GoDaddyRefresh { connection_id }
            | Self::PorkbunRefresh { connection_id }
            | Self::AtomRefresh { connection_id }
            | Self::SedoRefresh { connection_id }
            | Self::SpaceshipRevoke { connection_id }
            | Self::SellerHubRevoke { connection_id }
            | Self::AliyunRevoke { connection_id }
            | Self::GoDaddyRevoke { connection_id }
            | Self::PorkbunRevoke { connection_id }
            | Self::AtomRevoke { connection_id }
            | Self::SedoRevoke { connection_id }
            | Self::CloudflareRegistrarRefresh { connection_id }
            | Self::CloudflareRegistrarAccountRefresh { connection_id }
            | Self::CloudflareRegistrarAccountRefreshDns { connection_id }
            | Self::CloudflareRegistrarAccountRevoke { connection_id }
            | Self::Revoke { connection_id }
            | Self::Purge { connection_id, .. }
            | Self::PorkbunDnsObserve { connection_id, .. }
            | Self::PorkbunDelegationObserve { connection_id, .. }
            | Self::Observe { connection_id, .. } => connection_id,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderSubmission {
    Accepted,
    Busy,
    RateLimited,
    Unavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderStatus {
    Recovering,
    Ready,
    Busy,
    Blocked,
}

#[derive(Default)]
struct ConnectionRateState {
    last_activation: Option<Instant>,
    observations: VecDeque<Instant>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProviderRecovery {
    Pending,
    Complete,
}

impl From<bool> for ProviderRecovery {
    fn from(complete: bool) -> Self {
        if complete {
            Self::Complete
        } else {
            Self::Pending
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct ProviderRecoveryOutcome {
    pub(crate) cloudflare: ProviderRecovery,
    pub(crate) cloudflare_registrar_account: ProviderRecovery,
    pub(crate) afternic: ProviderRecovery,
    pub(crate) spaceship: ProviderRecovery,
    pub(crate) sellerhub: ProviderRecovery,
    pub(crate) aliyun: ProviderRecovery,
    pub(crate) godaddy: ProviderRecovery,
    pub(crate) porkbun: ProviderRecovery,
    pub(crate) atom: ProviderRecovery,
    pub(crate) sedo: ProviderRecovery,
}

impl ProviderRecoveryOutcome {
    fn for_operation(self, operation: &ProviderOperation) -> ProviderRecovery {
        match operation {
            ProviderOperation::CloudflareRegistrarAccountConnect { .. }
            | ProviderOperation::CloudflareRegistrarAccountRefresh { .. }
            | ProviderOperation::CloudflareRegistrarAccountRefreshDns { .. }
            | ProviderOperation::CloudflareRegistrarAccountRevoke { .. } => {
                self.cloudflare_registrar_account
            }
            ProviderOperation::SpaceshipConnect { .. }
            | ProviderOperation::SpaceshipRefresh { .. }
            | ProviderOperation::SpaceshipRevoke { .. } => self.spaceship,
            ProviderOperation::SellerHubDnsStep | ProviderOperation::SellerHubDnsPreview(_) => {
                (self.sellerhub == ProviderRecovery::Complete
                    && self.cloudflare == ProviderRecovery::Complete
                    && self.cloudflare_registrar_account == ProviderRecovery::Complete)
                    .into()
            }
            ProviderOperation::SellerHubBinStep
            | ProviderOperation::SellerHubCreateStep
            | ProviderOperation::SellerHubDelistStep
            | ProviderOperation::SellerHubRefresh { .. }
            | ProviderOperation::SellerHubRevoke { .. } => self.sellerhub,
            ProviderOperation::AliyunConnect { .. }
            | ProviderOperation::AliyunRefresh { .. }
            | ProviderOperation::AliyunRevoke { .. } => self.aliyun,
            ProviderOperation::GoDaddyConnect { .. }
            | ProviderOperation::GoDaddyRefresh { .. }
            | ProviderOperation::GoDaddyRevoke { .. } => self.godaddy,
            ProviderOperation::PorkbunConnect { .. }
            | ProviderOperation::PorkbunRefresh { .. }
            | ProviderOperation::PorkbunRevoke { .. }
            | ProviderOperation::PorkbunDnsObserve { .. }
            | ProviderOperation::PorkbunDelegationObserve { .. } => self.porkbun,
            ProviderOperation::AtomStandardDelistStep
            | ProviderOperation::AtomStandardListingStep
            | ProviderOperation::AtomConnect { .. }
            | ProviderOperation::AtomRefresh { .. }
            | ProviderOperation::AtomRevoke { .. } => self.atom,
            ProviderOperation::SedoListingWriteStep
            | ProviderOperation::SedoConnect { .. }
            | ProviderOperation::SedoRefresh { .. }
            | ProviderOperation::SedoRevoke { .. } => self.sedo,
            operation if operation.is_afternic() => self.afternic,
            _ => self.cloudflare,
        }
    }
}

impl From<bool> for ProviderRecoveryOutcome {
    fn from(complete: bool) -> Self {
        let recovery = ProviderRecovery::from(complete);
        Self {
            cloudflare: recovery,
            cloudflare_registrar_account: recovery,
            afternic: recovery,
            spaceship: recovery,
            sellerhub: recovery,
            aliyun: recovery,
            godaddy: recovery,
            porkbun: recovery,
            atom: recovery,
            sedo: recovery,
        }
    }
}

struct ProviderAdmissionState {
    recovery: ProviderRecoveryOutcome,
    recovery_generation: Option<u64>,
    in_flight: HashMap<ProviderFamily, ProviderOperation>,
    rates: HashMap<String, ConnectionRateState>,
}

impl Default for ProviderAdmissionState {
    fn default() -> Self {
        Self {
            recovery: false.into(),
            recovery_generation: Some(0),
            in_flight: HashMap::new(),
            rates: HashMap::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProviderAdmission {
    Enqueue,
    Coalesced,
    Busy,
    RateLimited,
}

impl ProviderAdmissionState {
    #[expect(
        clippy::too_many_lines,
        reason = "each reviewed operation is explicitly admitted and classified in the serial lane"
    )]
    fn admit(&mut self, operation: &ProviderOperation, now: Instant) -> ProviderAdmission {
        // Serial execution still drains any queued/running recovery first. Only permanent
        // retirement may pass a failed recovery gate; the Host rejects possible live writers.
        let recovering = self.recovery.for_operation(operation);
        if self.recovery_generation.is_none()
            || (recovering == ProviderRecovery::Pending
                && !matches!(
                    operation,
                    ProviderOperation::Purge { .. }
                        | ProviderOperation::AfternicRevoke { .. }
                        | ProviderOperation::SpaceshipRevoke { .. }
                        | ProviderOperation::SellerHubRevoke { .. }
                        | ProviderOperation::AliyunRevoke { .. }
                        | ProviderOperation::GoDaddyRevoke { .. }
                        | ProviderOperation::PorkbunRevoke { .. }
                        | ProviderOperation::CloudflareRegistrarAccountRevoke { .. }
                        | ProviderOperation::SedoRevoke { .. }
                        | ProviderOperation::AtomRevoke { .. }
                ))
        {
            return ProviderAdmission::Busy;
        }
        let family = operation.family();
        if let Some(in_flight) = self.in_flight.get(&family) {
            return if matches!(
                operation,
                ProviderOperation::Observe { .. }
                    | ProviderOperation::PorkbunDnsObserve { .. }
                    | ProviderOperation::PorkbunDelegationObserve { .. }
                    | ProviderOperation::CloudflareRegistrarRefresh { .. }
                    | ProviderOperation::CloudflareRegistrarAccountRefresh { .. }
                    | ProviderOperation::CloudflareRegistrarAccountRefreshDns { .. }
                    | ProviderOperation::AfternicRefresh { .. }
            ) && in_flight == operation
            {
                ProviderAdmission::Coalesced
            } else {
                ProviderAdmission::Busy
            };
        }
        if operation.is_durable_market_step() {
            self.in_flight.insert(family, operation.clone());
            return ProviderAdmission::Enqueue;
        }
        let rate = self
            .rates
            .entry(operation.connection_id().to_owned())
            .or_default();
        match operation {
            ProviderOperation::Activate { .. }
            | ProviderOperation::AfternicConnect { .. }
            | ProviderOperation::SpaceshipConnect { .. }
            | ProviderOperation::AliyunConnect { .. }
            | ProviderOperation::GoDaddyConnect { .. }
            | ProviderOperation::PorkbunConnect { .. }
            | ProviderOperation::CloudflareRegistrarAccountConnect { .. }
            | ProviderOperation::SedoConnect { .. }
            | ProviderOperation::AtomConnect { .. } => {
                if rate
                    .last_activation
                    .is_some_and(|last| now.duration_since(last) < ACTIVATION_WINDOW)
                {
                    return ProviderAdmission::RateLimited;
                }
                rate.last_activation = Some(now);
            }
            ProviderOperation::Observe { .. }
            | ProviderOperation::PorkbunDnsObserve { .. }
            | ProviderOperation::PorkbunDelegationObserve { .. }
            | ProviderOperation::CloudflareRegistrarRefresh { .. }
            | ProviderOperation::CloudflareRegistrarAccountRefresh { .. }
            | ProviderOperation::CloudflareRegistrarAccountRefreshDns { .. }
            | ProviderOperation::SpaceshipRefresh { .. }
            | ProviderOperation::SellerHubRefresh { .. }
            | ProviderOperation::AliyunRefresh { .. }
            | ProviderOperation::GoDaddyRefresh { .. }
            | ProviderOperation::PorkbunRefresh { .. }
            | ProviderOperation::SedoRefresh { .. }
            | ProviderOperation::AtomRefresh { .. }
            | ProviderOperation::AfternicRefresh { .. } => {
                while rate
                    .observations
                    .front()
                    .is_some_and(|accepted| now.duration_since(*accepted) >= OBSERVATION_WINDOW)
                {
                    rate.observations.pop_front();
                }
                if rate.observations.len() >= OBSERVATION_LIMIT
                    || rate
                        .observations
                        .back()
                        .is_some_and(|last| now.duration_since(*last) < OBSERVATION_MINIMUM_SPACING)
                {
                    return ProviderAdmission::RateLimited;
                }
                rate.observations.push_back(now);
            }
            ProviderOperation::AfternicDelistStep
            | ProviderOperation::AfternicListingWriteStep
            | ProviderOperation::AtomStandardDelistStep
            | ProviderOperation::AtomStandardListingStep
            | ProviderOperation::SedoListingWriteStep
            | ProviderOperation::SellerHubDelistStep
            | ProviderOperation::SellerHubBinStep
            | ProviderOperation::SellerHubCreateStep
            | ProviderOperation::SellerHubDnsStep
            | ProviderOperation::SellerHubDnsPreview(_)
            | ProviderOperation::Revoke { .. }
            | ProviderOperation::Purge { .. }
            | ProviderOperation::SpaceshipRevoke { .. }
            | ProviderOperation::SellerHubRevoke { .. }
            | ProviderOperation::AliyunRevoke { .. }
            | ProviderOperation::GoDaddyRevoke { .. }
            | ProviderOperation::PorkbunRevoke { .. }
            | ProviderOperation::CloudflareRegistrarAccountRevoke { .. }
            | ProviderOperation::SedoRevoke { .. }
            | ProviderOperation::AtomRevoke { .. }
            | ProviderOperation::AfternicRevoke { .. } => {}
        }
        self.in_flight.insert(family, operation.clone());
        ProviderAdmission::Enqueue
    }

    fn complete(&mut self, operation: &ProviderOperation) {
        let family = operation.family();
        if self.in_flight.get(&family) == Some(operation) {
            self.in_flight.remove(&family);
        }
    }

    fn begin_recovery(&mut self) {
        self.recovery = false.into();
        self.recovery_generation = self
            .recovery_generation
            .and_then(|generation| generation.checked_add(1));
    }

    const fn recovery_generation(&self) -> Option<u64> {
        self.recovery_generation
    }

    fn finish_recovery(&mut self, generation: Option<u64>, complete: ProviderRecoveryOutcome) {
        if generation.is_some() && self.recovery_generation == generation {
            self.recovery = complete;
        }
    }
}

#[derive(Clone)]
pub(crate) struct ProviderLaneHandle {
    commands: mpsc::Sender<ProviderOperation>,
    recovery: mpsc::Sender<()>,
    cancel: watch::Sender<bool>,
    admission: Arc<Mutex<ProviderAdmissionState>>,
    durable_wake: Arc<Notify>,
}

impl ProviderLaneHandle {
    pub(crate) fn status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Cloudflare, |state| state.recovery.cloudflare)
    }
    pub(crate) fn cloudflare_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.cloudflare)
    }
    pub(crate) fn cloudflare_registrar_account_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Cloudflare, |state| {
            state.recovery.cloudflare_registrar_account
        })
    }
    pub(crate) fn cloudflare_registrar_account_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.cloudflare_registrar_account)
    }
    pub(crate) fn afternic_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Afternic, |state| state.recovery.afternic)
    }
    pub(crate) fn afternic_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.afternic)
    }
    pub(crate) fn spaceship_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Spaceship, |state| state.recovery.spaceship)
    }
    pub(crate) fn sellerhub_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::SellerHub, |state| state.recovery.sellerhub)
    }
    pub(crate) fn sellerhub_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.sellerhub)
    }
    pub(crate) fn aliyun_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Aliyun, |state| state.recovery.aliyun)
    }
    pub(crate) fn godaddy_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::GoDaddy, |state| state.recovery.godaddy)
    }
    pub(crate) fn porkbun_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Porkbun, |state| state.recovery.porkbun)
    }
    pub(crate) fn atom_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Atom, |state| state.recovery.atom)
    }
    pub(crate) fn atom_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.atom)
    }
    pub(crate) fn sedo_status(&self) -> ProviderStatus {
        self.status_for(ProviderFamily::Sedo, |state| state.recovery.sedo)
    }
    pub(crate) fn sedo_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.sedo)
    }
    fn status_for(
        &self,
        family: ProviderFamily,
        is_recovering: impl FnOnce(&ProviderAdmissionState) -> ProviderRecovery,
    ) -> ProviderStatus {
        let Ok(admission) = self.admission.lock() else {
            return ProviderStatus::Blocked;
        };
        if admission.recovery_generation.is_none() {
            ProviderStatus::Blocked
        } else if admission.in_flight.contains_key(&family) {
            ProviderStatus::Busy
        } else if is_recovering(&admission) == ProviderRecovery::Pending {
            ProviderStatus::Recovering
        } else {
            ProviderStatus::Ready
        }
    }
    fn recovered_for(
        &self,
        is_recovering: impl FnOnce(&ProviderAdmissionState) -> ProviderRecovery,
    ) -> bool {
        let Ok(admission) = self.admission.lock() else {
            return false;
        };
        admission.recovery_generation.is_some()
            && is_recovering(&admission) == ProviderRecovery::Complete
    }
    pub(crate) fn submit(&self, operation: &ProviderOperation) -> ProviderSubmission {
        self.submit_at(operation, Instant::now())
    }

    fn submit_at(&self, operation: &ProviderOperation, now: Instant) -> ProviderSubmission {
        self.submit_at_after(operation, now, || true)
    }

    pub(crate) fn submit_registrar_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::CloudflareRegistrarRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_registrar_account_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::CloudflareRegistrarAccountRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_cloudflare_account_dns_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::CloudflareRegistrarAccountRefreshDns { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_atom_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::AtomRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_sedo_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::SedoRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_spaceship_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::SpaceshipRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_sellerhub_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::SellerHubRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_aliyun_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::AliyunRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_godaddy_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::GoDaddyRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    pub(crate) fn submit_porkbun_refresh_after(
        &self,
        connection_id: String,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        self.submit_at_after(
            &ProviderOperation::PorkbunRefresh { connection_id },
            Instant::now(),
            persist,
        )
    }

    fn submit_at_after(
        &self,
        operation: &ProviderOperation,
        now: Instant,
        persist: impl FnOnce() -> bool,
    ) -> ProviderSubmission {
        let Ok(mut admission) = self.admission.lock() else {
            return ProviderSubmission::Unavailable;
        };
        match admission.admit(operation, now) {
            ProviderAdmission::Coalesced => return ProviderSubmission::Accepted,
            ProviderAdmission::Busy => return ProviderSubmission::Busy,
            ProviderAdmission::RateLimited => return ProviderSubmission::RateLimited,
            ProviderAdmission::Enqueue => {}
        }
        // The reservation keeps another caller from observing Accepted before durable work
        // exists. An interrupted send can be recovered from that work at startup.
        if !persist() || self.commands.try_send(operation.clone()).is_err() {
            admission.complete(operation);
            return ProviderSubmission::Unavailable;
        }
        ProviderSubmission::Accepted
    }

    pub(crate) fn wake_durable_operations(&self) {
        self.durable_wake.notify_one();
    }

    pub(crate) fn cancel(&self) {
        let _ = self.cancel.send(true);
    }

    pub(crate) fn recover(&self) {
        let Ok(mut admission) = self.admission.lock() else {
            return;
        };
        admission.begin_recovery();
        let _ = self.recovery.try_send(());
    }
}

pub(crate) struct ProviderLane {
    commands: mpsc::Receiver<ProviderOperation>,
    recovery: mpsc::Receiver<()>,
    cancel: watch::Receiver<bool>,
    admission: Arc<Mutex<ProviderAdmissionState>>,
    durable_wake: Arc<Notify>,
}

impl ProviderLane {
    pub(crate) fn new() -> (ProviderLaneHandle, Self) {
        let (command_tx, command_rx) = mpsc::channel(32);
        let (recovery_tx, recovery_rx) = mpsc::channel(1);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let admission = Arc::new(Mutex::new(ProviderAdmissionState::default()));
        let durable_wake = Arc::new(Notify::new());
        (
            ProviderLaneHandle {
                commands: command_tx,
                recovery: recovery_tx,
                cancel: cancel_tx,
                admission: Arc::clone(&admission),
                durable_wake: Arc::clone(&durable_wake),
            },
            Self {
                commands: command_rx,
                recovery: recovery_rx,
                cancel: cancel_rx,
                admission,
                durable_wake,
            },
        )
    }

    #[cfg(test)]
    pub(crate) async fn run<R, Recover, E, Execute>(self, recover: R, execute: E)
    where
        R: FnMut() -> Recover,
        Recover: Future<Output = ProviderRecoveryOutcome>,
        E: FnMut(ProviderOperation) -> Execute,
        Execute: Future<Output = ()> + Send + 'static,
    {
        self.run_with_power(recover, execute, None).await;
    }

    #[expect(
        clippy::too_many_lines,
        reason = "the select loop keeps cancel, power, recovery, and family-queue scheduling in one state machine"
    )]
    pub(crate) async fn run_with_power<R, Recover, E, Execute>(
        mut self,
        mut recover: R,
        mut execute: E,
        power: Option<gooddealer_secure_host_core::NativePowerGate>,
    ) where
        R: FnMut() -> Recover,
        Recover: Future<Output = ProviderRecoveryOutcome>,
        E: FnMut(ProviderOperation) -> Execute,
        Execute: Future<Output = ()> + Send + 'static,
    {
        enum Work {
            Cancel,
            Joined(Result<(ProviderOperation, bool), tokio::task::JoinError>),
            Recover,
            Operation(ProviderOperation),
            DurableOperations,
            Power(gooddealer_secure_host_core::NativePowerSnapshot),
        }
        let mut idle_due = Instant::now() + Duration::from_secs(30);
        let mut power_epoch = power.as_ref().map_or(0, |gate| gate.snapshot().epoch);
        let mut active_tasks: tokio::task::JoinSet<(ProviderOperation, bool)> =
            tokio::task::JoinSet::new();
        let mut durable_pending: HashMap<ProviderFamily, VecDeque<ProviderOperation>> =
            HashMap::new();
        let mut pending_recovery = false;

        loop {
            if *self.cancel.borrow() {
                drain_active_tasks(&mut active_tasks, &self.admission).await;
                return;
            }
            let work = tokio::select! {
                biased;
                changed = self.cancel.changed() => {
                    if changed.is_err() || *self.cancel.borrow() {
                        Work::Cancel
                    } else {
                        continue;
                    }
                }
                Some(joined) = active_tasks.join_next(), if !active_tasks.is_empty() => {
                    Work::Joined(joined)
                }
                snapshot = power_change(power.as_ref(), power_epoch) => Work::Power(snapshot),
                recovery = self.recovery.recv() => {
                    if recovery.is_none() {
                        Work::Cancel
                    } else {
                        Work::Recover
                    }
                }
                operation = self.commands.recv(), if !pending_recovery => {
                    match operation {
                        Some(operation) => Work::Operation(operation),
                        None => Work::Cancel,
                    }
                }
                () = self.durable_wake.notified(), if power.is_some() && !pending_recovery => {
                    Work::DurableOperations
                }
                () = tokio::time::sleep_until(idle_due), if power.is_some() && !pending_recovery => {
                    Work::DurableOperations
                }
            };
            match work {
                Work::Cancel => {
                    drain_active_tasks(&mut active_tasks, &self.admission).await;
                    return;
                }
                Work::Joined(joined) => {
                    if let Ok((op, is_durable_step)) = joined {
                        self.complete(&op);
                        if op.is_revoke() {
                            pending_recovery = true;
                        } else if !is_durable_step {
                            self.durable_wake.notify_one();
                        }
                    }
                    if pending_recovery && active_tasks.is_empty() && !*self.cancel.borrow() {
                        let generation = self.recovery_generation();
                        let complete = recover().await;
                        self.finish_recovery(generation, complete);
                        pending_recovery = false;
                        self.durable_wake.notify_one();
                    }
                    if !pending_recovery && !*self.cancel.borrow() {
                        spawn_ready_durable(
                            &mut durable_pending,
                            &self.admission,
                            &mut execute,
                            &mut active_tasks,
                        );
                    }
                }
                Work::Power(snapshot) => {
                    power_epoch = snapshot.epoch;
                    if snapshot.ready && !snapshot.paused {
                        if let Ok(mut admission) = self.admission.lock() {
                            admission.begin_recovery();
                        }
                        drain_active_tasks(&mut active_tasks, &self.admission).await;
                        durable_pending.clear();
                        pending_recovery = false;
                        if *self.cancel.borrow() {
                            return;
                        }
                        let generation = self.recovery_generation();
                        let complete = recover().await;
                        self.finish_recovery(generation, complete);
                    }
                }
                Work::Recover => {
                    drain_active_tasks(&mut active_tasks, &self.admission).await;
                    durable_pending.clear();
                    pending_recovery = false;
                    if *self.cancel.borrow() {
                        return;
                    }
                    let generation = self.recovery_generation();
                    let complete = recover().await;
                    self.finish_recovery(generation, complete);
                }
                Work::Operation(operation) => {
                    if operation.is_revoke() {
                        pending_recovery = true;
                    }
                    // Provider custody work may own a child process or Keychain CAS. Track every
                    // spawned operation in JoinSet so cancel/recovery drains all effects first.
                    let fut = execute(operation.clone());
                    active_tasks.spawn(async move {
                        fut.await;
                        (operation, false)
                    });
                }
                Work::DurableOperations => {
                    idle_due = Instant::now() + Duration::from_secs(30);
                    enqueue_durable_market_steps(&mut durable_pending);
                    spawn_ready_durable(
                        &mut durable_pending,
                        &self.admission,
                        &mut execute,
                        &mut active_tasks,
                    );
                }
            }
        }
    }

    fn recovery_generation(&self) -> Option<u64> {
        self.admission
            .lock()
            .ok()
            .and_then(|admission| admission.recovery_generation())
    }

    fn finish_recovery(
        &self,
        generation: Option<u64>,
        complete: impl Into<ProviderRecoveryOutcome>,
    ) {
        if let Ok(mut admission) = self.admission.lock() {
            admission.finish_recovery(generation, complete.into());
        }
        self.durable_wake.notify_one();
    }

    fn complete(&self, operation: &ProviderOperation) {
        if let Ok(mut admission) = self.admission.lock() {
            admission.complete(operation);
        }
    }
}

async fn drain_active_tasks(
    active_tasks: &mut tokio::task::JoinSet<(ProviderOperation, bool)>,
    admission: &Arc<Mutex<ProviderAdmissionState>>,
) {
    while let Some(joined) = active_tasks.join_next().await {
        if let Ok((op, _)) = joined
            && let Ok(mut state) = admission.lock()
        {
            state.complete(&op);
        }
    }
}

fn enqueue_durable_market_steps(
    durable_pending: &mut HashMap<ProviderFamily, VecDeque<ProviderOperation>>,
) {
    for operation in DURABLE_MARKET_STEPS {
        let queue = durable_pending.entry(operation.family()).or_default();
        if !queue.contains(&operation) {
            queue.push_back(operation);
        }
    }
}

fn spawn_ready_durable<E, Execute>(
    durable_pending: &mut HashMap<ProviderFamily, VecDeque<ProviderOperation>>,
    admission: &Arc<Mutex<ProviderAdmissionState>>,
    execute: &mut E,
    active_tasks: &mut tokio::task::JoinSet<(ProviderOperation, bool)>,
) where
    E: FnMut(ProviderOperation) -> Execute,
    Execute: Future<Output = ()> + Send + 'static,
{
    for family in DURABLE_FAMILY_ORDER {
        let Some(queue) = durable_pending.get_mut(&family) else {
            continue;
        };
        while let Some(front) = queue.front() {
            let (drop_front, spawn_front) = if let Ok(mut state) = admission.lock() {
                if state.recovery_generation.is_none()
                    || state.recovery.for_operation(front) == ProviderRecovery::Pending
                {
                    (true, false)
                } else {
                    (false, state.admit(front, Instant::now()) == ProviderAdmission::Enqueue)
                }
            } else {
                break;
            };
            if drop_front {
                let _ = queue.pop_front();
                continue;
            }
            if spawn_front && let Some(op) = queue.pop_front() {
                let fut = execute(op.clone());
                active_tasks.spawn(async move {
                    fut.await;
                    (op, true)
                });
            }
            break;
        }
    }
}

async fn power_change(
    power: Option<&gooddealer_secure_host_core::NativePowerGate>,
    epoch: u64,
) -> gooddealer_secure_host_core::NativePowerSnapshot {
    match power {
        Some(power) => power.wait_for_epoch_change(epoch).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use tokio::sync::Notify;

    use super::*;

    fn observe(connection: &str, entity: &str) -> ProviderOperation {
        ProviderOperation::Observe {
            connection_id: connection.to_owned(),
            entity_id: entity.to_owned(),
        }
    }

    #[test]
    fn cloudflare_registrar_acceptance_follows_persistence_and_coalesces() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_registrar_after("rejected".into(), || false),
            ProviderSubmission::Unavailable
        );
        assert!(lane.commands.try_recv().is_err());
        assert_eq!(handle.status(), ProviderStatus::Ready);

        let mut commits = 0;
        assert_eq!(
            handle.submit_registrar_after("current".into(), || {
                commits += 1;
                true
            }),
            ProviderSubmission::Accepted
        );
        assert_eq!(commits, 1);
        assert_eq!(
            handle.submit_registrar_after("current".into(), || panic!("duplicate must coalesce")),
            ProviderSubmission::Accepted
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::CloudflareRegistrarRefresh {
                connection_id: "current".into()
            }
        );
        assert!(lane.commands.try_recv().is_err());
    }

    #[test]
    fn atom_refresh_is_acknowledged_only_after_its_own_durable_admission() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_atom_refresh_after("rejected".into(), || false),
            ProviderSubmission::Unavailable,
        );
        assert!(lane.commands.try_recv().is_err());
        let mut persisted = false;
        assert_eq!(
            handle.submit_atom_refresh_after("current".into(), || {
                persisted = true;
                true
            }),
            ProviderSubmission::Accepted,
        );
        assert!(persisted);
        // An in-flight callback might have consumed the request while the lane is still busy.
        // A second click cannot get a receipt using that earlier request's authority.
        assert_eq!(
            handle.submit_atom_refresh_after("current".into(), || panic!(
                "must not persist an overlapping request"
            )),
            ProviderSubmission::Busy,
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::AtomRefresh {
                connection_id: "current".into()
            },
        );
        assert!(lane.commands.try_recv().is_err());
    }

    #[test]
    fn spaceship_refresh_reserves_the_lane_and_persists_before_acknowledgement() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_spaceship_refresh_after("rejected".into(), || false),
            ProviderSubmission::Unavailable,
        );
        assert!(lane.commands.try_recv().is_err());
        assert_eq!(
            handle.submit_spaceship_refresh_after("current".into(), || {
                assert!(lane.commands.try_recv().is_err());
                true
            }),
            ProviderSubmission::Accepted,
        );
        assert_eq!(
            handle.submit_spaceship_refresh_after("current".into(), || {
                panic!("must not persist an overlapping request")
            }),
            ProviderSubmission::Busy,
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::SpaceshipRefresh {
                connection_id: "current".into()
            }
        );
    }

    #[test]
    fn sellerhub_uses_durable_refresh_and_keeps_registrar_recovery_independent() {
        let (handle, mut lane) = ProviderLane::new();
        let mut outcome: ProviderRecoveryOutcome = true.into();
        outcome.sellerhub = false.into();
        lane.finish_recovery(Some(0), outcome);
        assert_eq!(handle.spaceship_status(), ProviderStatus::Ready);
        assert_eq!(handle.sellerhub_status(), ProviderStatus::Recovering);
        assert_eq!(
            handle.submit_sellerhub_refresh_after("seller-connection".into(), || panic!(
                "recovery must not enqueue a scan"
            )),
            ProviderSubmission::Busy
        );
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_sellerhub_refresh_after("rejected-connection".into(), || false),
            ProviderSubmission::Unavailable
        );
        assert_eq!(
            handle.submit_sellerhub_refresh_after("seller-connection".into(), || true),
            ProviderSubmission::Accepted
        );
        assert_eq!(
            handle.submit_sellerhub_refresh_after("other-seller-connection".into(), || panic!(
                "same-family command must stay serialized"
            )),
            ProviderSubmission::Busy
        );
        assert_eq!(
            handle.submit(&ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
            }),
            ProviderSubmission::Accepted
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::SellerHubRefresh {
                connection_id: "seller-connection".into()
            }
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
            }
        );
    }

    #[test]
    fn write_recovery_gates_stay_open_while_another_slot_step_is_in_flight() {
        let (handle, lane) = ProviderLane::new();
        assert!(!handle.cloudflare_recovered());
        assert!(!handle.sellerhub_recovered());
        assert!(!handle.afternic_recovered());
        assert!(!handle.atom_recovered());
        assert!(!handle.sedo_recovered());

        let mut partial: ProviderRecoveryOutcome = true.into();
        partial.cloudflare = ProviderRecovery::Pending;
        partial.sellerhub = ProviderRecovery::Pending;
        partial.atom = ProviderRecovery::Pending;
        partial.sedo = ProviderRecovery::Pending;
        lane.finish_recovery(Some(0), partial);
        assert!(!handle.cloudflare_recovered());
        assert!(!handle.sellerhub_recovered());
        assert!(handle.afternic_recovered());
        assert!(!handle.atom_recovered());
        assert!(!handle.sedo_recovered());

        lane.finish_recovery(Some(0), true);
        assert!(handle.cloudflare_recovered());
        assert!(handle.sellerhub_recovered());
        assert!(handle.afternic_recovered());
        assert!(handle.atom_recovered());
        assert!(handle.sedo_recovered());

        assert_eq!(
            handle.submit_sellerhub_refresh_after("seller-connection".into(), || true),
            ProviderSubmission::Accepted
        );
        assert_eq!(handle.sellerhub_status(), ProviderStatus::Busy);
        assert_eq!(handle.status(), ProviderStatus::Ready);
        assert_eq!(handle.afternic_status(), ProviderStatus::Ready);
        assert_eq!(handle.atom_status(), ProviderStatus::Ready);
        assert_eq!(handle.sedo_status(), ProviderStatus::Ready);
        assert!(handle.cloudflare_recovered());
        assert!(handle.sellerhub_recovered());
        assert!(handle.afternic_recovered());
        assert!(handle.atom_recovered());
        assert!(handle.sedo_recovered());
    }

    #[test]
    fn aliyun_refresh_reserves_the_lane_and_persists_before_acknowledgement() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_aliyun_refresh_after("rejected".into(), || false),
            ProviderSubmission::Unavailable,
        );
        assert!(lane.commands.try_recv().is_err());
        assert_eq!(
            handle.submit_aliyun_refresh_after("current".into(), || {
                assert!(lane.commands.try_recv().is_err());
                true
            }),
            ProviderSubmission::Accepted,
        );
        assert_eq!(
            handle.submit_aliyun_refresh_after("current".into(), || {
                panic!("must not persist an overlapping request")
            }),
            ProviderSubmission::Busy,
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::AliyunRefresh {
                connection_id: "current".into()
            }
        );
    }

    #[test]
    fn godaddy_refresh_reserves_the_lane_and_persists_before_acknowledgement() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_godaddy_refresh_after("rejected".into(), || false),
            ProviderSubmission::Unavailable,
        );
        assert!(lane.commands.try_recv().is_err());
        assert_eq!(
            handle.submit_godaddy_refresh_after("current".into(), || {
                assert!(lane.commands.try_recv().is_err());
                true
            }),
            ProviderSubmission::Accepted,
        );
        assert_eq!(
            handle.submit_godaddy_refresh_after("current".into(), || {
                panic!("must not persist an overlapping request")
            }),
            ProviderSubmission::Busy,
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::GoDaddyRefresh {
                connection_id: "current".into()
            }
        );
    }

    #[test]
    fn porkbun_refresh_reserves_the_lane_and_persists_before_acknowledgement() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        assert_eq!(
            handle.submit_porkbun_refresh_after("rejected".into(), || false),
            ProviderSubmission::Unavailable,
        );
        assert!(lane.commands.try_recv().is_err());
        assert_eq!(
            handle.submit_porkbun_refresh_after("current".into(), || {
                assert!(lane.commands.try_recv().is_err());
                true
            }),
            ProviderSubmission::Accepted,
        );
        assert_eq!(
            handle.submit_porkbun_refresh_after("current".into(), || {
                panic!("must not persist an overlapping request")
            }),
            ProviderSubmission::Busy,
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::PorkbunRefresh {
                connection_id: "current".into()
            }
        );
    }

    #[expect(
        clippy::too_many_lines,
        reason = "end-to-end provider lane interleaving test keeps the full timeline together"
    )]
    #[tokio::test]
    async fn background_steps_share_the_slot_yield_to_commands_and_continue_without_idle_delay() {
        let monitor = gooddealer_secure_host_core::NativePowerMonitor::start();
        let (handle, lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        let revoke = ProviderOperation::AfternicRevoke {
            connection_id: "a".into(),
        };
        assert_eq!(handle.submit(&revoke), ProviderSubmission::Accepted);
        let observed = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&observed);
        let done = Arc::new(Notify::new());
        let completed = Arc::clone(&done);
        let wake = handle.clone();
        let worker = tokio::spawn(lane.run_with_power(
            || async { true.into() },
            move |operation| {
                let record = Arc::clone(&record);
                let done = Arc::clone(&completed);
                let wake = wake.clone();
                async move {
                    tokio::task::yield_now().await;
                    let mut items = record.lock().unwrap();
                    items.push(operation);
                    let afternic_rounds = items
                        .iter()
                        .filter(|op| **op == ProviderOperation::AfternicListingWriteStep)
                        .count();
                    let atom_rounds = items
                        .iter()
                        .filter(|op| **op == ProviderOperation::AtomStandardListingStep)
                        .count();
                    let sedo_rounds = items
                        .iter()
                        .filter(|op| **op == ProviderOperation::SedoListingWriteStep)
                        .count();
                    let sellerhub_rounds = items
                        .iter()
                        .filter(|op| **op == ProviderOperation::SellerHubDnsStep)
                        .count();
                    if afternic_rounds >= 2
                        && atom_rounds >= 2
                        && sedo_rounds >= 2
                        && sellerhub_rounds >= 2
                    {
                        wake.cancel();
                        done.notify_one();
                    } else {
                        wake.wake_durable_operations();
                    }
                }
            },
            Some(monitor.gate()),
        ));
        tokio::time::timeout(Duration::from_secs(2), done.notified())
            .await
            .unwrap();
        handle.cancel();
        worker.await.unwrap();
        let items = observed.lock().unwrap().clone();
        assert_eq!(items[0], revoke);
        let afternic_steps: Vec<_> = items
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    ProviderOperation::AfternicDelistStep
                        | ProviderOperation::AfternicListingWriteStep
                )
            })
            .cloned()
            .collect();
        assert!(afternic_steps.len() >= 4);
        for pair in afternic_steps.as_chunks::<2>().0 {
            assert_eq!(
                *pair,
                [
                    ProviderOperation::AfternicDelistStep,
                    ProviderOperation::AfternicListingWriteStep
                ]
            );
        }
        let atom_steps: Vec<_> = items
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    ProviderOperation::AtomStandardDelistStep
                        | ProviderOperation::AtomStandardListingStep
                )
            })
            .cloned()
            .collect();
        assert!(atom_steps.len() >= 4);
        for pair in atom_steps.as_chunks::<2>().0 {
            assert_eq!(
                *pair,
                [
                    ProviderOperation::AtomStandardDelistStep,
                    ProviderOperation::AtomStandardListingStep
                ]
            );
        }
        let sellerhub_steps: Vec<_> = items
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    ProviderOperation::SellerHubDelistStep
                        | ProviderOperation::SellerHubBinStep
                        | ProviderOperation::SellerHubCreateStep
                        | ProviderOperation::SellerHubDnsStep
                )
            })
            .cloned()
            .collect();
        assert!(sellerhub_steps.len() >= 8);
        for chunk in sellerhub_steps.as_chunks::<4>().0 {
            assert_eq!(
                *chunk,
                [
                    ProviderOperation::SellerHubDelistStep,
                    ProviderOperation::SellerHubBinStep,
                    ProviderOperation::SellerHubCreateStep,
                    ProviderOperation::SellerHubDnsStep
                ]
            );
        }
        assert!(
            items
                .iter()
                .filter(|op| **op == ProviderOperation::SedoListingWriteStep)
                .count()
                >= 2
        );
    }

    #[test]
    fn platform_recovery_is_independent_but_execution_is_shared() {
        let (handle, mut lane) = ProviderLane::new();
        let refresh = ProviderOperation::AfternicRefresh {
            connection_id: "afternic-a".to_owned(),
        };
        let connect = ProviderOperation::AfternicConnect {
            display_label: "A".to_owned(),
        };
        let revoke = ProviderOperation::AfternicRevoke {
            connection_id: "afternic-a".to_owned(),
        };
        lane.finish_recovery(
            Some(0),
            ProviderRecoveryOutcome {
                cloudflare: true.into(),
                afternic: false.into(),
                spaceship: true.into(),
                sellerhub: true.into(),
                aliyun: true.into(),
                godaddy: true.into(),
                porkbun: true.into(),
                cloudflare_registrar_account: true.into(),
                atom: true.into(),
                sedo: true.into(),
            },
        );
        assert_eq!(handle.status(), ProviderStatus::Ready);
        assert_eq!(handle.afternic_status(), ProviderStatus::Recovering);
        assert_eq!(handle.submit(&refresh), ProviderSubmission::Busy);
        assert_eq!(handle.submit(&connect), ProviderSubmission::Busy);
        assert_eq!(handle.submit(&revoke), ProviderSubmission::Accepted);
        assert_eq!(
            handle.submit(&ProviderOperation::AfternicRevoke {
                connection_id: "afternic-b".to_owned(),
            }),
            ProviderSubmission::Busy
        );
        let cf_observe = observe("cf-a", "example.com");
        assert_eq!(handle.submit(&cf_observe), ProviderSubmission::Accepted);
        assert_eq!(lane.commands.try_recv().unwrap(), revoke);
        assert_eq!(lane.commands.try_recv().unwrap(), cf_observe);
        lane.complete(&revoke);
        lane.complete(&cf_observe);
        lane.finish_recovery(
            Some(0),
            ProviderRecoveryOutcome {
                cloudflare: false.into(),
                afternic: true.into(),
                spaceship: true.into(),
                sellerhub: true.into(),
                aliyun: true.into(),
                godaddy: true.into(),
                porkbun: true.into(),
                cloudflare_registrar_account: true.into(),
                atom: true.into(),
                sedo: true.into(),
            },
        );
        assert_eq!(
            handle.submit(&observe("cf-a", "example.com")),
            ProviderSubmission::Busy
        );
        assert_eq!(handle.submit(&refresh), ProviderSubmission::Accepted);
        assert_eq!(handle.submit(&refresh), ProviderSubmission::Accepted);
        assert_eq!(handle.submit(&connect), ProviderSubmission::Busy);
        assert_eq!(lane.commands.try_recv().unwrap(), refresh);
        lane.complete(&refresh);
        assert_eq!(handle.submit(&refresh), ProviderSubmission::RateLimited);
        assert_eq!(handle.submit(&revoke), ProviderSubmission::Accepted);
    }

    #[test]
    fn provider_stays_busy_until_recovery_completes() {
        let (handle, lane) = ProviderLane::new();
        let operation = observe("connection-a", "example.com");

        assert_eq!(handle.submit(&operation), ProviderSubmission::Busy);
        lane.finish_recovery(Some(0), false);
        assert_eq!(handle.submit(&operation), ProviderSubmission::Busy);
        lane.finish_recovery(Some(0), true);
        assert_eq!(handle.submit(&operation), ProviderSubmission::Accepted);
    }

    #[test]
    fn aliyun_retirement_can_pass_its_own_recovery_gate_and_serializes_spaceship() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(
            Some(0),
            ProviderRecoveryOutcome {
                cloudflare: true.into(),
                afternic: true.into(),
                spaceship: true.into(),
                sellerhub: true.into(),
                aliyun: false.into(),
                godaddy: false.into(),
                porkbun: false.into(),
                cloudflare_registrar_account: true.into(),
                atom: false.into(),
                sedo: false.into(),
            },
        );
        let refresh = ProviderOperation::AliyunRefresh {
            connection_id: "ali-registrar".to_owned(),
        };
        let revoke = ProviderOperation::AliyunRevoke {
            connection_id: "ali-registrar".to_owned(),
        };
        assert_eq!(handle.submit(&refresh), ProviderSubmission::Busy);
        assert_eq!(handle.submit(&revoke), ProviderSubmission::Accepted);
        assert_eq!(
            handle.submit(&ProviderOperation::AliyunRevoke {
                connection_id: "ali-other".to_owned(),
            }),
            ProviderSubmission::Busy
        );
        assert_eq!(
            handle.submit(&ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
            }),
            ProviderSubmission::Accepted
        );
        assert_eq!(lane.commands.try_recv().unwrap(), revoke);
        lane.complete(&revoke);
        let spaceship = lane.commands.try_recv().unwrap();
        assert_eq!(
            spaceship,
            ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
            }
        );
        lane.complete(&spaceship);
        assert_eq!(
            handle.submit(&ProviderOperation::SpaceshipRefresh {
                connection_id: "ship".into()
            }),
            ProviderSubmission::Accepted
        );
    }

    #[test]
    fn recovery_generation_prevents_a_concurrent_wake_from_clearing_the_gate() {
        let (handle, lane) = ProviderLane::new();
        let operation = observe("connection-a", "example.com");

        handle.recover();
        let first = lane.recovery_generation().unwrap();
        handle.recover();
        let second = lane.recovery_generation().unwrap();
        assert!(second > first);

        lane.finish_recovery(Some(first), true);
        assert_eq!(handle.submit(&operation), ProviderSubmission::Busy);
        lane.finish_recovery(Some(second), true);
        assert_eq!(handle.submit(&operation), ProviderSubmission::Accepted);
    }

    #[tokio::test]
    async fn failed_recovery_keeps_every_provider_operation_denied_until_a_fresh_scan_succeeds() {
        let (handle, lane) = ProviderLane::new();
        let attempts = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(Notify::new());
        let recovery_attempts = Arc::clone(&attempts);
        let recovery_completed = Arc::clone(&completed);
        handle.recover();
        let task = tokio::spawn(lane.run(
            move || {
                let attempt = recovery_attempts.fetch_add(1, Ordering::SeqCst);
                let completed = Arc::clone(&recovery_completed);
                async move {
                    completed.notify_one();
                    (attempt > 0).into()
                }
            },
            |_| async {},
        ));

        completed.notified().await;
        tokio::task::yield_now().await;
        let operation = observe("connection-a", "example.com");
        assert_eq!(handle.submit(&operation), ProviderSubmission::Busy);

        handle.recover();
        completed.notified().await;
        tokio::task::yield_now().await;
        assert_eq!(handle.submit(&operation), ProviderSubmission::Accepted);

        handle.cancel();
        task.await.unwrap();
    }

    #[test]
    fn provider_is_process_serial_identical_observation_coalesces_and_activation_never_does() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        let now = Instant::now();
        assert_eq!(
            handle.submit_at(&observe("connection-a", "example.com"), now),
            ProviderSubmission::Accepted
        );
        assert_eq!(
            handle.submit_at(&observe("connection-a", "example.com"), now),
            ProviderSubmission::Accepted
        );
        assert_eq!(
            handle.submit_at(&observe("connection-a", "other.example"), now),
            ProviderSubmission::Busy
        );
        let operation = lane.commands.try_recv().unwrap();
        lane.complete(&operation);
        let activation = ProviderOperation::Activate {
            connection_id: "connection-b".to_owned(),
        };
        assert_eq!(
            handle.submit_at(&activation, now),
            ProviderSubmission::Accepted
        );
        assert_eq!(handle.submit_at(&activation, now), ProviderSubmission::Busy);
    }

    #[test]
    fn revocation_is_serial_with_provision_but_never_rate_limited() {
        let (handle, mut lane) = ProviderLane::new();
        let revoke = ProviderOperation::Revoke {
            connection_id: "connection-a".to_owned(),
        };
        // Recovery must finish first: a revocation never overlaps an unresolved credential write.
        assert_eq!(handle.submit(&revoke), ProviderSubmission::Busy);
        lane.finish_recovery(Some(0), true);
        let now = Instant::now();
        let activation = ProviderOperation::Activate {
            connection_id: "connection-a".to_owned(),
        };
        assert_eq!(
            handle.submit_at(&activation, now),
            ProviderSubmission::Accepted
        );
        assert_eq!(handle.submit_at(&revoke, now), ProviderSubmission::Busy);
        let operation = lane.commands.try_recv().unwrap();
        lane.complete(&operation);
        for _ in 0..3 {
            assert_eq!(handle.submit_at(&revoke, now), ProviderSubmission::Accepted);
            assert_eq!(handle.submit_at(&revoke, now), ProviderSubmission::Busy);
            let operation = lane.commands.try_recv().unwrap();
            lane.complete(&operation);
        }
    }

    #[test]
    fn retirement_passes_failed_recovery_but_never_a_live_operation_or_overflow() {
        let (handle, mut lane) = ProviderLane::new();
        let purge = ProviderOperation::Purge {
            connection_id: "connection-a".to_owned(),
            action: RetirementAction::RetryPending,
        };
        lane.finish_recovery(Some(0), false);
        assert_eq!(handle.submit(&purge), ProviderSubmission::Accepted);
        assert_eq!(handle.status(), ProviderStatus::Busy);
        assert_eq!(handle.submit(&purge), ProviderSubmission::Busy);
        assert_eq!(
            handle.submit(&observe("other", "example.com")),
            ProviderSubmission::Busy
        );
        assert_eq!(lane.commands.try_recv(), Ok(purge.clone()));
        lane.complete(&purge);
        assert_eq!(handle.status(), ProviderStatus::Recovering);
        assert_eq!(handle.submit(&purge), ProviderSubmission::Accepted);
        assert_eq!(lane.commands.try_recv(), Ok(purge.clone()));
        lane.complete(&purge);
        handle.admission.lock().unwrap().recovery_generation = None;
        assert_eq!(handle.submit(&purge), ProviderSubmission::Busy);
        assert_eq!(handle.status(), ProviderStatus::Blocked);
    }

    #[tokio::test]
    async fn retirement_waits_for_running_recovery_and_runs_even_when_that_scan_fails() {
        let (handle, lane) = ProviderLane::new();
        let scanning = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let purged = Arc::new(Notify::new());
        let scan_started = Arc::clone(&scanning);
        let scan_release = Arc::clone(&release);
        let purge_done = Arc::clone(&purged);
        handle.recover();
        let task = tokio::spawn(lane.run(
            move || {
                let started = Arc::clone(&scan_started);
                let release = Arc::clone(&scan_release);
                async move {
                    started.notify_one();
                    release.notified().await;
                    false.into()
                }
            },
            move |_| {
                let done = Arc::clone(&purge_done);
                async move {
                    done.notify_one();
                }
            },
        ));
        scanning.notified().await;
        assert_eq!(
            handle.submit(&ProviderOperation::Purge {
                connection_id: "connection-a".to_owned(),
                action: RetirementAction::ConfirmRetirement,
            }),
            ProviderSubmission::Accepted
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(10), purged.notified())
                .await
                .is_err()
        );
        release.notify_one();
        tokio::time::timeout(Duration::from_secs(2), purged.notified())
            .await
            .unwrap();
        handle.cancel();
        task.await.unwrap();
    }

    #[test]
    fn provider_rate_windows_are_per_connection_and_have_no_timer_retry() {
        let (handle, mut lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        let now = Instant::now();
        for step in 0..OBSERVATION_LIMIT {
            let accepted_at = now + OBSERVATION_MINIMUM_SPACING * u32::try_from(step).unwrap();
            let operation = observe("connection-a", "example.com");
            assert_eq!(
                handle.submit_at(&operation, accepted_at),
                ProviderSubmission::Accepted
            );
            assert_eq!(lane.commands.try_recv(), Ok(operation.clone()));
            lane.complete(&operation);
        }
        assert_eq!(
            handle.submit_at(
                &observe("connection-a", "example.com"),
                now + Duration::from_secs(59)
            ),
            ProviderSubmission::RateLimited
        );
        assert_eq!(
            handle.submit_at(&observe("connection-b", "example.com"), now),
            ProviderSubmission::Accepted
        );
    }

    #[tokio::test]
    async fn admitted_operation_drains_and_join_prevents_later_operations() {
        let (handle, lane) = ProviderLane::new();
        let admitted = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let operations = Arc::new(AtomicUsize::new(0));
        let recovered = Arc::new(Notify::new());
        let recovery_completed = Arc::clone(&recovered);
        let operation_admitted = Arc::clone(&admitted);
        let operation_release = Arc::clone(&release);
        let operation_count = Arc::clone(&operations);
        handle.recover();
        let task = tokio::spawn(lane.run(
            move || {
                let recovered = Arc::clone(&recovery_completed);
                async move {
                    recovered.notify_one();
                    true.into()
                }
            },
            move |_| {
                let admitted = Arc::clone(&operation_admitted);
                let release = Arc::clone(&operation_release);
                let operations = Arc::clone(&operation_count);
                async move {
                    operations.fetch_add(1, Ordering::SeqCst);
                    admitted.notify_one();
                    release.notified().await;
                }
            },
        ));
        recovered.notified().await;
        assert_eq!(
            handle.submit(&observe("connection-a", "example.com")),
            ProviderSubmission::Accepted
        );
        admitted.notified().await;

        handle.cancel();
        release.notify_one();
        task.await.unwrap();

        assert_eq!(
            handle.submit(&observe("connection-b", "other.example")),
            ProviderSubmission::Unavailable
        );
        assert_eq!(operations.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn distinct_families_run_concurrently_while_same_family_operations_serialize() {
        let (handle, lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        let barrier = Arc::new(tokio::sync::Barrier::new(4));
        let in_flight = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let entered = Arc::new(AtomicUsize::new(0));
        let all_entered = Arc::new(Notify::new());

        let worker_barrier = Arc::clone(&barrier);
        let worker_in_flight = Arc::clone(&in_flight);
        let worker_peak = Arc::clone(&peak);
        let worker_entered = Arc::clone(&entered);
        let worker_all_entered = Arc::clone(&all_entered);

        let task = tokio::spawn(lane.run(
            || async { true.into() },
            move |_| {
                let barrier = Arc::clone(&worker_barrier);
                let in_flight = Arc::clone(&worker_in_flight);
                let peak = Arc::clone(&worker_peak);
                let entered = Arc::clone(&worker_entered);
                let all_entered = Arc::clone(&worker_all_entered);
                async move {
                    let current = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(current, Ordering::SeqCst);
                    if entered.fetch_add(1, Ordering::SeqCst) + 1 == 3 {
                        all_entered.notify_one();
                    }
                    barrier.wait().await;
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                }
            },
        ));

        let cf_dns = ProviderOperation::CloudflareRegistrarAccountRefreshDns {
            connection_id: "cf-1".into(),
        };
        let ship_refresh = ProviderOperation::SpaceshipRefresh {
            connection_id: "ship-1".into(),
        };
        let (preview_op, _preview_rx) =
            crate::command_handlers::sellerhub_dns::DnsPreviewOperation::new(
                gooddealer_local_storage::SellerHubDnsRequest {
                    schema_version: 1,
                    parent_plan_id: "plan-1".into(),
                    domain: "example.com".into(),
                },
            );
        let preview = ProviderOperation::SellerHubDnsPreview(preview_op);

        assert_eq!(handle.submit(&cf_dns), ProviderSubmission::Accepted);
        assert_eq!(handle.submit(&ship_refresh), ProviderSubmission::Accepted);
        assert_eq!(handle.submit(&preview), ProviderSubmission::Accepted);

        tokio::time::timeout(Duration::from_secs(2), all_entered.notified())
            .await
            .unwrap();
        // Same-family collisions serialize or coalesce while independent families stay busy/ready.
        assert_eq!(
            handle.submit(&ProviderOperation::CloudflareRegistrarAccountRefresh {
                connection_id: "cf-1".into(),
            }),
            ProviderSubmission::Busy
        );
        assert_eq!(handle.submit(&cf_dns), ProviderSubmission::Accepted);
        assert_eq!(
            handle.submit(&ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into(),
            }),
            ProviderSubmission::Busy
        );
        assert_eq!(
            handle.submit(&ProviderOperation::SellerHubRefresh {
                connection_id: "sh-1".into(),
            }),
            ProviderSubmission::Busy
        );
        assert_eq!(
            handle.cloudflare_registrar_account_status(),
            ProviderStatus::Busy
        );
        assert_eq!(handle.spaceship_status(), ProviderStatus::Busy);
        assert_eq!(handle.sellerhub_status(), ProviderStatus::Busy);
        assert_eq!(handle.afternic_status(), ProviderStatus::Ready);

        barrier.wait().await;
        handle.cancel();
        tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(peak.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn cancel_drains_all_concurrent_in_flight_families_before_returning() {
        let (handle, lane) = ProviderLane::new();
        lane.finish_recovery(Some(0), true);
        let release = Arc::new(Notify::new());
        let entered = Arc::new(AtomicUsize::new(0));
        let both_entered = Arc::new(Notify::new());

        let worker_release = Arc::clone(&release);
        let worker_entered = Arc::clone(&entered);
        let worker_both = Arc::clone(&both_entered);

        let mut task = tokio::spawn(lane.run(
            || async { true.into() },
            move |_| {
                let release = Arc::clone(&worker_release);
                let entered = Arc::clone(&worker_entered);
                let both = Arc::clone(&worker_both);
                async move {
                    if entered.fetch_add(1, Ordering::SeqCst) + 1 == 2 {
                        both.notify_one();
                    }
                    release.notified().await;
                }
            },
        ));

        assert_eq!(
            handle.submit(&ProviderOperation::CloudflareRegistrarAccountRefreshDns {
                connection_id: "cf-1".into(),
            }),
            ProviderSubmission::Accepted
        );
        assert_eq!(
            handle.submit(&ProviderOperation::SpaceshipRefresh {
                connection_id: "ship-1".into(),
            }),
            ProviderSubmission::Accepted
        );

        tokio::time::timeout(Duration::from_secs(2), both_entered.notified())
            .await
            .unwrap();
        handle.cancel();
        assert!(
            tokio::time::timeout(Duration::from_millis(30), &mut task)
                .await
                .is_err()
        );
        release.notify_waiters();
        tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
    }
}
