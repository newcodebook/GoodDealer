import { getAccountBoundaryCopy, supportedLocales, type Locale } from "@gooddealer/i18n/account";
import {
  AppShell,
  Badge,
  DatabaseIcon,
  Dialog,
  DownloadIcon,
  IconButton,
  KeyRoundIcon,
  LogOutIcon,
  MenuIcon,
  MonitorIcon,
  NavigationRail,
  ReceiptIcon,
  RefreshCwIcon,
  SegmentedControl,
  SettingsIcon,
  ShieldCheckIcon,
  type NavigationRailSection,
} from "@gooddealer/ui";
import markUrl from "@gooddealer/ui/assets/logo/mark-flat.svg";
import mark16Url from "@gooddealer/ui/assets/logo/mark-16.svg";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import type { AccountRouteId } from "./account-route";
import "./account-shell.css";

export interface AccountShellProps {
  readonly locale: Locale;
  readonly onLocaleChange?: (locale: Locale) => void;
  readonly title: string;
  readonly crumb?: string;
  /** Routes the account may open; anything else is never rendered as a link. */
  readonly availableRouteIds: readonly AccountRouteId[];
  readonly activeRouteId: AccountRouteId;
  readonly onNavigate: (routeId: AccountRouteId) => void;
  readonly onSignOut: () => void;
  readonly signingOut?: boolean;
  readonly onRefresh?: () => void;
  readonly refreshing?: boolean;
  /** Non-production deployments name themselves so test payments are never mistaken for real ones. */
  readonly environmentLabel?: string;
  readonly banner?: ReactNode;
  readonly status?: ReactNode;
  readonly children: ReactNode;
}

const sectionRoutes = {
  account: ["license", "devices", "billing"],
  securityData: ["security", "cloudData"],
  footer: ["settings", "download"],
} as const satisfies Record<string, readonly AccountRouteId[]>;

/** Matches the CSS breakpoint where the sidebar narrows to an icon rail. */
const compactQuery = "(max-width: 1024px) and (min-width: 641px)";
/** Matches the CSS breakpoint where the persistent rail collapses into a slide-over drawer. */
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

/** Server rendering has no viewport, so it renders the full rail. */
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

/** Web-native account shell: brand sidebar, top bar, content, and an optional status bar. */
export function AccountShell(props: AccountShellProps) {
  const { locale, onLocaleChange, title, crumb, availableRouteIds, activeRouteId, onNavigate, onSignOut, signingOut, onRefresh, refreshing, environmentLabel, banner, status, children } = props;
  const copy = getAccountBoundaryCopy(locale, "accountShell");
  const compact = useCompactRail();
  const phone = usePhoneDrawer();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (!phone && drawerOpen) setDrawerOpen(false);
  }, [phone, drawerOpen]);
  const icons: Record<AccountRouteId, ReactNode> = {
    license: <KeyRoundIcon size={16} />,
    devices: <MonitorIcon size={16} />,
    billing: <ReceiptIcon size={16} />,
    security: <ShieldCheckIcon size={16} />,
    cloudData: <DatabaseIcon size={16} />,
    settings: <SettingsIcon size={16} />,
    download: <DownloadIcon size={16} />,
  };
  const items = (ids: readonly AccountRouteId[]) => ids
    .filter((id) => availableRouteIds.includes(id))
    .map((id) => ({ key: id, label: copy[id], textLabel: copy[id], icon: icons[id] }));
  const sections: NavigationRailSection[] = [
    { key: "account", label: copy.accountSection, items: items(sectionRoutes.account) },
    { key: "security-data", label: copy.securityDataSection, items: items(sectionRoutes.securityData) },
    { key: "footer", items: items(sectionRoutes.footer), placement: "end" as const },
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
      footer={(
        <div className={`account-identity${collapsed ? " account-identity--compact" : ""}`}>
          {collapsed ? null : (
            <span className="account-identity-label">
              <span className="account-identity-dot" aria-hidden="true" />
              <span className="account-identity-state">{copy.signedIn}</span>
            </span>
          )}
          <IconButton size="sm" label={copy.signOut} disabled={signingOut === true} onClick={onSignOut}><LogOutIcon size={14} /></IconButton>
        </div>
      )}
    />
  );

  return (
    <div className="account-shell">
      <a className="account-skip" href="#account-main">{copy.skipToContent}</a>
      <AppShell
        navigation={phone ? undefined : (
          <aside className={`account-sidebar${compact ? " account-sidebar--compact" : ""}`}>
            <div className="account-brand">
              <img src={markUrl} width="22" height="22" alt="" />
              <div className="account-brand-text">
                <span className="account-brand-name">{copy.productName}</span>
                <span className="account-brand-sub">{copy.brandSubtitle}</span>
              </div>
            </div>
            {railContent(compact)}
          </aside>
        )}
        toolbar={(
          <header className="account-topbar">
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
            <h1 className="account-title">{title}</h1>
            {crumb === undefined ? null : <span className="account-crumb">{crumb}</span>}
            {onRefresh === undefined && environmentLabel === undefined && onLocaleChange === undefined ? null : (
              <div className="account-topbar-actions">
                {environmentLabel === undefined ? null : <Badge tone="warning" mono={false}>{environmentLabel}</Badge>}
                {onLocaleChange === undefined ? null : (
                  <SegmentedControl
                    label={copy.languageLabel}
                    value={locale}
                    onChange={onLocaleChange}
                    items={supportedLocales.map((value) => ({ value, label: value === "zh-CN" ? copy.chineseLanguageLabel : copy.englishLanguageLabel }))}
                  />
                )}
                {onRefresh === undefined ? null : (
                  <IconButton size="sm" label={copy.refresh} disabled={refreshing === true} onClick={onRefresh}>
                    <RefreshCwIcon size={14} className={refreshing === true ? "gd-spin-icon" : undefined} />
                  </IconButton>
                )}
              </div>
            )}
          </header>
        )}
        {...(banner === undefined ? {} : { banner })}
        {...(status === undefined ? {} : { status })}
      >
        <div id="account-main" className="account-main-anchor" tabIndex={-1}>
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
          <span className="account-drawer-title">
            <img src={mark16Url} width="20" height="20" alt="" />
            <span>{copy.productName}</span>
          </span>
        )}
      >
        <div className="account-drawer-rail">
          {railContent(false)}
        </div>
      </Dialog>
    </div>
  );
}
