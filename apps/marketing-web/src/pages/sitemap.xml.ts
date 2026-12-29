import type { APIRoute } from "astro";
import { locales, localeTag } from "../data/localize";
import { routeKeys, routes, routeUrl } from "../data/routes";

/** Every indexable page in both locales, each with hreflang alternates and real milestone `<lastmod>` dates. */
export const GET: APIRoute = () => {
  const entries = routeKeys.flatMap((key) => {
    const lastmod = routes[key].lastmod;
    const alternates = [
      ...locales.map((locale) => [localeTag[locale], routeUrl(key, locale)] as const),
      ["x-default", routeUrl(key, "en")] as const,
    ].map(([lang, href]) => `    <xhtml:link rel="alternate" hreflang="${lang}" href="${href}"/>`);
    return locales.map((locale) =>
      [
        "  <url>",
        `    <loc>${routeUrl(key, locale)}</loc>`,
        ...(lastmod ? [`    <lastmod>${lastmod}</lastmod>`] : []),
        ...alternates,
        "  </url>",
      ].join("\n"),
    );
  });
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
