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

impl ProviderOperation {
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
            | ProviderOperation::CloudflareRegistrarAccountRevoke { .. } => {
                self.cloudflare_registrar_account
            }
            ProviderOperation::SpaceshipConnect { .. }
            | ProviderOperation::SpaceshipRefresh { .. }
            | ProviderOperation::SpaceshipRevoke { .. } => self.spaceship,
            ProviderOperation::SellerHubDnsStep | ProviderOperation::SellerHubDnsPreview(_) => {
                (self.sellerhub == ProviderRecovery::Complete
                    && self.cloudflare == ProviderRecovery::Complete)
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
    in_flight: Option<ProviderOperation>,
    rates: HashMap<String, ConnectionRateState>,
}

impl Default for ProviderAdmissionState {
    fn default() -> Self {
        Self {
            recovery: false.into(),
            recovery_generation: Some(0),
            in_flight: None,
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
        if let Some(in_flight) = self.in_flight.as_ref() {
            return if matches!(
                operation,
                ProviderOperation::Observe { .. }
                    | ProviderOperation::PorkbunDnsObserve { .. }
                    | ProviderOperation::PorkbunDelegationObserve { .. }
                    | ProviderOperation::CloudflareRegistrarRefresh { .. }
                    | ProviderOperation::CloudflareRegistrarAccountRefresh { .. }
                    | ProviderOperation::AfternicRefresh { .. }
            ) && in_flight == operation
            {
                ProviderAdmission::Coalesced
            } else {
                ProviderAdmission::Busy
            };
        }
        if operation.is_durable_market_step() {
            self.in_flight = Some(operation.clone());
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
        self.in_flight = Some(operation.clone());
        ProviderAdmission::Enqueue
    }

    fn complete(&mut self, operation: &ProviderOperation) {
        if self.in_flight.as_ref() == Some(operation) {
            self.in_flight = None;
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
        self.status_for(|state| state.recovery.cloudflare)
    }
    pub(crate) fn cloudflare_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.cloudflare)
    }
    pub(crate) fn cloudflare_registrar_account_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.cloudflare_registrar_account)
    }
    pub(crate) fn afternic_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.afternic)
    }
    pub(crate) fn afternic_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.afternic)
    }
    pub(crate) fn spaceship_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.spaceship)
    }
    pub(crate) fn sellerhub_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.sellerhub)
    }
    pub(crate) fn sellerhub_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.sellerhub)
    }
    pub(crate) fn aliyun_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.aliyun)
    }
    pub(crate) fn godaddy_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.godaddy)
    }
    pub(crate) fn porkbun_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.porkbun)
    }
    pub(crate) fn atom_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.atom)
    }
    pub(crate) fn atom_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.atom)
    }
    pub(crate) fn sedo_status(&self) -> ProviderStatus {
        self.status_for(|state| state.recovery.sedo)
    }
    pub(crate) fn sedo_recovered(&self) -> bool {
        self.recovered_for(|state| state.recovery.sedo)
    }
    fn status_for(
        &self,
        is_recovering: impl FnOnce(&ProviderAdmissionState) -> ProviderRecovery,
    ) -> ProviderStatus {
        let Ok(admission) = self.admission.lock() else {
            return ProviderStatus::Blocked;
        };
        if admission.recovery_generation.is_none() {
            ProviderStatus::Blocked
        } else if admission.in_flight.is_some() {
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
        let (command_tx, command_rx) = mpsc::channel(1);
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
        Execute: Future<Output = ()>,
    {
        self.run_with_power(recover, execute, None).await;
    }

    pub(crate) async fn run_with_power<R, Recover, E, Execute>(
        mut self,
        mut recover: R,
        mut execute: E,
        power: Option<gooddealer_secure_host_core::NativePowerGate>,
    ) where
        R: FnMut() -> Recover,
        Recover: Future<Output = ProviderRecoveryOutcome>,
        E: FnMut(ProviderOperation) -> Execute,
        Execute: Future<Output = ()>,
    {
        let mut idle_due = Instant::now() + Duration::from_secs(30);
        let mut power_epoch = power.as_ref().map_or(0, |gate| gate.snapshot().epoch);
        loop {
            enum Work {
                Recover,
                Operation(ProviderOperation),
                DurableOperations,
                Power(gooddealer_secure_host_core::NativePowerSnapshot),
            }
            let work = tokio::select! {
                biased;
                changed = self.cancel.changed() => {
                    if changed.is_err() || *self.cancel.borrow() {
                        return;
                    }
                    continue;
                }
                snapshot = power_change(power.as_ref(), power_epoch) => Work::Power(snapshot),
                recovery = self.recovery.recv() => {
                    if recovery.is_none() {
                        return;
                    }
                    Work::Recover
                }
                operation = self.commands.recv() => {
                    let Some(operation) = operation else {
                        return;
                    };
                    Work::Operation(operation)
                }
                () = self.durable_wake.notified(), if power.is_some() => Work::DurableOperations,
                () = tokio::time::sleep_until(idle_due), if power.is_some() => Work::DurableOperations,
            };
            match work {
                Work::Power(snapshot) => {
                    power_epoch = snapshot.epoch;
                    if snapshot.ready && !snapshot.paused {
                        if let Ok(mut admission) = self.admission.lock() {
                            admission.begin_recovery();
                        }
                        let generation = self.recovery_generation();
                        let complete = recover().await;
                        self.finish_recovery(generation, complete);
                    }
                }
                Work::DurableOperations => {
                    idle_due = Instant::now() + Duration::from_secs(30);
                    for operation in DURABLE_MARKET_STEPS {
                        if *self.cancel.borrow() {
                            return;
                        }
                        let admitted = self.admission.lock().is_ok_and(|mut admission| {
                            admission.admit(&operation, Instant::now())
                                == ProviderAdmission::Enqueue
                        });
                        if admitted {
                            execute(operation.clone()).await;
                            self.complete(&operation);
                        }
                    }
                }
                Work::Recover => {
                    let generation = self.recovery_generation();
                    let complete = recover().await;
                    self.finish_recovery(generation, complete);
                }
                Work::Operation(operation) => {
                    // Provider custody work may own a child process or Keychain CAS. Drain the
                    // admitted operation before join so no effect can escape the lane lifetime.
                    execute(operation.clone()).await;
                    self.complete(&operation);
                    self.durable_wake.notify_one();
                    if !*self.cancel.borrow()
                        && matches!(
                            operation,
                            ProviderOperation::AfternicRevoke { .. }
                                | ProviderOperation::SpaceshipRevoke { .. }
                                | ProviderOperation::SellerHubRevoke { .. }
                                | ProviderOperation::AliyunRevoke { .. }
                                | ProviderOperation::GoDaddyRevoke { .. }
                                | ProviderOperation::PorkbunRevoke { .. }
                                | ProviderOperation::CloudflareRegistrarAccountRevoke { .. }
                                | ProviderOperation::SedoRevoke { .. }
                                | ProviderOperation::AtomRevoke { .. }
                        )
                    {
                        let generation = self.recovery_generation();
                        let complete = recover().await;
                        self.finish_recovery(generation, complete);
                    }
                }
            }
            if *self.cancel.borrow() {
                return;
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
            handle.submit(&ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
            }),
            ProviderSubmission::Busy
        );
        assert_eq!(
            lane.commands.try_recv().unwrap(),
            ProviderOperation::SellerHubRefresh {
                connection_id: "seller-connection".into()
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
        assert_eq!(handle.status(), ProviderStatus::Busy);
        assert_eq!(handle.sellerhub_status(), ProviderStatus::Busy);
        assert_eq!(handle.afternic_status(), ProviderStatus::Busy);
        assert_eq!(handle.atom_status(), ProviderStatus::Busy);
        assert_eq!(handle.sedo_status(), ProviderStatus::Busy);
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
                    if items.len() < 19 {
                        wake.wake_durable_operations();
                    } else {
                        wake.cancel();
                        done.notify_one();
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
        assert_eq!(
            *observed.lock().unwrap(),
            vec![
                revoke,
                ProviderOperation::AfternicDelistStep,
                ProviderOperation::AfternicListingWriteStep,
                ProviderOperation::AtomStandardDelistStep,
                ProviderOperation::AtomStandardListingStep,
                ProviderOperation::SedoListingWriteStep,
                ProviderOperation::SellerHubDelistStep,
                ProviderOperation::SellerHubBinStep,
                ProviderOperation::SellerHubCreateStep,
                ProviderOperation::SellerHubDnsStep,
                ProviderOperation::AfternicDelistStep,
                ProviderOperation::AfternicListingWriteStep,
                ProviderOperation::AtomStandardDelistStep,
                ProviderOperation::AtomStandardListingStep,
                ProviderOperation::SedoListingWriteStep,
                ProviderOperation::SellerHubDelistStep,
                ProviderOperation::SellerHubBinStep,
                ProviderOperation::SellerHubCreateStep,
                ProviderOperation::SellerHubDnsStep,
            ]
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
            handle.submit(&observe("cf-a", "example.com")),
            ProviderSubmission::Busy
        );
        assert_eq!(lane.commands.try_recv().unwrap(), revoke);
        lane.complete(&revoke);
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
            handle.submit(&ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
            }),
            ProviderSubmission::Busy
        );
        assert_eq!(lane.commands.try_recv().unwrap(), revoke);
        lane.complete(&revoke);
        assert_eq!(
            handle.submit(&ProviderOperation::SpaceshipConnect {
                display_label: "Spaceship".into()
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
}
