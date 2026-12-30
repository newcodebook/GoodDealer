import { getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import { StatusBar, StatusDot } from "@gooddealer/ui";
import { useSyncExternalStore, type ReactNode } from "react";

import { AccountShell } from "../../src/app-shell/account-shell";
import { accountRouteIds, type AccountRouteId } from "../../src/app-shell/account-route";

const compactStatusQuery = "(max-width: 820px)";
function subscribeCompactStatus(onChange: () => void): () => void {
  const query = window.matchMedia(compactStatusQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
function useCompactStatus(): boolean {
  return useSyncExternalStore(
    subscribeCompactStatus,
    () => window.matchMedia(compactStatusQuery).matches,
    () => false,
  );
}

const routeToScreenId: Record<AccountRouteId, string> = {
  license: "license",
  devices: "devices",
  billing: "billing",
  security: "security",
  cloudData: "cloud-data",
  settings: "settings",
  download: "download",
};

export type FixtureLicenseStatus = "active" | "none" | "pending" | "read-only";

/** Frames a designed screen in the full account shell with a reactive sample StatusBar. */
export function FixtureShell({
  locale,
  routeId,
  licenseStatus = "active",
  epoch = 41,
  onNavigateScreen,
  children,
}: {
  readonly locale: Locale;
  readonly routeId: AccountRouteId;
  readonly licenseStatus?: FixtureLicenseStatus;
  readonly epoch?: number;
  readonly onNavigateScreen?: (screenId: string) => void;
  readonly children: ReactNode;
}) {
  const copy = getAccountCopy(locale, "accountShell");
  const compactStatus = useCompactStatus();
  const statusMeta = licenseStatus === "none"
    ? { dot: "standby" as const, text: copy.statusLicenseNone }
    : licenseStatus === "pending"
      ? { dot: "sync" as const, text: copy.statusLicensePending }
      : licenseStatus === "read-only"
        ? { dot: "warning" as const, text: copy.statusLicenseReadOnly }
        : { dot: "active" as const, text: copy.statusLicenseActive };
  return (
    <AccountShell
      locale={locale}
      title={copy[routeId]}
      availableRouteIds={accountRouteIds}
      activeRouteId={routeId}
      onNavigate={(next) => onNavigateScreen?.(routeToScreenId[next])}
      onSignOut={() => undefined}
      onRefresh={() => undefined}
      status={(
        <StatusBar
          left={compactStatus
            ? [<><StatusDot kind={statusMeta.dot} size={6} />{statusMeta.text}</>]
            : [
                <><StatusDot kind={statusMeta.dot} size={6} />{statusMeta.text}</>,
                copy.statusCloudReadOnly,
                "rev 8,241",
              ]}
          right={compactStatus
            ? [`Epoch ${epoch}`, "MOCK"]
            : [
                `Studio Workstation · Epoch ${epoch}`,
                "MOCK FIXTURE",
              ]}
        />
      )}
    >
      {children}
    </AccountShell>
  );
}
