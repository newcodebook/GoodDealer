import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  AlertTriangleIcon,
  CoinsIcon,
  GlobeIcon,
  HistoryIcon,
  InboxIcon,
  KeyRoundIcon,
  ListChecksIcon,
  ReceiptIcon,
  RefreshCwIcon,
  SettingsIcon,
  ShieldIcon,
  type ToastItem,
} from "@gooddealer/ui";
import { useMemo, useState, type ReactNode } from "react";

import { DesktopShell, type DesktopShellStatus, type ShellNavigationSection } from "../../src/app-shell";
import { assetLibraryShortcuts } from "../../src/features/portfolio";
import type { DesignWindowPlatform } from "../screen-registry";
import { initialMockAssets, mockSyncSnapshot } from "./workspace-fixtures";

/** Kit navigation ids → design host screen ids, so the mock rail navigates between designed screens. */
export const navigationScreenIds: Readonly<Record<string, string>> = {
  assets: "asset-library",
  renewals: "renew-desk",
  sales: "sales-desk",
  dns: "dns-verify",
  platforms: "platforms",
  batch: "batch-preview",
  conflicts: "conflict-center",
  inbox: "task-inbox",
  history: "history-log",
  settings: "settings",
};

const mockRouteKeys: Readonly<Record<string, string>> = {
  assets: "D",
  sales: "S",
  platforms: "P",
  dns: "N",
  batch: "B",
  conflicts: "C",
  inbox: "M",
  history: "H",
};

function mockNavigation(locale: Locale): readonly ShellNavigationSection[] {
  const copy = getPresentationCopy(locale, "shell");
  const sections: readonly ShellNavigationSection[] = [
    {
      id: "assets",
      label: copy.assets,
      items: [
        { id: "assets", label: copy.assetLibrary, icon: <GlobeIcon /> },
        { id: "sales", label: copy.sales, icon: <CoinsIcon /> },
        { id: "platforms", label: copy.platforms, icon: <KeyRoundIcon /> },
      ],
    },
    {
      id: "execution",
      label: copy.execution,
      items: [
        { id: "dns", label: copy.dns, icon: <ShieldIcon /> },
        { id: "batch", label: copy.batches, icon: <ListChecksIcon /> },
        { id: "conflicts", label: copy.conflicts, icon: <AlertTriangleIcon />, count: 6, tone: "danger" },
        { id: "inbox", label: copy.manualTasks, icon: <InboxIcon />, count: 4, tone: "warning" },
        { id: "history", label: copy.history, icon: <HistoryIcon /> },
      ],
    },
    { id: "settings", placement: "end", items: [{ id: "settings", label: copy.settings, icon: <SettingsIcon /> }] },
  ];
  return sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      const key = mockRouteKeys[item.id];
      return key === undefined ? item : { ...item, shortcut: ["G", key] };
    }),
  }));
}

export function mockShellStatus(
  pendingMutationCount: number,
  syncing: boolean,
  standby = false,
  providerSummary = { providers: 4, accounts: 3 },
): DesktopShellStatus {
  return {
    sync: mockSyncSnapshot(pendingMutationCount, syncing),
    device: { name: "MacBook Pro", role: standby ? "standby" : "active" },
    peerDevice: { name: "Mac mini", role: standby ? "active" : "standby" },
    leaseEpoch: 41,
    license: "annual",
    providerSummary,
  };
}

export interface MockShellProps {
  readonly locale: Locale;
  readonly platform: DesignWindowPlatform;
  readonly activeNavigationId: string;
  readonly title: string;
  readonly crumb?: string;
  readonly status: DesktopShellStatus;
  readonly onNavigateScreen: (screenId: string) => void;
  readonly onRefresh?: () => void;
  readonly banner?: ReactNode;
  readonly toasts?: readonly ToastItem[];
  readonly onDismissToast?: (id: string) => void;
  readonly children?: ReactNode;
}

/** The production DesktopShell, fed mock navigation and status for design review. */
export function MockShell({ locale, platform, activeNavigationId, title, crumb, status, onNavigateScreen, onRefresh, banner, toasts, onDismissToast, children }: MockShellProps) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const [commandQuery, setCommandQuery] = useState("");
  const navigation = mockNavigation(locale);
  const domainCommands = useMemo(
    () => initialMockAssets().map(({ row }) => ({
      id: `domain:${row.domain}`,
      label: row.domain,
      textValue: `${row.domain} ${row.registrar ?? ""} ${row.tags.join(" ")}`,
      icon: <GlobeIcon />,
      group: shellCopy.commandGroupDomains,
      ...(row.registrar === null ? {} : { meta: row.registrar }),
    })),
    [shellCopy.commandGroupDomains],
  );
  const actionCommands = [
    ...(onRefresh === undefined ? [] : [{ id: "action:refresh", label: shellCopy.commandRefreshData, icon: <RefreshCwIcon />, group: shellCopy.commandGroupActions }]),
    { id: "action:renewals", label: shellCopy.commandOpenRenewals, icon: <ReceiptIcon />, group: shellCopy.commandGroupActions },
  ];
  const navCommands = navigation.flatMap((section) => section.items.flatMap((item) => {
    return [
      {
        id: item.id,
        label: item.label,
        icon: item.icon,
        group: section.label ?? shellCopy.commandGroupNavigation,
        ...(item.shortcut === undefined ? {} : { shortcut: item.shortcut }),
      },
      ...(item.id === "assets"
        ? [{ id: "renewals", label: getPresentationCopy(locale, "renewalDesk").title, icon: <ReceiptIcon />, group: section.label ?? shellCopy.commandGroupNavigation }]
        : []),
    ];
  }));
  const commands = [...domainCommands, ...actionCommands, ...navCommands];
  const shortcuts = useMemo(() => {
    const map: Record<string, () => void> = {};
    for (const [navId, key] of Object.entries(mockRouteKeys)) {
      const screenId = navigationScreenIds[navId];
      if (screenId !== undefined) map[`g+${key.toLowerCase()}`] = () => onNavigateScreen(screenId);
    }
    return map;
  }, [onNavigateScreen]);
  const go = (id: string) => {
    if (id === "action:refresh") {
      onRefresh?.();
      return;
    }
    if (id === "action:renewals") {
      onNavigateScreen("renew-desk");
      return;
    }
    if (id.startsWith("domain:")) {
      onNavigateScreen("domain-detail");
      return;
    }
    const screenId = navigationScreenIds[id];
    if (screenId !== undefined) onNavigateScreen(screenId);
  };
  return (
    <DesktopShell
      locale={locale}
      title={title}
      {...(crumb === undefined ? {} : { crumb })}
      navigation={navigation}
      activeNavigationId={activeNavigationId}
      onNavigate={go}
      status={status}
      windowFrame={{ platform, framed: true }}
      commands={commands}
      {...(activeNavigationId === "assets" && crumb === undefined ? { pageShortcuts: assetLibraryShortcuts(locale) } : {})}
      commandQuery={commandQuery}
      onCommandQueryChange={setCommandQuery}
      onCommand={go}
      shortcuts={shortcuts}
      {...(toasts === undefined ? {} : { toasts })}
      {...(onDismissToast === undefined ? {} : { onDismissToast })}
      {...(onRefresh === undefined ? {} : { onRefresh })}
      banner={banner}
    >
      {children}
    </DesktopShell>
  );
}
