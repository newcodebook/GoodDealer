import { launchPlatformNames, localHistoryDay, type DomainDetailViewModel, type ImplementedProviderPlatform } from "@gooddealer/client-core";
import { formatDate, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import type { ToastItem } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

import { WorkflowProgressDrawer, type ListingActionPrefill } from "../../features/operations/batch-operations";
import { DomainDetail, ListingRepriceDialog, SwitchDnsModal, type DomainDetailPresentation, type DomainDetailSections, type DomainHistoryEntry, type RepriceScope } from "../../features/portfolio";
import { createPortfolioMutationController, createPortfolioReadController, presentDomainDetailReadError } from "../portfolio-controllers";
import { readAuthoritativeWorkspacePublication, type AuthoritativeWorkspacePorts, type AuthoritativeWorkspacePublication } from "../workspace-publication";

export function DomainDetailRoute({ locale, ports, entityId, readGeneration, revision, writable, onStale, backLabel, onBack, onOpenConflicts, repriceMarketplace, onRepriceOpened, onJumpBatch, onPublication, onNotify, onFailure }: {
  readonly locale: Locale;
  /** A market whose price editor opens once the detail has loaded; null opens none. */
  readonly repriceMarketplace: string | null;
  readonly onRepriceOpened: () => void;
  readonly onJumpBatch?: ((target: { readonly prefill: ListingActionPrefill } | { readonly batchSeed: readonly string[]; readonly intent?: "create" | "update" }) => void) | undefined;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly entityId: string;
  readonly readGeneration: number;
  readonly revision: number;
  readonly writable: boolean;
  readonly onStale?: () => void;
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly onOpenConflicts: (() => void) | undefined;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const historyCopy = getPresentationCopy(locale, "operationHistory");
  const reader = useRef(createPortfolioReadController(ports.portfolio)).current;
  const mutations = useRef(createPortfolioMutationController(ports.business)).current;
  const onStaleRef = useRef(onStale);
  onStaleRef.current = onStale;
  const [presentation, setPresentation] = useState<DomainDetailPresentation>({ state: "loading" });
  const [sections, setSections] = useState<DomainDetailSections>({});
  const [reprice, setReprice] = useState<RepriceScope | null>(null);
  const [switchDnsOpen, setSwitchDnsOpen] = useState(false);
  const [observingDomain, setObservingDomain] = useState(false);
  const [activeWorkflowPlanId, setActiveWorkflowPlanId] = useState<string | null>(null);
  const repriceSettledRef = useRef(false);
  const openReprice = (next: RepriceScope) => {
    repriceSettledRef.current = false;
    setReprice(next);
  };
  // A settled price change rereads the detail even when the Host generation has not moved yet.
  const [reloads, setReloads] = useState(0);

  // Mounted before the read effect so a StrictMode remount never leaves the reader fenced.
  useEffect(() => {
    reader.mount();
    mutations.mount();
    return () => { reader.unmount(); mutations.unmount(); };
  }, [reader, mutations]);
  useEffect(() => {
    reader.acceptHostGeneration(readGeneration);
    void reader.loadDomainDetail(
      entityId,
      (value) => setPresentation({ state: "ready", data: value }),
      (error) => setPresentation(presentDomainDetailReadError(error)),
      () => onStaleRef.current?.(),
    );
  }, [reader, entityId, readGeneration, reloads]);

  const detail: DomainDetailViewModel | null = presentation.state === "ready" ? presentation.data : null;
  const detailAssetId = detail?.asset.id ?? null;
  const detailDomain = detail?.asset.domain ?? null;
  const detailGen = detail?.readGeneration ?? null;
  const repriceOpen = reprice !== null;
  useEffect(() => {
    if (detailAssetId === null || detailDomain === null) {
      setSections({});
      return;
    }
    if (repriceOpen) return;
    let cancelled = false;
    const day = localHistoryDay(new Date());
    const loadDns = typeof ports.dns?.loadDnsHealth === "function"
      ? ports.dns.loadDnsHealth({ startIndex: 0, size: 10, query: detailDomain })
      : Promise.reject(new Error("unavailable"));
    const loadHist = typeof ports.history?.loadHistory === "function"
      ? ports.history.loadHistory({ startIndex: 0, size: 50, ...day })
      : Promise.reject(new Error("unavailable"));

    void Promise.allSettled([loadDns, loadHist]).then(([dnsResult, historyResult]) => {
      if (cancelled) return;
      let nextDns: DomainDetailSections["dns"];
      let nextHistory: readonly DomainHistoryEntry[] | undefined;
      if (dnsResult.status === "fulfilled" && dnsResult.value?.window?.rows !== undefined) {
        const dnsRow = dnsResult.value.window.rows.find((row) => row.entityId === detailAssetId);
        if (dnsRow !== undefined) {
          const nameservers = dnsRow.delegation !== null && dnsRow.delegation.nameservers.length > 0
            ? dnsRow.delegation.nameservers
            : dnsRow.observation?.authoritativeNameservers ?? [];
          const provider = dnsRow.zoneBinding !== null
            ? dnsRow.zoneBinding.connectionLabel
            : dnsRow.observation !== null
              ? launchPlatformNames[dnsRow.observation.providerKind]
              : "";
          if (provider !== "" || nameservers.length > 0) {
            nextDns = { provider: provider || "—", nameservers, records: [] };
          }
        }
      }
      if (historyResult.status === "fulfilled" && historyResult.value?.window?.rows !== undefined) {
        const fieldLabel: Record<"note" | "portfolioId" | "tags" | "targetPrice", string> = {
          note: historyCopy.fieldNote,
          portfolioId: historyCopy.fieldPortfolio,
          tags: historyCopy.fieldTags,
          targetPrice: historyCopy.fieldTargetPrice,
        };
        const entries = historyResult.value.window.rows
          .filter((row) => row.entityId === detailAssetId)
          .slice(0, 10)
          .map((row): DomainHistoryEntry => {
            const label = row.operation === "create"
              ? historyCopy.createAsset
              : row.operation === "delete"
                ? historyCopy.deleteAsset
                : historyCopy.editAsset;
            const changedFields = row.changes.map((change) => fieldLabel[change.fieldPath]).join(", ");
            const whenLabel = row.committedAt === null
              ? "—"
              : formatDate(locale, Date.parse(row.committedAt), {
                dateStyle: "short",
                timeStyle: "short",
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              });
            return {
              revision: String(row.serverRevision ?? row.localRevision),
              whenLabel,
              label,
              field: changedFields || label,
            };
          });
        if (entries.length > 0) nextHistory = entries;
      }
      setSections({
        ...(nextDns === undefined ? {} : { dns: nextDns }),
        ...(nextHistory === undefined ? {} : { history: nextHistory }),
      });
    });
    return () => { cancelled = true; };
  }, [detailAssetId, detailDomain, detailGen, reloads, repriceOpen, locale, ports.dns, ports.history, historyCopy]);
  useEffect(() => {
    if (repriceMarketplace === null || detail === null) return;
    const market = detail.marketListings.find((row) => row.marketplace === repriceMarketplace && row.actions.includes("change_price"));
    if (writable && market !== undefined) openReprice(`${market.marketplace}:${market.connectionId}`);
    onRepriceOpened();
  }, [repriceMarketplace, detail, writable, onRepriceOpened]);
  const runAssetMutation = (
    identity: string,
    expectedReadGeneration: number,
    mutate: Parameters<typeof mutations.execute>[2],
    onCommitted: () => void,
  ) => new Promise<void>((resolve, reject) => {
    let settled = false;
    void mutations.execute(
      identity,
      expectedReadGeneration,
      mutate,
      ({ receipt }) => {
        void readAuthoritativeWorkspacePublication(ports, receipt.readGeneration).then(
          (pub) => {
            settled = true;
            onPublication(pub);
            onCommitted();
            resolve();
          },
          (error: unknown) => {
            settled = true;
            onFailure();
            reject(error);
          },
        );
      },
      (error) => {
        settled = true;
        onFailure();
        reject(error);
      },
    ).finally(() => {
      if (!settled) {
        settled = true;
        onFailure();
        reject(new Error("aborted"));
      }
    });
  });

  const commitTargetPrice = writable && detail !== null
    ? (amount: string, currency?: string) => {
      const asset = detail.asset;
      const nextCurrency = currency ?? asset.targetPrice?.currency ?? "USD";
      return runAssetMutation(
        `edit:${asset.id}`,
        detail.readGeneration,
        async () => ports.business.editDomainAsset({
          mutationId: crypto.randomUUID(),
          expectedReadGeneration: detail.readGeneration,
          expectedAssetVersion: asset.assetVersion,
          asset: { entityId: asset.id, note: asset.note, portfolioId: asset.portfolioId, tags: [...asset.tags], targetPrice: { currency: nextCurrency, amount } },
        }),
        () => {
          onNotify({ tone: "success", title: shellCopy.toastBinUpdated.replace("{domain}", asset.domain) });
        },
      );
    }
    : undefined;
  const commitDetails = writable && detail !== null
    ? ({ note, tags }: { readonly note: string | null; readonly tags: readonly string[] }) => {
      const asset = detail.asset;
      return runAssetMutation(
        `edit:${asset.id}`,
        detail.readGeneration,
        async () => ports.business.editDomainAsset({
          mutationId: crypto.randomUUID(),
          expectedReadGeneration: detail.readGeneration,
          expectedAssetVersion: asset.assetVersion,
          asset: {
            entityId: asset.id,
            note,
            portfolioId: asset.portfolioId,
            tags: [...tags],
            targetPrice: asset.targetPrice === null ? null : { ...asset.targetPrice },
          },
        }),
        () => {
          onNotify({ tone: "success", title: shellCopy.toastDomainDetailsSaved.replace("{domain}", asset.domain) });
        },
      );
    }
    : undefined;
  const deleteAsset = writable && detail !== null
    ? () => {
      const asset = detail.asset;
      return runAssetMutation(
        `delete:${asset.id}`,
        detail.readGeneration,
        async () => ports.business.deleteDomainAsset({
          mutationId: crypto.randomUUID(),
          expectedReadGeneration: detail.readGeneration,
          expectedAssetVersion: asset.assetVersion,
          entityId: asset.id,
        }),
        () => {
          onNotify({ tone: "success", title: shellCopy.toastDomainDeleted.replace("{domain}", asset.domain) });
          onBack();
        },
      );
    }
    : undefined;

  const observeDomain = writable && detail !== null
    ? async () => {
      if (observingDomain) return;
      setObservingDomain(true);
      try {
        await ports.providerConnections.observeDomain({ entityId: detail.asset.id });
        if (onStaleRef.current !== undefined) onStaleRef.current();
        setReloads((value) => value + 1);
      } catch {
        onFailure();
      } finally {
        setObservingDomain(false);
      }
    }
    : undefined;

  const delistMarket = detail?.marketListings.find((row) => row.actions.includes("delist_listing"));
  const delistPrefill: ListingActionPrefill | null = delistMarket === undefined || detail === null
    ? null
    : {
      intentKind: "delist_listings",
      domainsText: detail.asset.domain,
      platform: delistMarket.marketplace as ImplementedProviderPlatform,
      seq: 0,
    };

  return (
    <>
    {reprice !== null && detail !== null && writable ? (
      <ListingRepriceDialog
        locale={locale}
        domain={detail.asset.domain}
        markets={detail.marketListings}
        scope={reprice}
        ports={{
          workflows: ports.workflows,
          ...(ports.business.onWorkspaceUpdated === undefined ? {} : { onWorkspaceUpdated: ports.business.onWorkspaceUpdated }),
        }}
        onClose={() => {
          setReprice(null);
          if (!repriceSettledRef.current) {
            if (onStaleRef.current !== undefined) onStaleRef.current();
            else setReloads((value) => value + 1);
          }
        }}
        onSettled={(settledPlans) => {
          repriceSettledRef.current = true;
          if (settledPlans.some((plan) => plan.state === "changed")) {
            onNotify({ tone: "success", title: shellCopy.toastListingPriceUpdated.replace("{domain}", detail.asset.domain) });
          }
          if (onStaleRef.current !== undefined) onStaleRef.current();
          else setReloads((value) => value + 1);
        }}
      />
    ) : null}
    {switchDnsOpen && detail !== null && writable ? (
      <SwitchDnsModal
        locale={locale}
        domain={detail.asset.domain}
        workflows={ports.workflows}
        onClose={() => setSwitchDnsOpen(false)}
        onApproved={(planId) => {
          setSwitchDnsOpen(false);
          setActiveWorkflowPlanId(planId);
          if (onStaleRef.current !== undefined) onStaleRef.current();
          else setReloads((value) => value + 1);
        }}
      />
    ) : null}
    <DomainDetail
      locale={locale}
      presentation={presentation}
      sections={sections}
      backLabel={backLabel}
      onBack={onBack}
      {...(commitTargetPrice === undefined ? {} : { onTargetPriceCommit: commitTargetPrice })}
      {...(commitDetails === undefined ? {} : { onDetailsCommit: commitDetails })}
      {...(deleteAsset === undefined ? {} : { onDeleteAsset: deleteAsset })}
      {...(onOpenConflicts === undefined ? {} : { onOpenConflicts })}
      {...(observeDomain === undefined ? {} : { onObserveDomain: observeDomain, observingDomain })}
      {...(writable && detail !== null ? { onSwitchDns: () => setSwitchDnsOpen(true) } : {})}
      {...(writable ? { onRepriceListing: openReprice } : {})}
      {...(writable && onJumpBatch !== undefined && detail !== null ? {
        onList: () => onJumpBatch({ batchSeed: [detail.asset.domain], intent: "create" }),
        ...(delistPrefill === null ? {} : {
          onDelist: () => onJumpBatch({ prefill: delistPrefill }),
        }),
      } : {})}
    />
    {activeWorkflowPlanId !== null ? (
      <WorkflowProgressDrawer
        locale={locale}
        writable={writable}
        workflows={ports.workflows}
        activePlanId={activeWorkflowPlanId}
        revision={revision}
        onChanged={() => {
          if (onStaleRef.current !== undefined) onStaleRef.current();
          setReloads((value) => value + 1);
        }}
      />
    ) : null}
    </>
  );
}
