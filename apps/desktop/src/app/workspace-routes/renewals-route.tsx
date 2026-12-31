import { projectRenewalDeskViewModel, type RenewalsRead } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { useEffect, useState } from "react";

import { RenewalDesk, type RenewalListView } from "../../features/registration";
import { changeHostPage, recoverHostPage, useHostRouteRead } from "../host-route-read";
import { HostRouteStatus, withReadFailure } from "../host-route-status";
import type { AuthoritativeWorkspacePorts } from "../workspace-publication";

function projectRenewalList(windows: readonly RenewalsRead[], pageSize: number): RenewalListView {
  const view = projectRenewalDeskViewModel(windows, pageSize);
  if (view.state !== "list") throw new TypeError("renewals project to the list state");
  return view;
}

/** Rows per renewal page until the person picks another size; within the Host's 200-row window. */
const renewalPageSize = 50;

/**
 * Reads one renewal page for one Host generation; the Host reports whole-desk counts with it, so
 * the desk never reads every window. The desk gets no selection, term, auto-renew or plan
 * callbacks: renewal quotes and registrar writes need capabilities that are not qualified yet, so
 * the plan is reported unavailable.
 */
export function RenewalsRoute({ locale, ports, readGeneration, onStale, onBack, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly onStale: () => void;
  readonly onBack: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const copy = getPresentationCopy(locale, "renewalDesk");
  const [page, setPage] = useState({ startIndex: 0, size: renewalPageSize });
  const { state, retry } = useHostRouteRead(
    ports.renewals, (port, request) => port.loadRenewals(request), readGeneration, onStale,
    (windows) => projectRenewalList(windows, page.size), { windowSize: page.size, startIndex: page.startIndex, rowLimit: page.size },
  );
  const outcome = state.kind === "ready" ? { kind: "ready" as const, totalItems: state.value.page?.totalItems ?? 0 } : state;
  const recovered = recoverHostPage(page, outcome);
  useEffect(() => {
    if (recovered !== null) setPage(recovered);
  }, [recovered?.startIndex, recovered?.size]);
  // Another page keeps the desk mounted on the last page, marked busy, until it arrives.
  const shown = state.kind === "ready" ? state.value : state.previous;
  if (shown !== undefined) {
    return withReadFailure(state, copy, retry, <RenewalDesk locale={locale} view={shown} busy={state.kind === "loading"} onBack={onBack} onOpenAsset={onOpenAsset} onPageChange={(startIndex, size) => changeHostPage(state, page, { startIndex, size }, setPage, retry)} />);
  }
  return <HostRouteStatus state={state} copy={copy} onRetry={retry} />;
}
