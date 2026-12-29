import { plainText } from "../components/ui/rich-text";
import { PUBLIC_SITE_URL, RELEASE_SURFACE } from "../config";
import { COMMERCIAL } from "../data/commercial";
import { localeTag, type Locale } from "../data/localize";
import { routePath, routes, routeUrl, type RouteKey } from "../data/routes";
import type { FaqItem, OgFamily } from "../data/types";

export type JsonLd = Readonly<Record<string, unknown>>;

const context = "https://schema.org";
const INITIAL_ARTICLE_PUBLISH_DATE = "2026-12-26";
const organizationId = `${PUBLIC_SITE_URL}/#organization`;
const softwareId = `${PUBLIC_SITE_URL}/#software`;
const websiteId = (locale: Locale) => `${PUBLIC_SITE_URL}/#website-${locale}`;

/** `<` is escaped so copy can never close the surrounding script element. */
export const serializeJsonLd = (value: JsonLd): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export const ogImageUrl = (family: OgFamily, locale: Locale): string =>
  `${PUBLIC_SITE_URL}/og/og-${family}-${locale}.png`;

export const organizationNode = (): JsonLd => ({
  "@type": "Organization",
  "@id": organizationId,
  name: "GoodDealer",
  url: `${PUBLIC_SITE_URL}/`,
  logo: {
    "@type": "ImageObject",
    url: `${PUBLIC_SITE_URL}/og/logo-512.png`,
    width: 512,
    height: 512,
  },
});

export const webSiteNode = (locale: Locale): JsonLd => ({
  "@type": "WebSite",
  "@id": websiteId(locale),
  name: "GoodDealer",
  url: routeUrl("home", locale),
  inLanguage: localeTag[locale],
  publisher: { "@id": organizationId },
});

export const webPageNode = (
  route: RouteKey,
  locale: Locale,
  title: string,
  description: string,
  options?: { pageType?: "WebPage" | "AboutPage" | "CollectionPage"; mainEntity?: JsonLd },
): JsonLd => {
  const lastmod = routes[route].lastmod;
  const pageUrl = routeUrl(route, locale);
  const pageType = options?.pageType ?? (route === "about" ? "AboutPage" : "WebPage");
  return {
    "@type": pageType,
    "@id": `${pageUrl}#webpage`,
    url: pageUrl,
    name: title,
    description,
    inLanguage: localeTag[locale],
    isPartOf: { "@id": websiteId(locale) },
    ...(route === "home" ? {} : { breadcrumb: { "@id": `${pageUrl}#breadcrumb` } }),
    ...(route === "pricing" ? { about: { "@id": softwareId } } : {}),
    ...(options?.mainEntity ? { mainEntity: options.mainEntity } : {}),
    ...(lastmod ? { dateModified: lastmod } : {}),
  };
};

/** `offers` are emitted strictly when `RELEASE_SURFACE.checkoutOpen` is `true` (GA). */
export const softwareApplicationNode = (locale: Locale, description: string, features?: readonly string[]): JsonLd => {
  const base: Record<string, unknown> = {
    "@type": "SoftwareApplication",
    "@id": softwareId,
    name: "GoodDealer",
    description,
    url: routeUrl("home", locale),
    applicationCategory: "BusinessApplication",
    operatingSystem: "macOS, Windows",
    inLanguage: ["en", "zh-Hans"],
    publisher: { "@id": organizationId },
  };
  if (features && features.length > 0) base.featureList = [...features];
  if (RELEASE_SURFACE.checkoutOpen) {
    const pricingUrl = routeUrl("pricing", locale);
    const planNames = { monthly: "Monthly", annual: "Annual", "ten-year": "10-Year Special" } as const;
    base.offers = Object.values(COMMERCIAL.plans).map((plan) => ({
      "@type": "Offer",
      name: planNames[plan.key],
      url: pricingUrl,
      availability: "https://schema.org/InStock",
      price: String(plan.amount),
      priceCurrency: COMMERCIAL.currency,
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: String(plan.amount),
        priceCurrency: COMMERCIAL.currency,
        billingDuration: plan.isoDuration,
        valueAddedTaxIncluded: false,
      },
    }));
  }
  return base;
};

export const faqNode = (items: readonly FaqItem[], locale: Locale, route?: RouteKey): JsonLd => {
  const pageUrl = route ? routeUrl(route, locale) : undefined;
  return {
    "@type": "FAQPage",
    ...(pageUrl ? { "@id": `${pageUrl}#faq`, isPartOf: { "@id": `${pageUrl}#webpage` } } : {}),
    inLanguage: localeTag[locale],
    mainEntity: items.map(({ q, a }) => ({
      "@type": "Question",
      name: plainText(q),
      acceptedAnswer: { "@type": "Answer", text: plainText(a) },
    })),
  };
};

export const techArticleNode = (
  route: RouteKey,
  locale: Locale,
  title: string,
  description: string,
  dateModified?: string,
): JsonLd => {
  const modified = dateModified ?? routes[route].lastmod;
  return {
    "@type": "TechArticle",
    headline: title,
    description,
    url: routeUrl(route, locale),
    mainEntityOfPage: { "@id": `${routeUrl(route, locale)}#webpage` },
    inLanguage: localeTag[locale],
    author: { "@id": organizationId },
    publisher: { "@id": organizationId },
    image: ogImageUrl(routes[route].ogFamily, locale),
    ...(modified
      ? {
          datePublished: modified < INITIAL_ARTICLE_PUBLISH_DATE ? modified : INITIAL_ARTICLE_PUBLISH_DATE,
          dateModified: modified,
        }
      : {}),
  };
};

export const itemListNode = (items: readonly { name: string; url: string }[]): JsonLd => ({
  "@type": "ItemList",
  itemListElement: items.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    url: item.url,
  })),
});

export const collectionPageNode = (
  route: RouteKey,
  locale: Locale,
  name: string,
  description: string,
  items: readonly { name: string; url: string }[],
): JsonLd =>
  webPageNode(route, locale, name, description, {
    pageType: "CollectionPage",
    mainEntity: itemListNode(items),
  });

export const definedTermSetNode = (
  locale: Locale,
  name: string,
  terms: readonly { id: string; term: string; definition: string }[],
): JsonLd => ({
  "@type": "DefinedTermSet",
  name,
  url: routeUrl("glossary", locale),
  inLanguage: localeTag[locale],
  hasDefinedTerm: terms.map(({ id, term, definition }) => ({
    "@type": "DefinedTerm",
    name: term,
    description: plainText(definition),
    url: `${routeUrl("glossary", locale)}#${id}`,
  })),
});

/** Hub each detail page sits under. `/compare` hangs off Home rather than `/platforms`. */
export function breadcrumbTrail(route: RouteKey): RouteKey[] {
  if (route === "home") return ["home"];
  if (route.startsWith("platforms/")) return ["home", "platforms", route];
  if (route.startsWith("guides/")) return ["home", "guides", route];
  return ["home", route];
}

export const breadcrumbNode = (route: RouteKey, locale: Locale): JsonLd => ({
  "@type": "BreadcrumbList",
  "@id": `${routeUrl(route, locale)}#breadcrumb`,
  itemListElement: breadcrumbTrail(route).map((key, index) => {
    const label = routes[key].label;
    const name = "en" in label ? label[locale] : label.text;
    return {
      "@type": "ListItem",
      position: index + 1,
      name,
      item: `${PUBLIC_SITE_URL}${routePath(key, locale)}`,
    };
  }),
});

/** Builds one connected `@graph` document per indexable page with zero dangling `@id` references. */
export function buildPageGraph(
  route: RouteKey,
  locale: Locale,
  title: string,
  description: string,
  pageNodes: readonly JsonLd[] = [],
): JsonLd {
  const pageUrl = routeUrl(route, locale);
  const webpageId = `${pageUrl}#webpage`;
  const hasCustomWebPage = pageNodes.some((node) => node["@id"] === webpageId);
  const normalizedNodes = pageNodes.map((node) => {
    const cleaned: Record<string, unknown> = { ...node };
    delete cleaned["@context"];
    if (cleaned["@type"] === "FAQPage" && cleaned["@id"] === undefined) {
      cleaned["@id"] = `${pageUrl}#faq`;
      cleaned.isPartOf = { "@id": webpageId };
    }
    return cleaned;
  });
  const graph: JsonLd[] = [
    organizationNode(),
    webSiteNode(locale),
    ...(hasCustomWebPage ? [] : [webPageNode(route, locale, title, description)]),
    ...(route === "home" ? [] : [breadcrumbNode(route, locale)]),
    ...normalizedNodes,
  ];
  return { "@context": context, "@graph": graph };
}
