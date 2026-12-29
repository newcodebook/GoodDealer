import { chrome } from "./chrome";
import type { SiteCopy } from "./chrome-types";
import { localize, type Locale } from "./localize";

const copies: Record<Locale, SiteCopy> = {
  en: localize(chrome, "en"),
  zh: localize(chrome, "zh"),
};

export const siteCopy = (locale: Locale): SiteCopy => copies[locale];
