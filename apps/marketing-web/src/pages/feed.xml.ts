import type { APIRoute } from "astro";
import { PUBLIC_SITE_URL } from "../config";
import { changelogEntries } from "../data/content/changelog";
import { localize, type Locale } from "../data/localize";
import { routeUrl } from "../data/routes";

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export function buildAtomFeed(locale: Locale): Response {
  const entries = changelogEntries.map((entry) => localize(entry, locale));
  const updated = entries[0]?.date ?? "2026-12-25";
  const selfUrl = `${PUBLIC_SITE_URL}${locale === "zh" ? "/zh/feed.xml" : "/feed.xml"}`;
  const title = locale === "zh" ? "GoodDealer 更新日志（预发布里程碑）" : "GoodDealer Changelog (Pre-release milestones)";
  const subtitle = locale === "zh"
    ? "仓库已完成并合并的架构与平台里程碑；非公开发布。"
    : "Merged repository milestones with dates and design records. Not public releases.";

  const langTag = locale === "zh" ? "zh-Hans" : "en";
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${langTag}">`,
    `  <id>${escapeXml(selfUrl)}</id>`,
    `  <title>${escapeXml(title)}</title>`,
    `  <subtitle>${escapeXml(subtitle)}</subtitle>`,
    `  <updated>${updated}T00:00:00Z</updated>`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(selfUrl)}"/>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(routeUrl("changelog", locale))}"/>`,
    `  <author><name>GoodDealer</name></author>`,
    ...entries.flatMap((entry) => {
      const link = `${routeUrl("changelog", locale)}#${entry.id}`;
      const body = [entry.summary, ...entry.points.map((point) => `- ${point}`)].join("\n");
      return [
        "  <entry>",
        `    <id>${escapeXml(link)}</id>`,
        `    <title>${escapeXml(`${entry.record}: ${entry.title}`)}</title>`,
        `    <link href="${escapeXml(link)}"/>`,
        `    <published>${entry.date}T00:00:00Z</published>`,
        `    <updated>${entry.date}T00:00:00Z</updated>`,
        `    <summary type="text">${escapeXml(body)}</summary>`,
        "  </entry>",
      ];
    }),
    "</feed>",
    "",
  ].join("\n");

  return new Response(xml, { headers: { "Content-Type": "application/atom+xml; charset=utf-8" } });
}

export const GET: APIRoute = () => buildAtomFeed("en");
