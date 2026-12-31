import {
  launchPlatformNames,
  registrarNameserverCapabilityDescriptors,
  type OpenManualTaskRecord,
  type WorkflowIntentKind,
  type WorkflowPlanPreview,
  type WorkflowPlanPreviewStep,
  type WorkflowPlanStatus,
} from "@gooddealer/client-core";
import { formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

export function workflowIntentLabel(locale: Locale, intentKind: WorkflowIntentKind): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  switch (intentKind) {
    case "publish_listings": return copy.workflowIntentPublish;
    case "reprice_listings": return copy.workflowIntentReprice;
    case "update_listing_terms": return copy.workflowIntentUpdateTerms;
    case "delist_listings": return copy.workflowIntentDelist;
    case "reactivate_ownership_review": return copy.workflowIntentReactivateReview;
    case "switch_dns_provider": return copy.workflowIntentSwitchDns;
  }
}

/**
 * Names a plan from its typed intent and steps. The Host's own `title` is an untranslated
 * diagnostic label whose "items" are steps, so the number of distinct domains is counted here.
 */
export function workflowPlanTitle(
  locale: Locale,
  plan: Pick<WorkflowPlanPreview | WorkflowPlanStatus, "intentKind"> & {
    readonly steps: readonly { readonly entityId: string }[];
  },
): string {
  const intent = workflowIntentLabel(locale, plan.intentKind);
  const domains = new Set(plan.steps.map((step) => step.entityId)).size;
  if (domains === 0) return intent;
  return fill(getPresentationCopy(locale, "batchOperation").workflowPlanTitle, {
    intent,
    count: formatNumber(locale, domains),
  });
}

/** The Host formats this reason with the capability it looked for, e.g. `sedo:marketplace:write`. */
const missingMarketplaceConnection =
  /^missing (?:active connection or )?[a-z0-9]+:marketplace:write(?: scope)?$/u;

/**
 * Explains why a step is blocked or manual. The codes are written by the Host's
 * `capability_resolver.rs`; the wire type is free text, so an unrecognized value gets a
 * translated fallback and is never shown as is.
 */
export function workflowBlockedReason(
  locale: Locale,
  step: Pick<WorkflowPlanPreviewStep, "platform"> & { readonly blockedReason: string },
): string {
  const copy = getPresentationCopy(locale, "batchOperation");
  const template = (() => {
    switch (step.blockedReason) {
      case "dns_provider_txt_write_unsupported": return copy.workflowReasonTxtUnsupported;
      case "missing_dns_write_permission": return copy.workflowReasonDnsPermission;
      case "external_dns_no_binding": return copy.workflowReasonExternalDns;
      case "official_api_absent": return copy.workflowReasonNameserverApiAbsent;
      case "missing_registrar_write_scope": return copy.workflowReasonNameserverPermission;
      case "external_registrar": return copy.workflowReasonExternalRegistrar;
      default:
        return missingMarketplaceConnection.test(step.blockedReason)
          ? copy.workflowReasonMarketplaceConnection
          : copy.workflowReasonUnknown;
    }
  })();
  return fill(template, { platform: launchPlatformNames[step.platform] });
}

/**
 * Tells the person what to do for an open manual task. The Host's `instructionSummary` is English
 * only, so the text is chosen from the typed fields by the same rules the Host used to write it.
 * Nameservers and TXT values stay in their own fields, which callers show unchanged.
 */
export function workflowManualInstruction(
  locale: Locale,
  task: Pick<OpenManualTaskRecord, "taskKind" | "entityId" | "platform" | "connectionId">,
): string {
  const copy = getPresentationCopy(locale, "manualTaskInbox");
  const template = (() => {
    switch (task.taskKind) {
      case "dns_verification_txt":
        // Without a connection the domain has no managed zone and `platform` is the marketplace.
        return task.connectionId === null ? copy.instructionTxtExternal : copy.instructionTxtConnected;
      case "nameserver_switch": {
        // Without a connection `platform` may be the DNS target, so that text must not name it.
        if (task.connectionId === null) return copy.instructionNameserverExternal;
        const registrar = registrarNameserverCapabilityDescriptors.find(
          (descriptor) => descriptor.platform === task.platform,
        );
        return registrar?.mode === "official_api_absent"
          ? copy.instructionNameserverApiAbsent
          : copy.instructionNameserverPermission;
      }
      case "registrar_action":
        return copy.instructionConsoleStep;
    }
  })();
  return fill(template, { domain: task.entityId, platform: launchPlatformNames[task.platform] });
}
