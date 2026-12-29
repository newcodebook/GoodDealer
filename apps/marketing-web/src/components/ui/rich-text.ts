import { ACCOUNT_WEB_URL, CONTACT_EMAIL, SECURITY_EMAIL } from "../../config";
import type { Locale } from "../../data/localize";
import { isRouteKey, routePath } from "../../data/routes";

export type RichToken =
  | { kind: "text" | "code" | "strong"; text: string }
  | { kind: "link"; text: string; href: string };

const inlineMarkup = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/gu;
const ALLOWED_MAILTOS = new Set([`mailto:${CONTACT_EMAIL}`, `mailto:${SECURITY_EMAIL}`]);

/** `account` (GA only), allowlisted `mailto:` mailboxes, a route key (with optional fragment), or a bare fragment. */
function resolveHref(target: string, locale: Locale): string {
  if (target === "account") {
    if (ACCOUNT_WEB_URL === null) {
      throw new Error('Link target "account" is forbidden while release-surface.json stage is "pre-release"');
    }
    return ACCOUNT_WEB_URL;
  }
  if (ALLOWED_MAILTOS.has(target)) return target;
  if (target.startsWith("#")) return target;
  const [key = "", hash] = target.split("#");
  if (!isRouteKey(key)) throw new Error(`Unknown link target "${target}" in page copy`);
  return hash ? `${routePath(key, locale)}#${hash}` : routePath(key, locale);
}

/** Copy may contain inline code, **interface labels** and links to known routes; nothing else is interpreted. */
export function parseRichText(source: string, locale: Locale): RichToken[] {
  const tokens: RichToken[] = [];
  let cursor = 0;
  for (const match of source.matchAll(inlineMarkup)) {
    if (match.index > cursor) tokens.push({ kind: "text", text: source.slice(cursor, match.index) });
    const [whole, code, strong, label, target] = match;
    if (code !== undefined) tokens.push({ kind: "code", text: code });
    else if (strong !== undefined) tokens.push({ kind: "strong", text: strong });
    else tokens.push({ kind: "link", text: label!, href: resolveHref(target!, locale) });
    cursor = match.index + whole.length;
  }
  if (cursor < source.length) tokens.push({ kind: "text", text: source.slice(cursor) });
  return tokens;
}

/** The same copy without markup, for metadata and structured data. */
export const plainText = (source: string): string =>
  source.replace(inlineMarkup, (_whole, code?: string, strong?: string, label?: string) => code ?? strong ?? label ?? "");
