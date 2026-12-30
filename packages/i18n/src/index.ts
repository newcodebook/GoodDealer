export {
  capabilityNamespaces,
  desktopPresentations,
  isCapabilityNamespace,
  isDesktopPresentation,
  isLocale,
  parseCapabilityNamespace,
  parseDesktopPresentation,
  parseLocale,
  supportedLocales,
  type CapabilityNamespace,
  type DesktopPresentation,
  type Locale,
  type LocalizedCopy,
} from "./copy-types";
export {
  capabilityCopy,
  desktopCopy,
  getCapabilityCopy,
  getDesktopCopy,
  getPresentationCopy,
  type CapabilityCopy,
  type DesktopCopy,
} from "./copy";
export {
  copyDecisionIds,
  resolvedCopyDecisions,
  type CopyDecisionId,
} from "./copy-decisions";
export {
  formatDate,
  formatMoney,
  formatNumber,
  type DateFormatOptions,
  type DateValue,
  type MoneyFormatOptions,
  type NumberFormatOptions,
  type NumericValue,
} from "./formatters";
export { enUS, enUSCapabilityCopy } from "./locales/en-us";
export { zhCN, zhCNCapabilityCopy } from "./locales/zh-cn";
export {
  presentationCopyInventory,
  reconciledExactEnUSBrandCopyKeyCount,
  reconciledExactBrandCopyKeyCount,
  reconciledLocaleKeyCount,
  reconciledPresentationCount,
  type PresentationCopyInventoryEntry,
} from "./presentation-inventory";

export const defaultLocale = "zh-CN" as const;
export {
  accountPresentations,
  isAccountPresentation,
  parseAccountPresentation,
  type AccountPresentation,
} from "./account-copy-types";
export { accountCopy, getAccountCopy, type AccountCopy } from "./account-copy";
export { enUSAccount } from "./locales/account-en-us";
export { zhCNAccount } from "./locales/account-zh-cn";
export {
  accountPresentationCopyInventory,
  reconciledAccountExactBrandCopyKeyCount,
  reconciledAccountLocaleKeyCount,
  reconciledAccountPresentationCount,
} from "./account-presentation-inventory";
export {
  adminPresentations,
  isAdminPresentation,
  parseAdminPresentation,
  type AdminPresentation,
} from "./admin-copy-types";
export { adminCopy, getAdminCopy, type AdminCopy } from "./admin-copy";
export { enUSAdmin } from "./locales/admin-en-us";
export { zhCNAdmin } from "./locales/admin-zh-cn";
export {
  adminPresentationCopyInventory,
  reconciledAdminExactBrandCopyKeyCount,
  reconciledAdminLocaleKeyCount,
  reconciledAdminPresentationCount,
} from "./admin-presentation-inventory";
