import { parseAssetLibraryQuery, type AssetLibraryViewModel, type CanonicalDomainName } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import type { ToastItem } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

import { AssetLibrary, type AssetLibraryPresentation } from "../../features/portfolio";
import {
  addDomainAsset,
  createPortfolioMutationController,
  createPortfolioReadController,
  presentAssetLibraryRead,
  presentPortfolioReadError,
} from "../portfolio-controllers";
import { readAuthoritativeWorkspacePublication, type AuthoritativeWorkspacePorts, type AuthoritativeWorkspacePublication } from "../workspace-publication";

const windowSize = 25;

export function AssetLibraryRoute({ locale, ports, initial, readGeneration, writable, onStale, onOpenAsset, onRenew, onOpenSales, onOpenConflicts, onOpenPlatforms, onCreatePlan, onSwitchDns, onPublication, onNotify, onFailure }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly initial: AssetLibraryViewModel;
  readonly readGeneration: number;
  readonly writable: boolean;
  readonly onStale?: () => void;
  readonly onOpenAsset: (domainId: string) => void;
  readonly onRenew: (() => void) | undefined;
  readonly onOpenSales?: (() => void) | undefined;
  readonly onOpenConflicts?: (() => void) | undefined;
  readonly onOpenPlatforms?: (() => void) | undefined;
  readonly onCreatePlan?: ((ids: readonly string[]) => void) | undefined;
  readonly onSwitchDns?: ((ids: readonly string[]) => void) | undefined;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const controller = useRef(createPortfolioReadController(ports.portfolio)).current;
  const mutations = useRef(createPortfolioMutationController(ports.business)).current;
  const onStaleRef = useRef(onStale);
  onStaleRef.current = onStale;
  useEffect(() => { mutations.mount(); return () => mutations.unmount(); }, [mutations]);
  // An added domain republishes the workspace at the receipt's generation, as an edit does.
  const addDomain = async (domain: CanonicalDomainName) => {
    const result = await addDomainAsset(ports.business, mutations, domain, readGeneration);
    if (result.outcome === "added" || result.outcome === "re-adding") {
      onNotify({
        tone: result.outcome === "re-adding" ? "info" : "success",
        title: (result.outcome === "re-adding" ? shellCopy.toastDomainReAdding : shellCopy.toastDomainAdded).replace("{domain}", domain),
      });
      void readAuthoritativeWorkspacePublication(ports, result.accepted.receipt.readGeneration).then(onPublication, onFailure);
    }
    return result.outcome;
  };
  const [query, setQuery] = useState("");
  const queryRef = useRef(query);
  queryRef.current = query;
  const [presentation, setPresentation] = useState<AssetLibraryPresentation>(presentAssetLibraryRead(initial));
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const current = presentation.state === "ready" ? presentation.data : null;

  useEffect(() => { controller.mount(); return () => controller.unmount(); }, [controller]);
  // A newer Host generation replaces the first window; any in-flight read for the old one is dropped.
  useEffect(() => {
    controller.acceptHostGeneration(initial.readGeneration);
    if (queryRef.current.trim() === "") {
      setPresentation(presentAssetLibraryRead(initial));
    } else {
      load(0, windowSize, queryRef.current);
    }
  }, [controller, initial]);

  const load = (startIndex: number, size: number, nextQuery: string) => {
    let normalized: string;
    try { normalized = parseAssetLibraryQuery(nextQuery); }
    catch { setPresentation({ state: "invalid-query", data: current }); return; }
    void controller.loadAssetLibrary(
      { startIndex, size, query: normalized },
      (value) => setPresentation(presentAssetLibraryRead(value, normalized !== "")),
      (error) => setPresentation(presentPortfolioReadError(error, current)),
      () => onStaleRef.current?.(),
    );
  };

  return (
    <AssetLibrary
      locale={locale}
      presentation={presentation}
      query={query}
      onQueryChange={(next) => { setQuery(next); load(0, windowSize, next); }}
      selectedIds={selectedIds}
      onSelectionChange={setSelectedIds}
      onWindowChange={(startIndex, size) => load(startIndex, size, query)}
      onOpenAsset={onOpenAsset}
      {...(onRenew === undefined ? {} : { onRenew })}
      {...(onOpenSales === undefined ? {} : { onOpenSales })}
      {...(onOpenConflicts === undefined ? {} : { onOpenConflicts })}
      {...(onOpenPlatforms === undefined ? {} : { onOpenPlatforms })}
      {...(onCreatePlan === undefined ? {} : { onCreatePlan: (ids: readonly string[]) => { setSelectedIds([]); onCreatePlan(ids); } })}
      {...(onSwitchDns === undefined ? {} : { onSwitchDns: (ids: readonly string[]) => { setSelectedIds([]); onSwitchDns(ids); } })}
      {...(writable ? { onAddDomain: addDomain } : {})}
    />
  );
}
