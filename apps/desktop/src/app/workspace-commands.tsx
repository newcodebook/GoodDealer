import { parseAssetLibraryQuery, type AssetLibraryRow } from "@gooddealer/client-core";
import { defaultLocale, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { AlertTriangleIcon, GlobeIcon, ReceiptIcon, RefreshCwIcon, SettingsIcon } from "@gooddealer/ui";
import { useEffect, useState } from "react";

import type { ShellNavigationSection } from "../app-shell";
import type { AppRouteId } from "./app-route";
import { getAppRouteLabel } from "./route-registry";
import type { AuthoritativeWorkspacePorts } from "./workspace-publication";

/** Domains matching what is typed in the command menu, read from the Host once typing pauses. */
export function useDomainSearch(portfolio: AuthoritativeWorkspacePorts["portfolio"], query: string): readonly AssetLibraryRow[] {
  const [searchedDomains, setSearchedDomains] = useState<readonly AssetLibraryRow[]>([]);
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "") {
      setSearchedDomains([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      let normalized: string;
      try {
        normalized = parseAssetLibraryQuery(trimmed);
      } catch {
        setSearchedDomains([]);
        return;
      }
      void portfolio.loadAssetLibrary({ startIndex: 0, size: 8, query: normalized }).then(
        (view) => { if (!cancelled) setSearchedDomains(view.window.rows); },
        () => { if (!cancelled) setSearchedDomains([]); },
      );
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, portfolio]);
  return searchedDomains;
}

/** The command menu: domains, then actions, then every page on the rail. */
export function workspaceCommands({ locale, nextLocale, navigation, pendingConflicts, searchedDomains, query, availableRouteIds, firstDomains, canOpenBackup }: {
  readonly locale: Locale;
  readonly nextLocale: Locale;
  readonly navigation: readonly ShellNavigationSection[];
  readonly pendingConflicts: number;
  readonly searchedDomains: readonly AssetLibraryRow[];
  readonly query: string;
  readonly availableRouteIds: readonly AppRouteId[];
  /** Shown before anything is typed, and while a search has found nothing. */
  readonly firstDomains: readonly AssetLibraryRow[];
  readonly canOpenBackup: boolean;
}) {
  const shellCopy = getPresentationCopy(locale, "shell");
  const settingsCopy = getPresentationCopy(locale, "settings");
  const domainCandidates = query.trim() === ""
    ? firstDomains.slice(0, 6)
    : (searchedDomains.length > 0 ? searchedDomains : firstDomains).slice(0, 8);
  const domainCommands = domainCandidates.map((row) => ({
    id: `domain:${row.id}`,
    label: row.domain,
    textValue: `${row.domain} ${row.registrar ?? ""} ${row.tags.join(" ")}`,
    icon: <GlobeIcon />,
    group: shellCopy.commandGroupDomains,
    ...(row.registrar === null ? {} : { meta: row.registrar }),
  }));
  const quickActions = [
    { id: "action:refresh", label: shellCopy.commandRefreshData, icon: <RefreshCwIcon />, group: shellCopy.commandGroupActions },
    { id: "action:locale", label: shellCopy.commandSwitchLocale, icon: <SettingsIcon />, group: shellCopy.commandGroupActions, meta: nextLocale === defaultLocale ? settingsCopy.simplifiedChinese : settingsCopy.englishLanguage },
    ...(pendingConflicts > 0 && availableRouteIds.includes("sync.conflicts")
      ? [{ id: "action:conflicts", label: shellCopy.commandOpenConflicts, icon: <AlertTriangleIcon />, group: shellCopy.commandGroupActions }]
      : []),
    ...(availableRouteIds.includes("renewals.desk")
      ? [{ id: "action:renewals", label: shellCopy.commandOpenRenewals, icon: <ReceiptIcon />, group: shellCopy.commandGroupActions }]
      : []),
    ...(!canOpenBackup
      ? []
      : [{ id: "action:backup", label: shellCopy.openBackup, icon: <SettingsIcon />, group: shellCopy.commandGroupActions }]),
  ];
  const navCommands = navigation.flatMap((section) =>
    section.items.flatMap((item) => {
      return [
        {
          id: item.id,
          label: item.label,
          icon: item.icon,
          group: section.label ?? shellCopy.commandGroupNavigation,
          ...(item.shortcut === undefined ? {} : { shortcut: item.shortcut }),
        },
        ...(item.id === "portfolio.list" && availableRouteIds.includes("renewals.desk")
          ? [{ id: "renewals.desk", label: getAppRouteLabel(locale, "renewals.desk"), icon: <ReceiptIcon />, group: section.label ?? shellCopy.commandGroupNavigation }]
          : []),
      ];
    }),
  );
  return [...domainCommands, ...quickActions, ...navCommands];
}
