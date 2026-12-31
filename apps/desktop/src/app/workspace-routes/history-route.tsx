import { historyEntryLimit, projectOperationHistory, type HistoryRead } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { useMemo, useState } from "react";

import { OperationHistory } from "../../features/operations/operation-history";
import { hostWindowSize, keepWindows, useHostRouteRead } from "../host-route-read";
import { HostRouteStatus } from "../host-route-status";
import { useLocalHistoryDay } from "../local-history-day";
import type { AuthoritativeWorkspacePorts } from "../workspace-publication";

/**
 * Reads the newest history windows for one Host generation, up to the view's entry limit. The
 * ledger gets no reversal or export callback: rollback needs a qualified Host command and export
 * has no Host source, so every Revision is read-only.
 */
export function HistoryRoute({ locale, ports, readGeneration, onStale, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly onStale: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const copy = getPresentationCopy(locale, "operationHistory");
  const [selected, setSelected] = useState<string | null>(null);
  // Every window of one read asks for the same local day, and the read restarts with the next day
  // when this one ends, so "changes today" never mixes two days or keeps counting yesterday.
  const today = useLocalHistoryDay();
  const { state, retry } = useHostRouteRead(
    ports.history, (port, request) => port.loadHistory({ ...request, ...today }), readGeneration, onStale,
    keepWindows<HistoryRead>, { windowSize: hostWindowSize, rowLimit: historyEntryLimit, restartKey: today.todayFrom },
  );

  const view = useMemo(() => {
    if (state.kind !== "ready") return null;
    try {
      return projectOperationHistory(state.value, {
        create: copy.createAsset,
        edit: copy.editAsset,
        delete: copy.deleteAsset,
        actor: copy.localWorkspace,
        platform: copy.assetLibrary,
        empty: copy.emptyValue,
        fields: { note: copy.fieldNote, portfolioId: copy.fieldPortfolio, tags: copy.fieldTags, targetPrice: copy.fieldTargetPrice },
      }, selected);
    } catch {
      return null;
    }
  }, [state, copy, selected]);

  if (view !== null) return <OperationHistory locale={locale} view={view} onSelect={setSelected} onOpenAsset={onOpenAsset} />;
  return <HostRouteStatus state={state.kind === "loading" ? state : { kind: "failed" }} copy={copy} onRetry={retry} />;
}
