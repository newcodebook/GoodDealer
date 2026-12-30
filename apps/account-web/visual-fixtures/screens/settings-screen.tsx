import { getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import { useState } from "react";

import { AccountSettings } from "../../src/features/settings/account-settings";
import { FixtureShell } from "./fixture-shell";

export const settingsVariants = [
  { id: "default", label: "默认" },
  { id: "muted-notices", label: "关闭账单通知" },
] as const;

export function SettingsScreen({ variant, locale: initialLocale, navigate }: { readonly variant: string; readonly locale: Locale; readonly navigate: (screenId: string) => void }) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [timeZone, setTimeZone] = useState("UTC");
  const [notice, setNotice] = useState<string | null>(null);
  const [notifications, setNotifications] = useState({
    security: true,
    billing: variant !== "muted-notices",
  });
  const copy = getAccountCopy(locale, "accountSettings");

  return (
    <FixtureShell locale={locale} routeId="settings" onNavigateScreen={navigate}>
      <AccountSettings
        locale={locale}
        onLocaleChange={setLocale}
        timeZone={timeZone}
        onTimeZoneChange={setTimeZone}
        email="owner@quanta.trade"
        memberSince="2025-03-11T00:00:00.000Z"
        notifications={notifications}
        notice={notice}
        onToggleNotification={(key) => setNotifications((current) => ({ ...current, [key]: !current[key] }))}
        onRequestExport={() => setNotice(copy.exportRequested)}
        onRequestDeleteAccount={() => setNotice(copy.deleteAccepted)}
      />
    </FixtureShell>
  );
}
