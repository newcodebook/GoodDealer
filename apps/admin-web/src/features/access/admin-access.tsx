import { getAdminCopy, supportedLocales, type Locale } from "@gooddealer/i18n";
import { AlertTriangleIcon, Badge, Button, Callout, RefreshCwIcon, SegmentedControl, ShieldAlertIcon, ShieldIcon } from "@gooddealer/ui";
import markUrl from "@gooddealer/ui/assets/logo/mark.svg";

import "./admin-access.css";

export type AdminAccessPhase = "loading" | "denied" | "unavailable" | "invalid";

export interface AdminAccessProps {
  readonly locale: Locale;
  readonly onLocaleChange?: (locale: Locale) => void;
  readonly phase: AdminAccessPhase;
  readonly checking: boolean;
  readonly environmentLabel: string;
  readonly environmentTone: "success" | "warning" | "neutral";
  readonly onRecheck: () => void;
}

/**
 * Fail-closed staff boundary gate. Never renders a password login form because no staff login
 * endpoint exists; only verifies the server-owned `gd_staff_session` cookie and reports denials
 * without distinguishing unauthenticated, under-scoped, or unknown routes.
 */
export function AdminAccess(props: AdminAccessProps) {
  const { locale, onLocaleChange, phase, checking, environmentLabel, environmentTone, onRecheck } = props;
  const copy = getAdminCopy(locale, "adminAccess");

  const notice = (() => {
    switch (phase) {
      case "denied":
        return { tone: "danger" as const, title: copy.deniedTitle, body: copy.deniedBody, icon: <ShieldAlertIcon size={15} /> };
      case "invalid":
        return { tone: "danger" as const, title: copy.invalidTitle, body: copy.invalidBody, icon: <AlertTriangleIcon size={15} /> };
      case "unavailable":
        return { tone: "warning" as const, title: copy.unavailableTitle, body: copy.unavailableBody, icon: <AlertTriangleIcon size={15} /> };
      case "loading":
        return null;
    }
  })();

  return (
    <div className="admin-access">
      <div className="admin-access-topbar">
        <span className="admin-access-context">
          <span className="gd-t-meta">{copy.context}</span>
          <Badge tone={environmentTone === "success" ? "success" : environmentTone === "warning" ? "warning" : "neutral"} mono={false}>
            {environmentLabel}
          </Badge>
        </span>
        {onLocaleChange === undefined ? null : (
          <SegmentedControl
            label={copy.languageLabel}
            value={locale}
            onChange={onLocaleChange}
            items={supportedLocales.map((value) => ({ value, label: value === "zh-CN" ? copy.chineseLanguageLabel : copy.englishLanguageLabel }))}
          />
        )}
      </div>

      <main className="admin-access-stage">
        <section className="admin-access-card">
          <div className="admin-access-head">
            <img src={markUrl} width="48" height="48" alt="GoodDealer" />
            <h1 className="admin-access-title">{copy.title}</h1>
            <p className="gd-t-body-2">{copy.subtitle}</p>
          </div>

          <div className="admin-access-notice" aria-live="polite">
            {notice === null ? null : (
              <Callout
                compact
                tone={notice.tone}
                title={notice.title}
                icon={notice.icon}
                role={notice.tone === "danger" ? "alert" : "status"}
              >
                {notice.body}
              </Callout>
            )}
          </div>

          <Button
            variant="primary"
            size="lg"
            block
            disabled={checking}
            icon={<RefreshCwIcon size={14} className={checking ? "gd-spin-icon" : undefined} />}
            onClick={onRecheck}
          >
            {checking ? copy.checking : copy.recheck}
          </Button>

          <footer className="admin-access-foot">
            <span className="admin-access-audit">
              <ShieldIcon size={14} />
              <span>{copy.auditDisclosure}</span>
            </span>
            <span className="gd-t-meta">{copy.noLoginNote}</span>
          </footer>
        </section>
      </main>
    </div>
  );
}
