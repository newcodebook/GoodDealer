import { getAdminBoundaryCopy, type Locale } from "@gooddealer/i18n/admin";
import { ADMIN_PROTOCOL_VERSION } from "@gooddealer/protocol/admin";
import { StatusBar, StatusDot } from "@gooddealer/ui";
import markFlatUrl from "@gooddealer/ui/assets/logo/mark-flat.svg";
import { useEffect, useSyncExternalStore } from "react";

import { productionAdminRouteIds } from "../app-shell/admin-route";
import { AdminShell } from "../app-shell/admin-shell";
import { AdminAccess } from "../features/access/admin-access";
import { AdminBoundaryOverview } from "../features/boundary/admin-boundary-overview";
import type { AdminController } from "./admin-controller";
import { adminEnvironmentLabelKey, type AdminWebEnvironment } from "./admin-environment";
import "./admin-app.css";

export interface AdminAppProps {
  readonly controller: AdminController;
  readonly locale: Locale;
  readonly onLocaleChange: (locale: Locale) => void;
  readonly environment: AdminWebEnvironment;
}

/**
 * Production composition root for Admin Web: strictly composes the fail-closed staff boundary
 * check and verified boundary screen. Business console screens remain strictly in visual-fixtures
 * until their Cloud staff endpoints and scopes are registered.
 */
export function AdminApp({ controller, locale, onLocaleChange, environment }: AdminAppProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const shellCopy = getAdminBoundaryCopy(locale, "adminShell");
  const environmentLabel = shellCopy[adminEnvironmentLabelKey(environment)];
  const environmentTone = environment === "production" ? "success" : environment === "staging" ? "warning" : "neutral";

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = state.phase !== "verified"
      ? `${getAdminBoundaryCopy(locale, "adminAccess").context} · GoodDealer`
      : `${shellCopy.boundary} · GoodDealer Admin`;
  }, [locale, shellCopy.boundary, state.phase]);

  if (state.phase === "loading") {
    return (
      <div className="admin-loading" aria-busy="true">
        <img src={markFlatUrl} width="28" height="28" alt="" aria-hidden="true" className="admin-loading-mark" />
        <span className="admin-sr-only">{shellCopy.statusBoundaryPending}</span>
      </div>
    );
  }

  if (state.phase !== "verified" || state.surface === null) {
    return (
      <AdminAccess
        locale={locale}
        onLocaleChange={onLocaleChange}
        phase={state.phase === "verified" ? "denied" : state.phase}
        checking={state.checking}
        environmentLabel={environmentLabel}
        environmentTone={environmentTone}
        onRecheck={() => { void controller.refresh(); }}
      />
    );
  }

  return (
    <AdminShell
      locale={locale}
      onLocaleChange={onLocaleChange}
      title={shellCopy.boundary}
      environmentLabel={environmentLabel}
      environmentTone={environmentTone}
      availableRouteIds={productionAdminRouteIds}
      activeRouteId="boundary"
      onNavigate={() => undefined}
      onRefresh={() => { void controller.refresh(); }}
      refreshing={state.checking}
      status={(
        <StatusBar
          left={[
            <><StatusDot kind="success" size={6} />{shellCopy.statusBoundaryVerified}</>,
            shellCopy.statusSurfaceLabel.replace("{surface}", state.surface),
          ]}
          right={[
            environmentLabel,
            shellCopy.statusProtocolVersion.replace("{version}", String(ADMIN_PROTOCOL_VERSION)),
          ]}
        />
      )}
    >
      <AdminBoundaryOverview
        locale={locale}
        surface={state.surface}
        protocolVersion={ADMIN_PROTOCOL_VERSION}
        environmentLabel={environmentLabel}
        checking={state.checking}
        probeState={state.probeState}
        onRunProbe={() => { void controller.validateBoundary(); }}
      />
    </AdminShell>
  );
}
