import type { SettingsStorageIntegrity, StorageRepairKind } from "@gooddealer/client-core";
import { getCapabilityCopy, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { AlertTriangleIcon, Button, EmptyState, Panel, Skeleton } from "@gooddealer/ui";
import { useEffect, useState } from "react";

import { DeviceDirectoryPanel, SettingsPanel } from "../../features/settings";
import type { AuthoritativeWorkspacePorts } from "../workspace-publication";

type SettingsState =
  | { readonly kind: "loading" }
  | {
    readonly kind: "ready";
    readonly storageIntegrity: SettingsStorageIntegrity;
    /** The generation the counts were read at; a repair is refused unless the Host is still there. */
    readonly readGeneration: number;
  }
  | { readonly kind: "failed" };

/**
 * Settings from the Host projection. Device metadata uses its own Cloud read. License,
 * pull cadence and build facts have no Host source yet, so the panel shows those as
 * unavailable instead of placeholder values.
 */
export function SettingsRoute({ locale, ports, revisionBase, writable, onRepaired, onLocaleChange, onOpenBackup }: {
  readonly locale: Locale;
  readonly ports: AuthoritativeWorkspacePorts;
  readonly revisionBase: number | null;
  readonly writable: boolean;
  /** A repair may advance the read generation, so the workspace publication is read again. */
  readonly onRepaired: () => void;
  readonly onLocaleChange: (locale: Locale) => void;
  readonly onOpenBackup?: () => void;
}) {
  const copy = getPresentationCopy(locale, "settings");
  const [state, setState] = useState<SettingsState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState((current) => current.kind === "ready" ? current : { kind: "loading" });
    ports.settings.loadSettings()
      .then((read) => {
        if (!cancelled) setState({ kind: "ready", storageIntegrity: read.storageIntegrity, readGeneration: read.readGeneration });
      })
      .catch(() => { if (!cancelled) setState({ kind: "failed" }); });
    return () => { cancelled = true; };
  }, [ports, attempt]);

  if (state.kind === "loading") {
    return (
      <div className="settings-loading" role="status" aria-busy="true" aria-label={copy.loading}>
        <Panel title={copy.generalPreferencesTitle}><Skeleton lines={2} /></Panel>
        <Panel title={copy.loading}><Skeleton lines={4} /></Panel>
      </div>
    );
  }
  const repairStoredRows = ports.settings.repairStoredRows;
  if (state.kind === "failed") {
    return (
      <EmptyState
        role="alert"
        tone="danger"
        icon={<AlertTriangleIcon size={18} />}
        title={copy.loadFailed}
        actions={<Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{copy.retryRead}</Button>}
      />
    );
  }
  return (
    <SettingsPanel
      locale={locale}
      initialSection="general"
      {...(onOpenBackup === undefined ? {} : {
        dataBackup: (
          <Panel title={copy.localBackupTitle}>
            <p className="gd-t-meta">{copy.localBackupHelp}</p>
            <div className="settings-row">
              <Button variant="secondary" onClick={onOpenBackup}>{getCapabilityCopy(locale, "recovery").portableTitle}</Button>
            </div>
          </Panel>
        ),
      })}
      devices={null}
      {...(ports.devices === undefined ? {} : { deviceManagement: <DeviceDirectoryPanel locale={locale} port={ports.devices} readOnly={!writable} {...(ports.deviceSwitch === undefined ? {} : { switchPort: ports.deviceSwitch })} {...(ports.targetBootstrap === undefined ? {} : { bootstrapPort: ports.targetBootstrap })} {...(ports.targetInstallation === undefined ? {} : { installationPort: ports.targetInstallation })} {...(ports.forcedTakeover === undefined ? {} : { forcedTakeoverPort: ports.forcedTakeover })} /> })}
      license="unavailable"
      sync={null}
      about={{ version: null, dataDirectory: null, revisionBase, storageIntegrity: state.storageIntegrity }}
      onLocaleChange={onLocaleChange}
      {...(writable && repairStoredRows !== undefined ? {
        // Either way the counts and the workspace are read again: a failed call may still have
        // committed and advanced the read generation.
        onRepairStoredRows: (repairKind: StorageRepairKind) => repairStoredRows.call(ports.settings, { schemaVersion: 1, expectedReadGeneration: state.readGeneration, repairKind })
          .then(() => { setAttempt((current) => current + 1); onRepaired(); }, (error: unknown) => { setAttempt((current) => current + 1); onRepaired(); throw error; }),
      } : {})}
    />
  );
}
