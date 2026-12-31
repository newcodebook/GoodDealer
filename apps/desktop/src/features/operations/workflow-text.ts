import { launchPlatformNames, type OpenManualTaskRecord, type WorkflowIntentKind, type WorkflowPlanPreviewStep } from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type DesktopCopy, type Locale } from "@gooddealer/i18n";

type BatchCopy = DesktopCopy["batchOperation"];

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

function intentLabels(locale: Locale): Readonly<Record<WorkflowIntentKind, string>> {
  const copy = getPresentationCopy(locale, "batchOperation");
  return {
    publish_listings: copy.workflowIntentPublish,
    reprice_listings: copy.workflowIntentReprice,
    update_listing_terms: copy.workflowIntentUpdateTerms,
    delist_listings: copy.workflowIntentDelist,
    reactivate_ownership_review: copy.workflowIntentReactivateReview,
    switch_dns_provider: copy.workflowIntentSwitchDns,
  };
}

export function workflowIntentLabel(locale: Locale, intentKind: WorkflowIntentKind): string {
  return intentLabels(locale)[intentKind];
}

/**
 * Names a workflow plan by what it does and how many domains it covers. The Host stores an internal
 * title because the plan hash covers it; it is shown only for an operation this version cannot name.
 */
export function workflowPlanTitle(locale: Locale, plan: { readonly operationKind: string; readonly domainCount: number; readonly title: string }): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  const intents: Readonly<Record<string, string>> = intentLabels(locale);
  const intent = Object.hasOwn(intents, plan.operationKind) ? intents[plan.operationKind] : undefined;
  if (intent === undefined) return plan.title;
  return fill(plan.domainCount === 1 ? copy.workflowPlanTitleOne : copy.workflowPlanTitleMany, { intent, count: formatNumber(locale, plan.domainCount) });
}

export function workflowDomainCount(steps: readonly { readonly entityId: string }[]): number {
  return new Set(steps.map(({ entityId }) => entityId)).size;
}

interface ManualReason {
  readonly why: string;
  readonly todo: string;
}

/** Every reason the Host's planner gives for leaving a step to the person, or null for another one. */
function manualReason(copy: BatchCopy, reason: string): ManualReason | null {
  switch (reason) {
    case "official_api_absent": return { why: copy.manualReasonOfficialApiAbsent, todo: copy.manualStepNameservers };
    case "missing_registrar_write_scope": return { why: copy.manualReasonMissingRegistrarScope, todo: copy.manualStepNameservers };
    case "external_registrar": return { why: copy.manualReasonExternalRegistrar, todo: copy.manualStepNameserversExternal };
    case "dns_provider_txt_write_unsupported": return { why: copy.manualReasonTxtUnsupported, todo: copy.manualStepTxt };
    case "missing_dns_write_permission": return { why: copy.manualReasonMissingDnsScope, todo: copy.manualStepTxt };
    case "external_dns_no_binding": return { why: copy.manualReasonExternalDns, todo: copy.manualStepTxtExternal };
    default: return null;
  }
}

type ManualStep = Pick<WorkflowPlanPreviewStep, "entityId" | "platform" | "mode" | "blockedReason" | "manualInstructionSummary">;

const subject = (step: Pick<ManualStep, "entityId" | "platform">) => ({ domain: step.entityId, platform: launchPlatformNames[step.platform] });

/** The planner blocks a step when no connection can make its change, and names the capability it looked for. */
const missingConnection = /^missing (?:active connection or )?[a-z0-9]+(?::[a-z_]+)+(?: scope)?$/u;

/** Why a planned step does not run by itself. A reason this version does not know is never shown as sent. */
export function workflowBlockedReason(locale: Locale, step: ManualStep): string | null {
  if (step.blockedReason === null) return null;
  const copy = getPresentationCopy(locale, "batchOperation");
  const text = step.mode === "blocked" && missingConnection.test(step.blockedReason)
    ? copy.blockedReasonNoConnection
    : manualReason(copy, step.blockedReason)?.why ?? copy.blockedReasonUnknown;
  return fill(text, subject(step));
}

/** What the person does for a manual step; the Host's own sentence covers a reason not known here. */
export function workflowStepInstruction(locale: Locale, step: ManualStep): string | null {
  const known = step.blockedReason === null ? null : manualReason(getPresentationCopy(locale, "batchOperation"), step.blockedReason);
  return known === null ? step.manualInstructionSummary : fill(known.todo, subject(step));
}

/**
 * What the person does for an open task. A task records no reason, but it has a connection exactly
 * when the change is made at a platform connected here, and none when it is made elsewhere.
 */
export function manualTaskInstruction(locale: Locale, task: Pick<OpenManualTaskRecord, "entityId" | "platform" | "connectionId" | "taskKind">): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  const external = task.connectionId === null;
  const template: Readonly<Record<OpenManualTaskRecord["taskKind"], string>> = {
    nameserver_switch: external ? copy.manualStepNameserversExternal : copy.manualStepNameservers,
    dns_verification_txt: external ? copy.manualStepTxtExternal : copy.manualStepTxt,
    registrar_action: copy.manualStepOther,
  };
  return fill(template[task.taskKind], subject(task));
}

/** Which source records the plan leaves behind; null when it moves every record it observed. */
export function skippedRecordsText(locale: Locale, step: Pick<WorkflowPlanPreviewStep, "unmigratedRecordCount" | "unmigratedRecordTypes">): string | null {
  if (step.unmigratedRecordCount === 0) return null;
  const copy = getPresentationCopy(locale, "batchOperation");
  const types = step.unmigratedRecordTypes.map((type) => type === "TXT_VERIFICATION" ? copy.recordTypeVerificationTxt : type);
  return fill(copy.recordsNotMigrated, { count: formatNumber(locale, step.unmigratedRecordCount), types: types.join(", ") });
}
