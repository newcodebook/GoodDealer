import { getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import { useState } from "react";

import { AccountSecurity, type AccountSessionView } from "../../src/features/security/account-security";
import { FixtureShell } from "./fixture-shell";

export const securityVariants = [
  { id: "active", label: "多会话" },
  { id: "single-session", label: "仅当前会话" },
] as const;

type SecurityVariant = (typeof securityVariants)[number]["id"];

const currentWeb: AccountSessionView = {
  sessionId: "ses_web_current",
  clientKind: "account_web",
  label: "Account Web (macOS · Browser)",
  current: true,
  createdAt: "2026-10-31T08:10:00.000Z",
  lastActiveAt: "2026-10-31T08:59:00.000Z",
};
const desktopWorkstation: AccountSessionView = {
  sessionId: "ses_desktop_01",
  clientKind: "desktop",
  label: "Studio Workstation · GoodDealer Desktop",
  current: false,
  createdAt: "2026-09-12T03:40:00.000Z",
  lastActiveAt: "2026-10-31T08:52:00.000Z",
};
const secondaryWeb: AccountSessionView = {
  sessionId: "ses_web_02",
  clientKind: "account_web",
  label: "Account Web (Windows · Browser)",
  current: false,
  createdAt: "2026-10-20T14:25:00.000Z",
  lastActiveAt: "2026-10-29T19:18:00.000Z",
};

const fixtures: Record<SecurityVariant, readonly AccountSessionView[]> = {
  active: [currentWeb, desktopWorkstation, secondaryWeb],
  "single-session": [currentWeb],
};

export function SecurityScreen({ variant, locale, navigate }: { readonly variant: string; readonly locale: Locale; readonly navigate: (screenId: string) => void }) {
  const copy = getAccountCopy(locale, "accountSecurity");
  const [sessions, setSessions] = useState(fixtures[(variant in fixtures ? variant : "active") as SecurityVariant]);
  const [epoch, setEpoch] = useState(7);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <FixtureShell locale={locale} routeId="security" epoch={epoch} onNavigateScreen={navigate}>
      <AccountSecurity
        locale={locale}
        timeZone="UTC"
        securityEpoch={epoch}
        sessions={sessions}
        busy={busy}
        notice={notice}
        onRevokeSession={(sessionId) => {
          setBusy(true);
          setTimeout(() => {
            setBusy(false);
            setSessions((current) => current.filter((item) => item.sessionId !== sessionId));
            setNotice(copy.revokedNotice);
          }, 300);
        }}
        onRevokeAllOthers={() => {
          setBusy(true);
          setTimeout(() => {
            setBusy(false);
            setSessions((current) => current.filter((item) => item.current));
            setNotice(copy.revokedNotice);
          }, 300);
        }}
        onChangePassword={() => {
          setEpoch((value) => value + 1);
          setSessions((current) => current.filter((item) => item.current));
          setNotice(copy.passwordUpdated);
        }}
      />
    </FixtureShell>
  );
}
