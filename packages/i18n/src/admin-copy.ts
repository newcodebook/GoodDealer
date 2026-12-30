import { parseAdminPresentation, type AdminPresentation } from "./admin-copy-types";
import { parseLocale, type Locale } from "./copy-types";
import { enUSAdmin } from "./locales/admin-en-us";
import { zhCNAdmin } from "./locales/admin-zh-cn";

export type AdminCopy = typeof zhCNAdmin;

export const adminCopy = {
  "zh-CN": zhCNAdmin,
  "en-US": enUSAdmin,
} as const satisfies Record<Locale, unknown>;

export function getAdminCopy<TPresentation extends AdminPresentation>(
  locale: Locale,
  presentation: TPresentation,
): AdminCopy[TPresentation] {
  const validLocale = parseLocale(locale);
  const validPresentation = parseAdminPresentation(presentation);
  return adminCopy[validLocale][validPresentation] as AdminCopy[TPresentation];
}
