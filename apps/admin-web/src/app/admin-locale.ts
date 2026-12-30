import { defaultLocale, isLocale, supportedLocales, type Locale } from "@gooddealer/i18n/admin";

/** Per-browser display preference only; carries no staff or session data. */
export const ADMIN_LOCALE_KEY = "gooddealer.admin.locale.v1";

interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function initialAdminLocale(storage: Pick<LocaleStorage, "getItem"> | null, languages: readonly string[]): Locale {
  let stored: string | null = null;
  try {
    stored = storage?.getItem(ADMIN_LOCALE_KEY) ?? null;
  } catch {
    stored = null;
  }
  if (isLocale(stored)) return stored;
  for (const language of languages) {
    const primary = language.split("-")[0]?.toLowerCase();
    const match = supportedLocales.find((locale) => locale.split("-")[0]?.toLowerCase() === primary);
    if (match !== undefined) return match;
  }
  return defaultLocale;
}

export function rememberAdminLocale(storage: Pick<LocaleStorage, "setItem"> | null, locale: Locale): void {
  try {
    storage?.setItem(ADMIN_LOCALE_KEY, locale);
  } catch {
    // Preference storage is non-authoritative.
  }
}
