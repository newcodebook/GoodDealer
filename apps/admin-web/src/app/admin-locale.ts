import { defaultLocale, isLocale, type Locale } from "@gooddealer/i18n";

const LOCALE_STORAGE_KEY = "gooddealer.admin.locale";

interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function initialAdminLocale(storage: LocaleStorage, languages: readonly string[]): Locale {
  try {
    const stored = storage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // Storage access may fail in locked-down browsers; fall through to navigator languages.
  }
  for (const tag of languages) {
    const lower = tag.toLowerCase();
    if (lower.startsWith("en")) return "en-US";
    if (lower.startsWith("zh")) return "zh-CN";
  }
  return defaultLocale;
}

export function rememberAdminLocale(storage: LocaleStorage, locale: Locale): void {
  try {
    storage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Preference storage is non-authoritative.
  }
}
