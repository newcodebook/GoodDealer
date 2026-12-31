import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { AlertTriangleIcon, CoinsIcon, GlobeIcon, HistoryIcon, InboxIcon, KeyRoundIcon, ListChecksIcon, SettingsIcon, ShieldIcon } from "@gooddealer/ui";

import type { ShellNavigationItem, ShellNavigationSection } from "../app-shell";
import type { AppRouteId } from "./app-route";

/** Every chord starts with "G"; the map holds the second key. */
export const routeChordKey: Readonly<Partial<Record<AppRouteId, string>>> = {
  "portfolio.list": "D",
  "sales.desk": "S",
  platforms: "P",
  "dns.health": "N",
  "operations.batch": "B",
  "sync.conflicts": "C",
  "operations.manualTasks": "M",
  "operations.history": "H",
};

function routeShortcut(id: string): { readonly shortcut?: readonly string[] } {
  const key = routeChordKey[id as AppRouteId];
  return key === undefined ? {} : { shortcut: ["G", key] };
}

/** The rail: only routes this surface admits, with the conflicts still waiting for a decision counted. */
export function workspaceNavigation(
  locale: Locale,
  availableRouteIds: readonly AppRouteId[],
  pendingConflicts: number,
): readonly ShellNavigationSection[] {
  const shellCopy = getPresentationCopy(locale, "shell");
  const has = (id: AppRouteId) => availableRouteIds.includes(id);
  const assets = [
    ...(has("portfolio.list") ? [{ id: "portfolio.list", label: shellCopy.assetLibrary, icon: <GlobeIcon /> }] : []),
    ...(has("sales.desk") ? [{ id: "sales.desk", label: shellCopy.sales, icon: <CoinsIcon /> }] : []),
    ...(has("platforms") ? [{ id: "platforms", label: shellCopy.platforms, icon: <KeyRoundIcon /> }] : []),
  ];
  const execution = [
    ...(has("dns.health") ? [{ id: "dns.health", label: shellCopy.dns, icon: <ShieldIcon /> }] : []),
    ...(has("operations.batch") ? [{ id: "operations.batch", label: shellCopy.batches, icon: <ListChecksIcon /> }] : []),
    ...(has("sync.conflicts")
      ? [{ id: "sync.conflicts", label: shellCopy.conflicts, icon: <AlertTriangleIcon />, ...(pendingConflicts > 0 ? { count: pendingConflicts, tone: "danger" as const } : {}) }]
      : []),
    ...(has("operations.manualTasks") ? [{ id: "operations.manualTasks", label: shellCopy.manualTasks, icon: <InboxIcon /> }] : []),
    ...(has("operations.history") ? [{ id: "operations.history", label: shellCopy.history, icon: <HistoryIcon /> }] : []),
  ];
  const withShortcuts = (items: readonly ShellNavigationItem[]) => items.map((item) => ({ ...item, ...routeShortcut(item.id) }));
  return [
    ...(assets.length === 0 ? [] : [{ id: "assets", label: shellCopy.assets, items: withShortcuts(assets) }]),
    ...(execution.length === 0 ? [] : [{ id: "execution", label: shellCopy.execution, items: withShortcuts(execution) }]),
    ...(has("settings") ? [{ id: "preferences", placement: "end" as const, items: [{ id: "settings", label: shellCopy.settings, icon: <SettingsIcon /> }] }] : []),
  ];
}
