import { projectBatchOperationList } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";

import { BatchList, workflowPlanTitle, WorkflowWorkbench, type ListingActionPrefill } from "../../features/operations/batch-operations";
import { hostWindowSize, useHostRouteRead } from "../host-route-read";
import { HostRouteStatus } from "../host-route-status";
import type { AuthoritativeWorkspacePorts } from "../workspace-publication";

/**
 * General history remains a Host-generation projection. Afternic's concrete removal journey uses
 * its persisted opaque plan references; synthetic presentation row IDs never authorize an action.
 */
export function BatchRoute({ locale, ports, readGeneration, revision, onStale, readOnly, prefill, batchSeed }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly revision: number;
  readonly onStale: () => void;
  readonly readOnly: boolean;
  /** The sales-desk row action that opened this route; its panel comes first, prefilled. */
  readonly prefill: ListingActionPrefill | null;
  /** Domains selected in Domains before jumping to Batch operations. */
  readonly batchSeed: { readonly domains: readonly string[]; readonly intent?: "create" | "update" | "switch_dns"; readonly seq: number } | null;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const { state, retry } = useHostRouteRead(
    ports.batches, (port, request) => port.loadBatchOperations(request), readGeneration, onStale,
    (windows) => projectBatchOperationList(windows, (row) => workflowPlanTitle(locale, { ...row, domainCount: row.targetCount })),
    // Titles are named in the current language while projecting, so a language change reads again.
    { windowSize: hostWindowSize, restartKey: locale },
  );
  const initialIntentKind = batchSeed?.intent === "create"
    ? ("publish_listings" as const)
    : batchSeed?.intent === "update"
      ? ("reprice_listings" as const)
      : batchSeed?.intent === "switch_dns"
        ? ("switch_dns_provider" as const)
        : undefined;
  return (
    <>
      <WorkflowWorkbench
        locale={locale}
        writable={!readOnly}
        workflows={ports.workflows}
        prefill={prefill}
        {...(batchSeed === null ? {} : { initialDomains: batchSeed.domains, initialSeq: batchSeed.seq })}
        {...(initialIntentKind === undefined ? {} : { initialIntentKind })}
        revision={revision}
        onChanged={onStale}
      />
      {state.kind === "ready"
        ? <BatchList locale={locale} jobs={state.value.items} creationAvailability={state.value.creationAvailability} />
        : <HostRouteStatus state={state} copy={copy} onRetry={retry} />}
    </>
  );
}
