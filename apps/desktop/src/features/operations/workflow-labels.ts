import type { OpenManualTaskRecord, WorkflowPlanStatus } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";

type WorkflowStep = WorkflowPlanStatus["steps"][number];
type StepKind = WorkflowStep["stepKind"];
type StepStatus = WorkflowStep["effectiveStatus"];
type ReconcileReason = NonNullable<WorkflowStep["reconcileReason"]>;

function stepKindLabels(locale: Locale): Readonly<Record<StepKind, string>> {
  const copy = getPresentationCopy(locale, "batchOperation");
  return {
    dns_zone_provision: copy.stepDnsZoneProvision,
    dns_record_import: copy.stepDnsRecordImport,
    registrar_nameserver_update: copy.stepNameserverUpdate,
    dns_verification_txt_publish: copy.stepVerificationTxtPublish,
    marketplace_listing_create: copy.stepListingCreate,
    marketplace_listing_reprice: copy.stepListingReprice,
    marketplace_listing_terms_update: copy.stepListingTermsUpdate,
    marketplace_listing_delist: copy.stepListingDelist,
    marketplace_ownership_review_reactivate: copy.stepOwnershipReviewReactivate,
    dns_zone_reconcile_and_succeed: copy.stepZoneReconcile,
    manual_task: copy.stepManualTask,
  };
}

/** What a workflow step does, in the words the rest of the Desktop uses for that operation. */
export function workflowStepKindLabel(locale: Locale, kind: StepKind): string {
  return stepKindLabels(locale)[kind];
}

export function workflowStepStatusLabel(locale: Locale, status: StepStatus): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  const labels: Readonly<Record<StepStatus, string>> = {
    pending: copy.stepPending,
    blocked: copy.stepBlocked,
    queued: copy.queued,
    running: copy.running,
    succeeded: copy.success,
    waiting_remote: copy.waitingConfirmation,
    manual_action_required: copy.manual,
    failed_retryable: copy.retryable,
    outcome_unknown: copy.unknownResult,
    failed_final: copy.finalFailure,
    cancelled: copy.cancelled,
    rolled_back: copy.rolledBack,
  };
  return labels[status];
}

export function workflowReconcileReasonLabel(locale: Locale, reason: ReconcileReason): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  const labels: Readonly<Record<ReconcileReason, string>> = {
    postcondition_pending: copy.reasonPostconditionPending,
    ownership_verifying: copy.reasonOwnershipVerifying,
    provider_rejected: copy.reasonProviderRejected,
    precondition_changed: copy.reasonPreconditionChanged,
    connection_changed: copy.reasonConnectionChanged,
    provider_state_blocked: copy.reasonProviderStateBlocked,
    still_present: copy.reasonStillPresent,
    read_failed: copy.reasonReadFailed,
  };
  return labels[reason];
}

export function manualTaskKindLabel(locale: Locale, kind: OpenManualTaskRecord["taskKind"]): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  const labels: Readonly<Record<OpenManualTaskRecord["taskKind"], string>> = {
    dns_verification_txt: copy.taskAddVerificationTxt,
    nameserver_switch: copy.stepNameserverUpdate,
    registrar_action: copy.taskRegistrarAction,
  };
  return labels[kind];
}

/**
 * A manual task names its capability with an open token, often a step kind. A token this version
 * does not know stays as the Host sent it, so the row never claims an operation it cannot name.
 */
export function manualTaskCapabilityLabel(locale: Locale, capability: string): string {
  const labels: Readonly<Record<string, string>> = stepKindLabels(locale);
  return Object.hasOwn(labels, capability) ? labels[capability] ?? capability : capability;
}
