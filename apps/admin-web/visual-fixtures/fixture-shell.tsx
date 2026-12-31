import { getAdminCopy, type Locale } from "@gooddealer/i18n/admin-console";
import {
  ActivityIcon,
  Banner,
  Button,
  CpuIcon,
  DollarSignIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LifeBuoyIcon,
  MegaphoneIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  StatusBar,
  StatusDot,
  UsersIcon,
} from "@gooddealer/ui";
import { useSyncExternalStore, type ReactNode } from "react";

import { adminRouteIds, type AdminRouteId } from "../src/app-shell/admin-route";
import { AdminShell, type AdminCommandItem } from "../src/app-shell/admin-shell";
import { mockMrrLabel } from "./mock-data";

const compactStatusQuery = "(max-width: 960px)";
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

export interface AdminFixtureShellProps {
  readonly locale: Locale;
  readonly activeRouteId: AdminRouteId;
  readonly title: string;
  readonly crumb?: string;
  readonly navigate: (screenId: string) => void;
  readonly maintenance: boolean;
  readonly onMaintenanceChange: (next: boolean) => void;
  readonly availableRouteIds?: readonly AdminRouteId[];
  readonly children: ReactNode;
}

/**
 * Shared fixture wrapper for Admin Web design screens: wires live cross-screen navigation,
 * Cmd+K command palette, maintenance mode danger banner, and reconciled MRR status bar.
 */
export function AdminFixtureShell(props: AdminFixtureShellProps) {
  const {
    locale,
    activeRouteId,
    title,
    crumb,
    navigate,
    maintenance,
    onMaintenanceChange,
    availableRouteIds = adminRouteIds,
    children,
  } = props;
  const copy = getAdminCopy(locale, "adminShell");
  const configCopy = getAdminCopy(locale, "adminConfig");
  const compactStatus = useCompactStatus();

  const routeIcons: Record<AdminRouteId, ReactNode> = {
    boundary: <ShieldCheckIcon size={14} />,
    dashboard: <LayoutDashboardIcon size={14} />,
    customers: <UsersIcon size={14} />,
    licenses: <KeyRoundIcon size={14} />,
    revenue: <DollarSignIcon size={14} />,
    fleet: <CpuIcon size={14} />,
    infra: <ActivityIcon size={14} />,
    audit: <ScrollTextIcon size={14} />,
    support: <LifeBuoyIcon size={14} />,
    announcements: <MegaphoneIcon size={14} />,
    config: <SlidersHorizontalIcon size={14} />,
  };

  const commandItems: readonly AdminCommandItem[] = [
    ...availableRouteIds.map((id) => ({
      key: `nav-${id}`,
      label: copy[id],
      textValue: `${copy[id]} ${id}`,
      icon: routeIcons[id],
      group: copy.commandGroupRoutes,
      onSelect: () => navigate(id === "boundary" ? "shell" : id),
    })),
    ...(availableRouteIds.length > 1 ? [
      { key: "ent-customer", label: "Harbor Domains · C-10428", textValue: "Harbor Domains C-10428 customer", icon: routeIcons.customers, group: copy.commandGroupEntities, onSelect: () => navigate("customers") },
      { key: "ent-device", label: "Workstation Win · D-8794", textValue: "Workstation Win D-8794 device draining", icon: routeIcons.fleet, group: copy.commandGroupEntities, onSelect: () => navigate("fleet") },
      { key: "ent-ticket", label: "Bayside Studio · T-4821", textValue: "Bayside Studio T-4821 refund ticket", icon: routeIcons.support, group: copy.commandGroupEntities, onSelect: () => navigate("support") },
      { key: "ent-tx", label: "Kestrel Ventures · TX-88211", textValue: "Kestrel Ventures TX-88211 transaction 498", icon: routeIcons.revenue, group: copy.commandGroupEntities, onSelect: () => navigate("revenue") },
    ] : []),
  ];

  return (
    <AdminShell
      locale={locale}
      title={title}
      {...(crumb === undefined ? {} : { crumb })}
      environmentLabel={copy.envStaging}
      environmentTone="warning"
      availableRouteIds={availableRouteIds}
      activeRouteId={activeRouteId}
      onNavigate={(routeId) => navigate(routeId === "boundary" ? "shell" : routeId)}
      onRefresh={() => undefined}
      onSignOut={() => navigate("access")}
      operatorLabel="ops-lin"
      operatorInitial="L"
      ticketBadgeCount={2}
      hasAlerts
      onOpenAlerts={() => navigate("infra")}
      commandItems={commandItems}
      {...(maintenance ? {
        banner: (
          <Banner tone="danger">
            <div className="design-maint-banner">
              <span>{copy.maintenanceBanner}</span>
              <Button size="sm" variant="ghost" onClick={() => onMaintenanceChange(false)}>
                {configCopy.maintenanceDisableBtn}
              </Button>
            </div>
          </Banner>
        ),
      } : {})}
      status={(
        <StatusBar
          left={compactStatus
            ? [
                <><StatusDot kind={maintenance ? "warning" : "success"} size={6} />{maintenance ? copy.statusMaintenance : copy.statusHealthy}</>,
                `${copy.statusMrr} ${mockMrrLabel}`,
              ]
            : [
                <><StatusDot kind={maintenance ? "warning" : "success"} size={6} />{maintenance ? copy.statusMaintenance : copy.statusHealthy}</>,
                `${copy.statusMrr} ${mockMrrLabel}`,
              ]}
          right={compactStatus
            ? [`${copy.statusLatency} 41ms`]
            : [
                copy.envStaging,
                `${copy.statusQueue} 34`,
                `${copy.statusLatency} 41ms`,
              ]}
        />
      )}
    >
      {children}
    </AdminShell>
  );
}
