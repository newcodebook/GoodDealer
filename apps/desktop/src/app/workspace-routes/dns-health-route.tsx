import { parseAssetLibraryQuery, projectDnsHealthViewModel, type CanonicalDomainName } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import type { ToastItem } from "@gooddealer/ui";
import { useEffect, useState } from "react";

import { DnsVerification } from "../../features/dns";
import { WorkflowProgressDrawer } from "../../features/operations/batch-operations";
import { SwitchDnsModal } from "../../features/portfolio";
import { changeHostPage, recoverHostPage, useHostRouteRead } from "../host-route-read";
import { HostRouteStatus, withReadFailure } from "../host-route-status";
import { readAuthoritativeWorkspacePublication, type AuthoritativeWorkspacePorts, type AuthoritativeWorkspacePublication } from "../workspace-publication";

/** Rows per DNS page until the person picks another size; within the Host's 200-row window. */
const dnsPageSize = 50;

/**
 * Reads one DNS health page for one Host generation; the Host searches by domain prefix and reports
 * workspace-wide counts, so the page never reads every window. A window from a newer generation
 * means the workspace publication is stale, so the root republishes instead of stitching reads.
 */
export function DnsHealthRoute({ locale, ports, readGeneration, revision, writable, onStale, onPublication, onNotify, onFailure, onOpenAsset, onOpenPlatforms }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly revision: number;
  readonly writable: boolean;
  readonly onStale: () => void;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
  readonly onOpenAsset: (domainId: string) => void;
  readonly onOpenPlatforms?: (() => void) | undefined;
}) {
  const copy = getPresentationCopy(locale, "dnsVerification");
  const shellCopy = getPresentationCopy(locale, "shell");
  const [bindingId, setBindingId] = useState<string | null>(null);
  const [switchDnsDomain, setSwitchDnsDomain] = useState<CanonicalDomainName | null>(null);
  const [activeWorkflowPlanId, setActiveWorkflowPlanId] = useState<string | null>(null);
  // Binding is a local write from Host-verified Zone evidence; the Host re-checks that evidence
  // and the read generation, and a committed bind republishes the workspace at its receipt. A
  // read-only surface is never handed the write.
  const bindProvider = writable ? ports.business.bindDomainAssetProvider : undefined;
  const bindZone = bindProvider !== undefined
    ? (
      row: { readonly domainAssetId: string },
      options?: { readonly targetProvider?: "cloudflare" | "porkbun"; readonly userConfirmed?: boolean },
    ) => {
      if (bindingId !== null) return;
      setBindingId(row.domainAssetId);
      const request = {
        schemaVersion: 1 as const,
        expectedReadGeneration: readGeneration,
        entityId: row.domainAssetId as CanonicalDomainName,
        ...(options?.targetProvider === undefined ? {} : { targetProvider: options.targetProvider }),
        ...(options?.userConfirmed === undefined ? {} : { userConfirmed: options.userConfirmed }),
      };
      void bindProvider.call(ports.business, request)
        .then((receipt) => readAuthoritativeWorkspacePublication(ports, receipt.readGeneration))
        .then((pub) => {
          onPublication(pub);
          onNotify({ tone: "success", title: shellCopy.toastZoneBound.replace("{domain}", row.domainAssetId) });
        }, onFailure)
        .finally(() => setBindingId(null));
    }
    : undefined;
  const [page, setPage] = useState({ startIndex: 0, size: dnsPageSize });
  const [text, setText] = useState("");
  // The Host accepts the asset library's canonical prefix; other text can match no domain, so it is
  // shown as an empty result instead of being sent.
  let query: string | null;
  try { query = parseAssetLibraryQuery(text); } catch { query = null; }
  const { state, retry } = useHostRouteRead(
    ports.dns, (port, request) => port.loadDnsHealth({ ...request, query: query ?? "" }), readGeneration, onStale,
    (windows) => projectDnsHealthViewModel(windows, page.size),
    { windowSize: page.size, startIndex: page.startIndex, rowLimit: page.size, restartKey: query ?? "" },
  );
  const outcome = state.kind === "ready" ? { kind: "ready" as const, totalItems: state.value.page?.totalItems ?? 0 } : state;
  const recovered = recoverHostPage(page, outcome);
  useEffect(() => {
    if (recovered !== null) setPage(recovered);
  }, [recovered?.startIndex, recovered?.size]);
  // A search or another page keeps the page, and so the focused search box, mounted on the last
  // result, marked busy, until the Host answers.
  const shown = state.kind === "ready" ? state.value : state.previous;
  if (shown !== undefined) {
    const view = query === null ? { ...shown, rows: [], page: { startIndex: 0, size: page.size, totalItems: 0 } } : shown;
    return withReadFailure(state, copy, retry, (
      <div className="dns-route">
        <DnsVerification
          locale={locale}
          view={view}
          busy={state.kind === "loading"}
          query={text}
          {...(query === null ? { queryError: copy.invalidQueryHint } : {})}
          onQueryChange={(next) => { setText(next); setPage({ startIndex: 0, size: page.size }); }}
          onPageChange={(startIndex, size) => changeHostPage(state, page, { startIndex, size }, setPage, retry)}
          bindingId={bindingId}
          onOpenAsset={onOpenAsset}
          {...(onOpenPlatforms === undefined ? {} : { onOpenPlatforms })}
          {...(bindZone === undefined ? {} : { onBindZone: bindZone })}
          {...(writable ? { onSwitchDns: (row) => setSwitchDnsDomain(row.domainAssetId as CanonicalDomainName) } : {})}
        />
        {switchDnsDomain !== null && writable ? (
          <SwitchDnsModal
            locale={locale}
            domain={switchDnsDomain}
            workflows={ports.workflows}
            onClose={() => setSwitchDnsDomain(null)}
            onApproved={(planId) => {
              setSwitchDnsDomain(null);
              setActiveWorkflowPlanId(planId);
              onStale();
            }}
          />
        ) : null}
        {activeWorkflowPlanId !== null ? (
          <WorkflowProgressDrawer
            locale={locale}
            writable={writable}
            workflows={ports.workflows}
            activePlanId={activeWorkflowPlanId}
            revision={revision}
            onChanged={onStale}
          />
        ) : null}
      </div>
    ));
  }
  return <HostRouteStatus state={state} copy={copy} onRetry={retry} />;
}
