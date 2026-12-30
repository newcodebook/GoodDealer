import { parseLocale, type Locale, type LocalizedCopy } from "./copy-types";
import { enUSAdminBoundary } from "./locales/admin-boundary-en-us";
import { zhCNAdminBoundary } from "./locales/admin-boundary-zh-cn";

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
export { enUSAdminBoundary } from "./locales/admin-boundary-en-us";
export { zhCNAdminBoundary } from "./locales/admin-boundary-zh-cn";

/**
 * Production Admin Web boundary presentations only. Unbacked operator console dictionaries live
 * behind `@gooddealer/i18n/admin-console` so they never enter the deployed bundle.
 */
export const adminBoundaryPresentations = [
  "adminShell",
  "adminAccess",
] as const;

export type AdminBoundaryPresentation = (typeof adminBoundaryPresentations)[number];

export type AdminBoundaryCopy = LocalizedCopy<typeof zhCNAdminBoundary>;

export const adminBoundaryCopy = {
  "zh-CN": zhCNAdminBoundary,
  "en-US": enUSAdminBoundary,
} as const satisfies Record<Locale, AdminBoundaryCopy>;

export function isAdminBoundaryPresentation(value: unknown): value is AdminBoundaryPresentation {
  return (
    typeof value === "string"
    && (adminBoundaryPresentations as readonly string[]).includes(value)
  );
}

export function parseAdminBoundaryPresentation(value: unknown): AdminBoundaryPresentation {
  if (!isAdminBoundaryPresentation(value)) {
    throw new TypeError("Unsupported admin boundary presentation");
  }
  return value;
}

export function getAdminBoundaryCopy<Name extends AdminBoundaryPresentation>(
  locale: Locale,
  presentation: Name,
): AdminBoundaryCopy[Name] {
  const checkedLocale = parseLocale(locale);
  const checkedPresentation = parseAdminBoundaryPresentation(presentation);
  return adminBoundaryCopy[checkedLocale][checkedPresentation] as AdminBoundaryCopy[Name];
}
