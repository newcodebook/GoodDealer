//! Native V2 Provider scheduling lane with serialized interactive commands, background scans,
//! timer-driven durable workflow progression, and power/cancellation fencing.

use std::future::Future;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU8, Ordering},
};

use gooddealer_local_storage::{
    PortableCredentialRestoreSummary, PortableVaultCredentialEntry, ProviderConnectionRecord,
};
use gooddealer_secure_host_core::NativePowerGate;
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::time::Instant;

use crate::provider_runtime::workflow_runner::StepAdvance;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProviderOperation {
    Connect {
        platform: String,
        display_label: Option<String>,
    },
    Rotate {
        connection_id: String,
        display_label: Option<String>,
    },
    Refresh {
        connection_id: Option<String>,
        platform: Option<String>,
    },
    Revoke {
        connection_id: String,
        purge_secret: bool,
    },
    ObserveDomain {
        entity_id: String,
        platform: Option<String>,
    },
    ManualTaskRecheck {
        task_id: String,
    },
    SnapshotPortableVault {
        connections: Vec<ProviderConnectionRecord>,
    },
    RestorePortableVault {
        entries: Vec<PortableVaultCredentialEntry>,
    },
    WorkflowStep,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProviderOperationOutcome {
    Connected(Box<ProviderConnectionRecord>),
    Rotated(Box<ProviderConnectionRecord>),
    Refreshed { refreshed_count: usize },
    Revoked(Box<ProviderConnectionRecord>),
    DomainObserved,
    ManualRecheck { resolved: bool },
    PortableVaultSnapshotted(Vec<PortableVaultCredentialEntry>),
    PortableVaultRestored(Box<PortableCredentialRestoreSummary>),
    WorkflowStep(StepAdvance),
}

pub(crate) struct ProviderRequest {
    pub(crate) operation: ProviderOperation,
    pub(crate) reply: Option<oneshot::Sender<Result<ProviderOperationOutcome, &'static str>>>,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProviderSubmission {
    Accepted,
    Busy,
    Recovering,
    Blocked,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum ProviderStatus {
    Recovering = 0,
    Ready = 1,
    Busy = 2,
    Blocked = 3,
}

impl ProviderStatus {
    pub(crate) const fn from_u8(val: u8) -> Self {
        match val {
            1 => Self::Ready,
            2 => Self::Busy,
            3 => Self::Blocked,
            _ => Self::Recovering,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Recovering => "recovering",
            Self::Ready => "ready",
            Self::Busy => "busy",
            Self::Blocked => "blocked",
        }
    }
}

#[derive(Clone)]
pub(crate) struct ProviderLaneHandle {
    interactive_tx: mpsc::Sender<ProviderRequest>,
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "keeps the background mpsc sender open so background_rx does not close"
        )
    )]
    background_tx: mpsc::Sender<ProviderOperation>,
    recover_requested: Arc<AtomicBool>,
    recover_notify: Arc<Notify>,
    durable_wake: Arc<Notify>,
    status: Arc<AtomicU8>,
    closed: Arc<AtomicBool>,
    cancel: watch::Sender<bool>,
}

impl ProviderLaneHandle {
    pub(crate) fn status(&self) -> ProviderStatus {
        ProviderStatus::from_u8(self.status.load(Ordering::Acquire))
    }

    pub(crate) fn recover(&self) {
        self.recover_requested.store(true, Ordering::Release);
        self.recover_notify.notify_one();
    }

    pub(crate) fn wake_durable_operations(&self) {
        self.durable_wake.notify_one();
    }

    pub(crate) fn cancel(&self) {
        self.closed.store(true, Ordering::Release);
        let _ = self.cancel.send(true);
    }

    #[cfg(test)]
    pub(crate) fn submit(&self, operation: &ProviderOperation) -> ProviderSubmission {
        if self.closed.load(Ordering::Acquire) {
            return ProviderSubmission::Closed;
        }
        match self.status() {
            ProviderStatus::Recovering => return ProviderSubmission::Recovering,
            ProviderStatus::Blocked => return ProviderSubmission::Blocked,
            ProviderStatus::Ready | ProviderStatus::Busy => {}
        }
        match self.background_tx.try_send(operation.clone()) {
            Ok(()) => ProviderSubmission::Accepted,
            Err(mpsc::error::TrySendError::Full(_)) => ProviderSubmission::Busy,
            Err(mpsc::error::TrySendError::Closed(_)) => ProviderSubmission::Closed,
        }
    }

    pub(crate) async fn execute(
        &self,
        operation: ProviderOperation,
    ) -> Result<ProviderOperationOutcome, &'static str> {
        if self.closed.load(Ordering::Acquire) {
            return Err("local_operation_blocked");
        }
        let (tx, rx) = oneshot::channel();
        self.interactive_tx
            .send(ProviderRequest {
                operation,
                reply: Some(tx),
            })
            .await
            .map_err(|_| "local_operation_blocked")?;
        rx.await.map_err(|_| "local_operation_blocked")?
    }
}

pub(crate) struct ProviderLane {
    interactive_rx: mpsc::Receiver<ProviderRequest>,
    background_rx: mpsc::Receiver<ProviderOperation>,
    recover_requested: Arc<AtomicBool>,
    recover_notify: Arc<Notify>,
    durable_wake: Arc<Notify>,
    status: Arc<AtomicU8>,
    cancel: watch::Receiver<bool>,
    on_status_changed: Option<Arc<dyn Fn() + Send + Sync>>,
}

impl ProviderLane {
    #[cfg(test)]
    pub(crate) fn new() -> (ProviderLaneHandle, Self) {
        Self::new_inner(None)
    }

    pub(crate) fn with_status_notifier(
        on_status_changed: Arc<dyn Fn() + Send + Sync>,
    ) -> (ProviderLaneHandle, Self) {
        Self::new_inner(Some(on_status_changed))
    }

    fn new_inner(
        on_status_changed: Option<Arc<dyn Fn() + Send + Sync>>,
    ) -> (ProviderLaneHandle, Self) {
        let (interactive_tx, interactive_rx) = mpsc::channel(16);
        let (background_tx, background_rx) = mpsc::channel(32);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let recover_requested = Arc::new(AtomicBool::new(false));
        let recover_notify = Arc::new(Notify::new());
        let durable_wake = Arc::new(Notify::new());
        let status = Arc::new(AtomicU8::new(ProviderStatus::Recovering as u8));
        let closed = Arc::new(AtomicBool::new(false));

        let handle = ProviderLaneHandle {
            interactive_tx,
            background_tx,
            recover_requested: Arc::clone(&recover_requested),
            recover_notify: Arc::clone(&recover_notify),
            durable_wake: Arc::clone(&durable_wake),
            status: Arc::clone(&status),
            closed,
            cancel: cancel_tx,
        };
        let lane = Self {
            interactive_rx,
            background_rx,
            recover_requested,
            recover_notify,
            durable_wake,
            status,
            cancel: cancel_rx,
            on_status_changed,
        };
        (handle, lane)
    }

    #[cfg(test)]
    pub(crate) async fn run<R, Recover, E, Execute>(self, recover: R, mut execute: E)
    where
        R: FnMut() -> Recover,
        Recover: Future<Output = bool>,
        E: FnMut(ProviderOperation) -> Execute,
        Execute: Future<Output = ()>,
    {
        self.run_with_power(
            recover,
            move |req| {
                let op = req.operation;
                let fut = execute(op);
                async move {
                    fut.await;
                    None
                }
            },
            None,
        )
        .await;
    }

    pub(crate) async fn run_with_power<R, Recover, E, Execute>(
        mut self,
        mut recover: R,
        mut execute: E,
        power: Option<NativePowerGate>,
    ) where
        R: FnMut() -> Recover,
        Recover: Future<Output = bool>,
        E: FnMut(ProviderRequest) -> Execute,
        Execute: Future<Output = Option<StepAdvance>>,
    {
        enum Event {
            Cancelled,
            Recover,
            Interactive(Option<ProviderRequest>),
            Background(Option<ProviderOperation>),
            DurableWake,
            Timer,
            Power(gooddealer_secure_host_core::NativePowerSnapshot),
        }

        let mut recovered_ok = false;
        let mut power_epoch = power.as_ref().map_or(0, |gate| gate.snapshot().epoch);
        let mut next_workflow_due: Option<Instant> = None;

        loop {
            if self.is_cancelled() {
                return;
            }
            if self.recover_requested.swap(false, Ordering::AcqRel) {
                self.set_status(ProviderStatus::Recovering);
                recovered_ok = recover().await;
                self.set_status(if recovered_ok {
                    ProviderStatus::Ready
                } else {
                    ProviderStatus::Blocked
                });
                if recovered_ok {
                    next_workflow_due = Some(Instant::now());
                }
            }

            let event = tokio::select! {
                biased;
                changed = self.cancel.changed() => {
                    let _ = changed;
                    Event::Cancelled
                }
                () = self.recover_notify.notified() => Event::Recover,
                req = self.interactive_rx.recv() => Event::Interactive(req),
                snap = power_change(power.as_ref(), power_epoch) => Event::Power(snap),
                op = self.background_rx.recv(), if recovered_ok => Event::Background(op),
                () = self.durable_wake.notified(), if recovered_ok => Event::DurableWake,
                () = wait_deadline(next_workflow_due), if recovered_ok => Event::Timer,
            };

            match event {
                Event::Cancelled | Event::Interactive(None) | Event::Background(None) => return,
                Event::Recover => {}
                Event::Power(snap) => {
                    power_epoch = snap.epoch;
                    if recovered_ok && snap.ready {
                        next_workflow_due = Some(Instant::now());
                    }
                }
                Event::Interactive(Some(req)) => {
                    self.set_status(ProviderStatus::Busy);
                    let step_adv = execute(req).await;
                    self.set_status(if recovered_ok {
                        ProviderStatus::Ready
                    } else {
                        ProviderStatus::Blocked
                    });
                    if recovered_ok {
                        update_due(&mut next_workflow_due, step_adv);
                    }
                }
                Event::Background(Some(op)) => {
                    self.set_status(ProviderStatus::Busy);
                    let step_adv = execute(ProviderRequest {
                        operation: op,
                        reply: None,
                    })
                    .await;
                    self.set_status(ProviderStatus::Ready);
                    update_due(&mut next_workflow_due, step_adv);
                }
                Event::DurableWake | Event::Timer => {
                    next_workflow_due = None;
                    self.set_status(ProviderStatus::Busy);
                    let step_adv = execute(ProviderRequest {
                        operation: ProviderOperation::WorkflowStep,
                        reply: None,
                    })
                    .await;
                    self.set_status(ProviderStatus::Ready);
                    update_due(&mut next_workflow_due, step_adv.or(Some(StepAdvance::Idle)));
                }
            }
        }
    }

    fn is_cancelled(&self) -> bool {
        *self.cancel.borrow()
    }

    fn set_status(&self, next: ProviderStatus) {
        let prev = self.status.swap(next as u8, Ordering::AcqRel);
        if prev != next as u8
            && matches!(next, ProviderStatus::Ready | ProviderStatus::Blocked)
            && !self.is_cancelled()
            && let Some(notify) = &self.on_status_changed
        {
            notify();
        }
    }
}

fn update_due(slot: &mut Option<Instant>, advance: Option<StepAdvance>) {
    match advance {
        Some(StepAdvance::ContinueImmediately) => {
            *slot = Some(Instant::now());
        }
        Some(StepAdvance::WakeAfter(dur)) => {
            let candidate = Instant::now() + dur;
            *slot = Some(slot.map_or(candidate, |prev| prev.min(candidate)));
        }
        Some(StepAdvance::Idle) | None => {}
    }
}

async fn power_change(
    power: Option<&NativePowerGate>,
    epoch: u64,
) -> gooddealer_secure_host_core::NativePowerSnapshot {
    match power {
        Some(gate) => gate.wait_for_epoch_change(epoch).await,
        None => std::future::pending().await,
    }
}

async fn wait_deadline(deadline: Option<Instant>) {
    match deadline {
        Some(instant) => tokio::time::sleep_until(instant).await,
        None => std::future::pending::<()>().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_status_maps_cleanly_between_u8_and_closed_strings() {
        for (raw, expected) in [(0, "recovering"), (1, "ready"), (2, "busy"), (3, "blocked")] {
            assert_eq!(ProviderStatus::from_u8(raw).as_str(), expected);
        }
    }

    #[test]
    fn status_notifier_fires_only_when_entering_ready_or_blocked() {
        let notifications = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = Arc::clone(&notifications);
        let (_handle, lane) = ProviderLane::with_status_notifier(Arc::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        }));
        lane.set_status(ProviderStatus::Busy);
        assert_eq!(notifications.load(Ordering::SeqCst), 0);
        lane.set_status(ProviderStatus::Ready);
        assert_eq!(notifications.load(Ordering::SeqCst), 1);
        lane.set_status(ProviderStatus::Ready);
        assert_eq!(notifications.load(Ordering::SeqCst), 1);
        lane.set_status(ProviderStatus::Blocked);
        assert_eq!(notifications.load(Ordering::SeqCst), 2);
    }
}
