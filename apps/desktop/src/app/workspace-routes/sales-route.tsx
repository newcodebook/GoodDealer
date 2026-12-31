import { projectSalesDeskViewModel, type ListingRowActionView, type ListingView } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { useEffect, useState } from "react";

import { SalesDesk } from "../../features/marketplace";
import { changeHostPage, recoverHostPage, useHostRouteRead } from "../host-route-read";
import { HostRouteStatus, withReadFailure } from "../host-route-status";
import type { AuthoritativeWorkspacePorts } from "../workspace-publication";

/** Listed domains per sales page until the person picks another size; within the Host's 200-row window. */
const salesPageSize = 50;

/**
 * Reads one page of listed domains for one Host generation; the Host merges each domain's markets
 * and reports workspace-wide metrics, so the desk never reads every window. Each row carries the
 * listing writes the Host admitted (ADR-0034); choosing one opens that platform's batch panel
 * prefilled. Offer and transfer writes have no qualified capability, so the desk gets no callback.
 */
export function SalesRoute({ locale, ports, readGeneration, onStale, onOpenAsset, onOpenPlatforms, onListingAction }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly onStale: () => void;
  readonly onOpenAsset: (domain: string) => void;
  readonly onOpenPlatforms?: (() => void) | undefined;
  /** Absent while the workspace is read-only or batch operations are unavailable. */
  readonly onListingAction?: ((listing: ListingView, entry: ListingRowActionView) => void) | undefined;
}) {
  const copy = getPresentationCopy(locale, "salesDesk");
  const [page, setPage] = useState({ startIndex: 0, size: salesPageSize });
  const { state, retry } = useHostRouteRead(
    ports.sales, (port, request) => port.loadSales(request), readGeneration, onStale,
    (windows) => projectSalesDeskViewModel(windows, page.size), { windowSize: page.size, startIndex: page.startIndex, rowLimit: page.size },
  );
  const outcome = state.kind === "ready" ? { kind: "ready" as const, totalItems: state.value.page?.totalItems ?? 0 } : state;
  const recovered = recoverHostPage(page, outcome);
  useEffect(() => {
    if (recovered !== null) setPage(recovered);
  }, [recovered?.startIndex, recovered?.size]);
  // Another page keeps the desk, and its tab, mounted on the last page, marked busy, until it arrives.
  const shown = state.kind === "ready" ? state.value : state.previous;
  if (shown !== undefined) {
    return withReadFailure(state, copy, retry, <SalesDesk locale={locale} view={shown} busy={state.kind === "loading"} initialTab="listings"
      onOpenAsset={onOpenAsset}
      {...(onOpenPlatforms === undefined ? {} : { onOpenPlatforms })}
      {...(onListingAction === undefined ? {} : { onHostListingAction: onListingAction })}
      onPageChange={(startIndex, size) => changeHostPage(state, page, { startIndex, size }, setPage, retry)} />);
  }
  return <HostRouteStatus state={state} copy={copy} onRetry={retry} />;
}
