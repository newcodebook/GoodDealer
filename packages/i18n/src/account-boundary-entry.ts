import { parseLocale, type Locale, type LocalizedCopy } from "./copy-types";
import { enUSAccountBoundary } from "./locales/account-boundary-en-us";
import { zhCNAccountBoundary } from "./locales/account-boundary-zh-cn";

export {
  defaultLocale,
  isLocale,
  parseLocale,
  supportedLocales,
  type Locale,
  type LocalizedCopy,
} from "./copy-types";
export {
  formatDate,
  formatMoney,
  formatNumber,
  type DateFormatOptions,
  type DateValue,
  type DecimalString,
  type MoneyFormatOptions,
  type NumberFormatOptions,
  type NumericValue,
} from "./formatters";
export { enUSAccountBoundary } from "./locales/account-boundary-en-us";
export { zhCNAccountBoundary } from "./locales/account-boundary-zh-cn";

/**
 * Production Account Web boundary presentations only. Unbacked console/preview dictionaries live
 * behind `@gooddealer/i18n/account-console` so they never enter the deployed bundle.
 */
export const accountBoundaryPresentations = [
  "accountShell",
  "accountAccess",
  "accountLicense",
] as const;

export type AccountBoundaryPresentation = (typeof accountBoundaryPresentations)[number];

export type AccountBoundaryCopy = LocalizedCopy<typeof zhCNAccountBoundary>;

export const accountBoundaryCopy = {
  "zh-CN": zhCNAccountBoundary,
  "en-US": enUSAccountBoundary,
} as const satisfies Record<Locale, AccountBoundaryCopy>;

export function isAccountBoundaryPresentation(value: unknown): value is AccountBoundaryPresentation {
  return (
    typeof value === "string"
    && (accountBoundaryPresentations as readonly string[]).includes(value)
  );
}

export function parseAccountBoundaryPresentation(value: unknown): AccountBoundaryPresentation {
  if (!isAccountBoundaryPresentation(value)) {
    throw new TypeError("Unsupported account boundary presentation");
  }
  return value;
}

export function getAccountBoundaryCopy<Name extends AccountBoundaryPresentation>(
  locale: Locale,
  presentation: Name,
): AccountBoundaryCopy[Name] {
  const checkedLocale = parseLocale(locale);
  const checkedPresentation = parseAccountBoundaryPresentation(presentation);
  return accountBoundaryCopy[checkedLocale][checkedPresentation] as AccountBoundaryCopy[Name];
}
