import { getAccountBoundaryCopy, type Locale } from "@gooddealer/i18n/account";
import { AlertTriangleIcon, Banner, Skeleton, StatusBar, StatusDot, type StatusDotKind } from "@gooddealer/ui";
import markFlatUrl from "@gooddealer/ui/assets/logo/mark-flat.svg";
import { useEffect, useSyncExternalStore } from "react";

import { AccountShell } from "../app-shell/account-shell";
import { productionAccountRouteIds } from "../app-shell/account-route";
import { AccountAccess } from "../features/access/account-access";
import { AccountLicense } from "../features/license/account-license";
import { licenseView, type LicensePhase } from "../features/license/license-view";
import type { AccountController } from "./account-controller";
import "./account-app.css";

const licensePhaseStatus = {
  active: { textKey: "statusLicenseActive", dotKind: "active" },
  cancelling: { textKey: "statusLicenseActive", dotKind: "standby" },
  ending: { textKey: "statusLicenseActive", dotKind: "standby" },
  read_only: { textKey: "statusLicenseReadOnly", dotKind: "warning" },
  none: { textKey: "statusLicenseNone", dotKind: "standby" },
  checkout_pending: { textKey: "statusLicensePending", dotKind: "standby" },
} as const satisfies Record<LicensePhase, {
  readonly textKey: "statusLicenseActive" | "statusLicenseReadOnly" | "statusLicenseNone" | "statusLicensePending";
  readonly dotKind: StatusDotKind;
}>;

export interface AccountAppProps {
  readonly controller: AccountController;
  readonly locale: Locale;
  readonly onLocaleChange: (locale: Locale) => void;
  /** Already-localised deployment label; absent in production. */
  readonly environmentLabel?: string;
  /** IANA zone of the viewer's browser for every billing date. */
  readonly timeZone: string;
}

/**
 * Production composition: access until Identity confirms a session, then the account shell with the
 * Cloud-backed routes only. All state and side effects live in the controller; this renders them.
 */
export function AccountApp({ controller, locale, onLocaleChange, environmentLabel, timeZone }: AccountAppProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const shellCopy = getAccountBoundaryCopy(locale, "accountShell");
  const licenseCopy = getAccountBoundaryCopy(locale, "accountLicense");
  const label = environmentLabel === undefined ? {} : { environmentLabel };

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = state.phase === "access"
      ? `${getAccountBoundaryCopy(locale, "accountAccess").context} · GoodDealer`
      : `${shellCopy.license} · GoodDealer Account`;
  }, [locale, shellCopy.license, state.phase]);

  if (state.phase === "loading") {
    return (
      <div className="account-loading" aria-busy="true">
        <img src={markFlatUrl} width="28" height="28" alt="" aria-hidden="true" className="account-loading-mark" />
        <span className="account-sr-only">{shellCopy.statusLoading}</span>
      </div>
    );
  }

  if (state.phase === "access") {
    return (
      <AccountAccess
        locale={locale}
        step={state.accessStep}
        notice={state.accessNotice}
        busy={state.accessBusy}
        desktopHandoff={state.desktopHandoff}
        onLocaleChange={onLocaleChange}
        onStepChange={(step) => controller.setAccessStep(step)}
        onSignIn={(email, password) => { void controller.signIn(email, password); }}
        onRegister={(email, password) => { void controller.register(email, password); }}
        onVerify={(email, code) => { void controller.verify(email, code); }}
        onResendVerification={(email) => { void controller.resendVerification(email); }}
        onRequestReset={(email) => { void controller.requestPasswordReset(email); }}
        onCompleteReset={(email, code, password) => { void controller.completePasswordReset(email, code, password); }}
        {...label}
      />
    );
  }

  const { text: licenseStatusText, dotKind: statusDotKind } = state.billingStatus === null
    ? {
        text: state.refreshing ? shellCopy.statusLoading : shellCopy.statusUnavailable,
        dotKind: "neutral" as const,
      }
    : (() => {
        const view = licenseView(state.billingStatus, state.evaluatedAtMs, state.refund.kind);
        const status = licensePhaseStatus[view.phase];
        return { text: shellCopy[status.textKey], dotKind: status.dotKind };
      })();

  const cloudStateText = state.billingStatus === null
    ? shellCopy.statusUnverified
    : state.refreshing
      ? shellCopy.statusLoading
      : shellCopy.statusRefreshed;

  return (
    <AccountShell
      locale={locale}
      onLocaleChange={onLocaleChange}
      title={shellCopy.license}
      availableRouteIds={productionAccountRouteIds}
      activeRouteId="license"
      onNavigate={() => undefined}
      onSignOut={() => { void controller.signOut(); }}
      signingOut={state.signingOut}
      onRefresh={() => { void controller.refresh(); }}
      refreshing={state.refreshing}
      {...label}
      {...(state.signOutUnconfirmed
        ? { banner: <Banner tone="danger" icon={<AlertTriangleIcon size={15} />}>{shellCopy.signOutUnconfirmed}</Banner> }
        : {})}
      status={(
        <StatusBar
          left={[
            <><StatusDot kind={statusDotKind} size={6} />{licenseStatusText}</>,
            shellCopy.statusSurface,
          ]}
          right={[
            ...(environmentLabel === undefined ? [] : [environmentLabel]),
            cloudStateText,
          ]}
        />
      )}
    >
      {state.billingStatus === null ? (
        // No authoritative status for this account yet: show only why, never a guessed state or action.
        <div className="account-pending" aria-live="polite" aria-busy={state.refreshing}>
          {state.licenseNotice === null ? (state.refreshing ? <Skeleton lines={3} label={shellCopy.statusLoading} /> : null) : (
            <Banner
              tone={state.licenseNotice.tone === "error" ? "danger" : "sync"}
              icon={state.licenseNotice.tone === "error" ? <AlertTriangleIcon size={15} /> : undefined}
            >
              {licenseCopy[state.licenseNotice.key]}
            </Banner>
          )}
        </div>
      ) : (
        <AccountLicense
          locale={locale}
          timeZone={timeZone}
          evaluatedAtMs={state.evaluatedAtMs}
          status={state.billingStatus}
          refund={state.refund}
          notice={state.licenseNotice}
          busy={state.billingBusy || state.refreshing}
          onCheckout={(offer, campaignCode) => { void controller.checkout(offer, campaignCode); }}
          onContinueCheckout={() => { void controller.continueCheckout(); }}
          onCancelRenewal={() => { void controller.cancelRenewal(); }}
          onRequestRefund={(purchaseId) => { void controller.requestRefund(purchaseId); }}
          onRetryRefund={() => { void controller.retryRefund(); }}
        />
      )}
    </AccountShell>
  );
}
