import { getAdminBoundaryCopy, supportedLocales, type Locale } from "@gooddealer/i18n/admin";
import {
  ActivityIcon,
  AppShell,
  BellIcon,
  CommandMenu,
  CpuIcon,
  Dialog,
  DollarSignIcon,
  IconButton,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LifeBuoyIcon,
  LogOutIcon,
  MegaphoneIcon,
  MenuIcon,
  NavigationRail,
  RefreshCwIcon,
  ScrollTextIcon,
  SearchIcon,
  SegmentedControl,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  type CommandMenuItem,
  type NavigationRailSection,
} from "@gooddealer/ui";
import markUrl from "@gooddealer/ui/assets/logo/mark-flat.svg";
import mark16Url from "@gooddealer/ui/assets/logo/mark-16.svg";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import type { AdminRouteId } from "./admin-route";
import "./admin-shell.css";

export interface AdminCommandItem extends CommandMenuItem {
  readonly onSelect: () => void;
}

export interface AdminShellProps {
  readonly locale: Locale;
  readonly onLocaleChange?: (locale: Locale) => void;
  readonly title: string;
  readonly crumb?: string;
  readonly environmentLabel: string;
  readonly environmentTone: "success" | "warning" | "neutral";
  readonly availableRouteIds: readonly AdminRouteId[];
  readonly activeRouteId: AdminRouteId;
  readonly onNavigate: (routeId: AdminRouteId) => void;
  readonly onRefresh?: () => void;
  readonly refreshing?: boolean;
  readonly onSignOut?: () => void;
  readonly operatorLabel?: string;
  readonly operatorInitial?: string;
  readonly ticketBadgeCount?: number;
  readonly hasAlerts?: boolean;
  readonly onOpenAlerts?: () => void;
  readonly commandItems?: readonly AdminCommandItem[];
  readonly commandMenuOpen?: boolean;
  readonly onCommandMenuOpenChange?: (open: boolean) => void;
  readonly banner?: ReactNode;
  readonly status?: ReactNode;
  readonly children: ReactNode;
}

const sectionRoutes = {
  boundary: ["boundary"],
  ops: ["dashboard", "customers", "licenses", "revenue"],
  system: ["fleet", "infra", "audit"],
  support: ["support", "announcements"],
  footer: ["config"],
} as const satisfies Record<string, readonly AdminRouteId[]>;

const compactQuery = "(max-width: 1080px) and (min-width: 641px)";
const phoneQuery = "(max-width: 640px)";

const canMatchMedia = () => typeof window !== "undefined" && typeof window.matchMedia === "function";

function subscribeMedia(queryString: string) {
  return (onChange: () => void): (() => void) => {
    if (!canMatchMedia()) return () => undefined;
    const query = window.matchMedia(queryString);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  };
}

const subscribeCompact = subscribeMedia(compactQuery);
const subscribePhone = subscribeMedia(phoneQuery);

function useCompactRail(): boolean {
  return useSyncExternalStore(
    subscribeCompact,
    () => (canMatchMedia() ? window.matchMedia(compactQuery).matches : false),
    () => false,
  );
}

function usePhoneDrawer(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => (canMatchMedia() ? window.matchMedia(phoneQuery).matches : false),
    () => false,
  );
}

/**
 * Operator console shell: grouped navigation rail, 52px pixel-aligned topbar with environment pill,
 * optional live Cmd+K palette, persistent alert banner slot, and full-width system StatusBar.
 */
export function AdminShell(props: AdminShellProps) {
  const {
    locale,
    onLocaleChange,
    title,
    crumb,
    environmentLabel,
    environmentTone,
    availableRouteIds,
    activeRouteId,
    onNavigate,
    onRefresh,
    refreshing,
    onSignOut,
    operatorLabel,
    operatorInitial,
    ticketBadgeCount,
    hasAlerts,
    onOpenAlerts,
    commandItems,
    commandMenuOpen,
    onCommandMenuOpenChange,
    banner,
    status,
    children,
  } = props;
  const copy = getAdminBoundaryCopy(locale, "adminShell");
  const compact = useCompactRail();
  const phone = usePhoneDrawer();
  const shortcutLabel = typeof navigator !== "undefined" && /Mac|iPhone|iPad/iu.test(navigator.platform || navigator.userAgent)
    ? "⌘K"
    : "Ctrl K";
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [internalCommandOpen, setInternalCommandOpen] = useState(false);

  useEffect(() => {
    if (!phone && drawerOpen) setDrawerOpen(false);
  }, [phone, drawerOpen]);

  const isCommandOpen = commandMenuOpen ?? internalCommandOpen;
  const setCommandOpen = (next: boolean) => {
    if (onCommandMenuOpenChange !== undefined) onCommandMenuOpenChange(next);
    else setInternalCommandOpen(next);
  };

  useEffect(() => {
    if (commandItems === undefined || commandItems.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        // Yield to any other open modal dialog so Cmd/Ctrl+K never stacks overlays.
        if (!isCommandOpen && document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]') !== null) return;
        event.preventDefault();
        if (onCommandMenuOpenChange !== undefined) onCommandMenuOpenChange(!isCommandOpen);
        else setInternalCommandOpen(!isCommandOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandItems, isCommandOpen, onCommandMenuOpenChange]);

  const icons: Record<AdminRouteId, ReactNode> = {
    boundary: <ShieldCheckIcon size={16} />,
    dashboard: <LayoutDashboardIcon size={16} />,
    customers: <UsersIcon size={16} />,
    licenses: <KeyRoundIcon size={16} />,
    revenue: <DollarSignIcon size={16} />,
    fleet: <CpuIcon size={16} />,
    infra: <ActivityIcon size={16} />,
    audit: <ScrollTextIcon size={16} />,
    support: <LifeBuoyIcon size={16} />,
    announcements: <MegaphoneIcon size={16} />,
    config: <SlidersHorizontalIcon size={16} />,
  };

  const makeItems = (ids: readonly AdminRouteId[]) => ids
    .filter((id) => availableRouteIds.includes(id))
    .map((id) => ({
      key: id,
      label: copy[id],
      textLabel: copy[id],
      icon: icons[id],
      ...(id === "support" && ticketBadgeCount !== undefined && ticketBadgeCount > 0
        ? { count: ticketBadgeCount, tone: "warning" as const }
        : {}),
    }));

  const sections: NavigationRailSection[] = [
    { key: "boundary", label: copy.boundarySection, items: makeItems(sectionRoutes.boundary) },
    { key: "ops", label: copy.opsSection, items: makeItems(sectionRoutes.ops) },
    { key: "system", label: copy.systemSection, items: makeItems(sectionRoutes.system) },
    { key: "support", label: copy.supportSection, items: makeItems(sectionRoutes.support) },
    { key: "footer", items: makeItems(sectionRoutes.footer), placement: "end" as const },
  ].filter((section) => section.items.length > 0);

  const selectRoute = (key: string) => {
    const target = availableRouteIds.find((id) => id === key);
    if (target !== undefined) {
      onNavigate(target);
      setDrawerOpen(false);
    }
  };

  const railContent = (collapsed: boolean) => (
    <NavigationRail
      label={copy.navigationLabel}
      sections={sections}
      activeKey={activeRouteId}
      collapsed={collapsed}
      onSelect={selectRoute}
      footer={operatorLabel === undefined && onSignOut === undefined ? undefined : (
        <div className={`admin-operator${collapsed ? " admin-operator--compact" : ""}`}>
          {collapsed ? null : (
            <div className="admin-operator-id">
              <span className="admin-operator-avatar">{operatorInitial ?? "A"}</span>
              <div className="admin-operator-meta">
                <span className="admin-operator-name">
                  <span>{operatorLabel ?? copy.operatorRole}</span>
                  <span className="admin-operator-badge">{copy.operatorBadge}</span>
                </span>
                <span className="admin-operator-role">{copy.operatorRole}</span>
              </div>
            </div>
          )}
          {onSignOut === undefined ? null : (
            <IconButton size="sm" label={copy.signOut} onClick={onSignOut}>
              <LogOutIcon size={14} />
            </IconButton>
          )}
        </div>
      )}
    />
  );

  return (
    <div className="admin-shell">
      <a className="admin-skip" href="#admin-main">{copy.skipToContent}</a>
      <AppShell
        navigation={phone ? null : (
          <aside className={`admin-sidebar${compact ? " admin-sidebar--compact" : ""}`}>
            <div className="admin-brand">
              <img src={markUrl} width="22" height="22" alt="" />
              <div className="admin-brand-text">
                <span className="admin-brand-name">{copy.productName}</span>
                <span className="admin-brand-sub">{copy.brandSubtitle}</span>
              </div>
            </div>
            {railContent(compact)}
          </aside>
        )}
        toolbar={(
          <header className="admin-topbar">
            {phone ? (
              <IconButton
                size="sm"
                variant="outline"
                label={copy.openMenu}
                aria-expanded={phone && drawerOpen}
                aria-haspopup="dialog"
                onClick={() => setDrawerOpen(true)}
              >
                <MenuIcon size={15} />
              </IconButton>
            ) : null}
            <h1 className="admin-title">{title}</h1>
            {crumb === undefined ? null : <span className="admin-crumb">{crumb}</span>}
            <div className="admin-topbar-actions">
              <span className={`admin-env admin-env--${environmentTone}`}>
                <span className="admin-env-dot" aria-hidden="true" />
                <span className="admin-env-label">{environmentLabel}</span>
              </span>
              {commandItems !== undefined && commandItems.length > 0 ? (
                <button
                  type="button"
                  className="admin-cmd-trigger"
                  onClick={() => setCommandOpen(true)}
                  aria-label={copy.searchPlaceholder}
                >
                  <SearchIcon size={13} />
                  <span className="admin-cmd-label">{copy.searchPlaceholder}</span>
                  <kbd className="admin-cmd-kbd">{shortcutLabel}</kbd>
                </button>
              ) : null}
              {onLocaleChange === undefined ? null : (
                <SegmentedControl
                  label={copy.languageLabel}
                  value={locale}
                  onChange={onLocaleChange}
                  items={supportedLocales.map((value) => ({ value, label: value === "zh-CN" ? copy.chineseLanguageLabel : copy.englishLanguageLabel }))}
                />
              )}
              {onOpenAlerts === undefined ? null : (
                <IconButton size="sm" label={copy.alerts} onClick={onOpenAlerts}>
                  <span className="admin-bell-wrap">
                    <BellIcon size={15} />
                    {hasAlerts ? <span className="admin-bell-dot" aria-hidden="true" /> : null}
                  </span>
                </IconButton>
              )}
              {onRefresh === undefined ? null : (
                <IconButton size="sm" label={copy.refresh} disabled={refreshing === true} onClick={onRefresh}>
                  <RefreshCwIcon size={14} className={refreshing === true ? "gd-spin-icon" : undefined} />
                </IconButton>
              )}
            </div>
          </header>
        )}
        {...(commandItems !== undefined && commandItems.length > 0 ? {
          commandMenu: (
            <CommandMenu
              open={isCommandOpen}
              label={copy.searchPlaceholder}
              escapeLabel={copy.commandCloseHint}
              items={commandItems}
              placeholder={copy.commandPlaceholder}
              emptyText={copy.searchEmpty}
              onClose={() => setCommandOpen(false)}
              onSelect={(item) => {
                commandItems.find((entry) => entry.key === item.key)?.onSelect();
                setCommandOpen(false);
              }}
            />
          ),
        } : {})}
        {...(banner === undefined ? {} : { banner })}
        {...(status === undefined ? {} : { status })}
      >
        <div id="admin-main" className="admin-main-anchor" tabIndex={-1}>
          {children}
        </div>
      </AppShell>
      <Dialog
        open={phone && drawerOpen}
        placement="right"
        width={280}
        onClose={() => setDrawerOpen(false)}
        closeLabel={copy.close}
        title={(
          <span className="admin-drawer-title">
            <img src={mark16Url} width="20" height="20" alt="" />
            <span>{copy.productName}</span>
          </span>
        )}
      >
        <div className="admin-drawer-rail">
          {railContent(false)}
        </div>
      </Dialog>
    </div>
  );
}
