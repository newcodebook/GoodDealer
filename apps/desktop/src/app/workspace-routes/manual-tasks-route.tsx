import { projectManualTaskInbox, type ManualTasksRead, type OpenManualTaskRecord } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { useEffect, useMemo, useState } from "react";

import { ManualTaskInbox } from "../../features/operations/manual-tasks";
import { manualTaskCapabilityLabel } from "../../features/operations/workflow-labels";
import { hostWindowSize, keepWindows, useHostRouteRead } from "../host-route-read";
import { HostRouteStatus } from "../host-route-status";
import type { AuthoritativeWorkspacePorts } from "../workspace-publication";

/**
 * Reads every manual task window for one Host generation and merges open V2 workflow manual tasks.
 * Live rechecks ask the Host to re-observe the external platform before completing workflow steps.
 */
export function ManualTasksRoute({ locale, ports, readGeneration, revision, writable, onStale, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly readGeneration: number;
  readonly revision: number;
  readonly writable: boolean;
  readonly onStale: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const copy = getPresentationCopy(locale, "manualTaskInbox");
  const [selected, setSelected] = useState<string | null>(null);
  const [openWorkflowTasks, setOpenWorkflowTasks] = useState<readonly OpenManualTaskRecord[]>([]);
  const { state, retry } = useHostRouteRead(
    ports.manualTasks, (port, request) => port.loadManualTasks(request), readGeneration, onStale,
    keepWindows<ManualTasksRead>, { windowSize: hostWindowSize },
  );

  useEffect(() => {
    const workflows = ports.workflows;
    if (workflows === undefined) {
      setOpenWorkflowTasks([]);
      return undefined;
    }
    let active = true;
    void workflows.readStatus({ limit: 50 }).then(
      (res) => { if (active) setOpenWorkflowTasks(res.openManualTasks); },
      () => { if (active) setOpenWorkflowTasks([]); },
    );
    return () => { active = false; };
  }, [ports.workflows, readGeneration, revision]);

  const recheckWorkflowTask = writable && ports.workflows !== undefined
    ? async (taskId: string): Promise<boolean> => {
      const resolved = await ports.workflows.recheckManualTask(taskId);
      try {
        const next = await ports.workflows.readStatus({ limit: 50 });
        setOpenWorkflowTasks(next.openManualTasks);
      } catch {
        // Next revision or sync will refresh open workflow tasks.
      }
      onStale();
      return resolved;
    }
    : undefined;

  const view = useMemo(() => {
    if (state.kind !== "ready") return null;
    try {
      return projectManualTaskInbox(state.value, {
        reason: (platform, capability) => (platform === null ? copy.manualReasonUnbound : copy.manualReason.replace("{platform}", platform)).replace("{capability}", manualTaskCapabilityLabel(locale, capability)),
        completionCondition: copy.completionByObservation,
        noPlatform: copy.noPlatform,
        noAccount: "—",
      }, selected);
    } catch {
      return null;
    }
  }, [state, copy, locale, selected]);

  if (view !== null) {
    return (
      <ManualTaskInbox
        locale={locale}
        view={view}
        openWorkflowTasks={openWorkflowTasks}
        {...(recheckWorkflowTask === undefined ? {} : { onRecheckWorkflowTask: recheckWorkflowTask })}
        onSelect={setSelected}
        onOpenAsset={onOpenAsset}
      />
    );
  }
  return <HostRouteStatus state={state.kind === "loading" ? state : { kind: "failed" }} copy={copy} onRetry={retry} />;
}
