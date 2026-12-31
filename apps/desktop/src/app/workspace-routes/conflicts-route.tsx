import type { ConflictResolutionChoice } from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import type { ToastItem } from "@gooddealer/ui";
import { useMemo, useState } from "react";

import { ConflictCenter, presentConflictCenter } from "../../features/sync/conflict-center";
import type { WorkspacePresentation } from "../desktop-presentation";
import { resolveConflictAndReadWorkspace, type AuthoritativeWorkspacePorts, type AuthoritativeWorkspacePublication } from "../workspace-publication";

export function ConflictsRoute({ locale, ports, publication, writable, onPublication, onRefresh, onNotify, onFailure, onOpenAsset }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly publication: WorkspacePresentation["publication"];
  readonly writable: boolean;
  readonly onPublication: (publication: AuthoritativeWorkspacePublication) => void;
  readonly onRefresh: () => void;
  readonly onNotify: (toast: Omit<ToastItem, "id">) => void;
  readonly onFailure: () => void;
  readonly onOpenAsset: (domain: string) => void;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const view = useMemo(() => presentConflictCenter(locale, publication.conflicts), [locale, publication.conflicts]);
  const resolve = (candidateId: string, choice: ConflictResolutionChoice) => {
    if (resolvingId !== null) return;
    setResolvingId(candidateId);
    void resolveConflictAndReadWorkspace(publication.conflicts, candidateId, choice, ports)
      .then((pub) => {
        onPublication(pub);
        onNotify({ tone: "success", title: shellCopy.toastConflictResolved });
      }, onFailure)
      .finally(() => setResolvingId(null));
  };
  return (
    <ConflictCenter
      locale={locale}
      view={view}
      resolvingId={resolvingId}
      onRefresh={onRefresh}
      onOpenAsset={onOpenAsset}
      {...(writable ? { onResolve: resolve } : {})}
    />
  );
}
