import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

/**
 * Unified static-site output and source policy for `@gooddealer/marketing-web`.
 * Enforces strict CSP closure, 3-bucket origin policy from `release-surface.json`,
 * internal link/anchor closure, SEO `@graph` integrity, asset budgets, and copy guardrails.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
export const marketingSourceRoot = "apps/marketing-web/src";
export const marketingOutputRoot = "apps/marketing-web/dist";
export const marketingRoutesPath = "apps/marketing-web/src/data/routes.ts";
export const releaseSurfacePath = "apps/marketing-web/src/release-surface.json";

const namespaceUrls = new Set(["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink"]);
const textExtensions = new Set([".html", ".css", ".js", ".mjs", ".svg", ".xml", ".txt", ".webmanifest"]);
const domSink = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write(?:ln)?|setHTMLUnsafe|parseHTMLUnsafe|createContextualFragment)\b|\.srcdoc\b|\bsetAttribute(?:NS)?\s*\([^)]*["'`]srcdoc["'`]|\[\s*["'`]srcdoc["'`]\s*\]/u;
const jsUnsafePattern = /\bsetAttribute\s*\(\s*["'`]style["'`]|\bsetAttributeNS\s*\([^,]+,\s*["'`]style["'`]|\.style\.cssText\b|\beval\s*\(|\bnew\s+Function\b/u;
const protocolRelativeUrlLiteral = /(["'`])\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:\/|\1)/iu;
const inlineSvg = /data:\s*image\/svg/iu;
const subresourceUrlAttrs = new Set(["src", "poster", "action", "formaction", "data", "xlink:href"]);
const svgHrefSubresourceTags = new Set(["image", "feimage", "script"]);
const allowedMailtos = new Set(["mailto:hello@gooddealer.com", "mailto:security@gooddealer.com"]);
const metadataLinkRels = new Set(["canonical", "alternate"]);
const ogFamilies = ["home", "products", "platforms", "pricing", "security", "guides"];
const releaseSurfaceKeys = ["accountOrigin", "checkoutOpen", "installersPublished", "publicOrigin", "sellerDisclosed", "stage"];
const legalZhPaths = new Set(["/zh/privacy", "/zh/terms", "/zh/refund-policy"]);
const baseAllowedPrices = new Set(["$9.80", "$98", "$498", "$8.17", "$4.15", "$0"]);
const pricingAllowedPrices = new Set([...baseAllowedPrices, "$0.16", "$0.03", "$0.01"]);

export const MARKETING_BANNED_PHRASES = Object.freeze([
  ["At most 24 hours", "ADR-0032 forced takeover timing must not be understated"],
  ["最长 24 小时", "ADR-0032 forced takeover timing must not be understated"],
  ["最多等待 24 小时", "ADR-0032 forced takeover timing must not be understated"],
  ["secret store only", "ADR-0037 vault backup opt-in disclosure required"],
  ["仅在系统密钥库", "ADR-0037 vault backup opt-in disclosure required"],
  ["Task progress", "ADR-0016/0023 cloud replica does not host live task queues"],
  ["task status", "ADR-0016/0023 cloud replica does not host live task queues"],
  ["任务进度", "ADR-0016/0023 cloud replica does not host live task queues"],
]);

export const HOMEPAGE_MAX_RAW_BYTES = 132 * 1024;
export const HOMEPAGE_MAX_GZIP_BYTES = 24 * 1024;

const slash = (path) => path.split(sep).join("/");
const count = (source, needle) => source.split(needle).length - 1;

function isExactHttpsOrigin(value) {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:"
      && parsed.pathname === "/"
      && parsed.search === ""
      && parsed.hash === ""
      && parsed.username === ""
      && parsed.password === ""
      && parsed.origin === value;
  } catch {
    return false;
  }
}

export function loadReleaseSurface(baseRoot = root) {
  const surface = JSON.parse(readFileSync(resolve(baseRoot, releaseSurfacePath), "utf8"));
  if (typeof surface !== "object" || surface === null || Array.isArray(surface)) {
    throw new Error(`${releaseSurfacePath}: expected an object`);
  }
  const actualKeys = Object.keys(surface).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(releaseSurfaceKeys)) {
    throw new Error(`${releaseSurfacePath}: expected exact keys ${releaseSurfaceKeys.join(", ")}`);
  }
  if (surface.stage !== "pre-release" && surface.stage !== "ga") {
    throw new Error(`${releaseSurfacePath}: unsupported stage ${String(surface.stage)}`);
  }
  if (!isExactHttpsOrigin(surface.publicOrigin)) {
    throw new Error(`${releaseSurfacePath}: publicOrigin must be an exact https origin`);
  }
  if (
    typeof surface.checkoutOpen !== "boolean"
    || typeof surface.installersPublished !== "boolean"
    || typeof surface.sellerDisclosed !== "boolean"
  ) {
    throw new Error(`${releaseSurfacePath}: launch flags must be booleans`);
  }
  if (
    surface.stage === "pre-release"
    && (surface.accountOrigin !== null || surface.checkoutOpen || surface.installersPublished || surface.sellerDisclosed)
  ) {
    throw new Error(`${releaseSurfacePath}: pre-release requires accountOrigin null and launch flags false`);
  }
  if (
    surface.stage === "ga"
    && (!isExactHttpsOrigin(surface.accountOrigin) || !surface.checkoutOpen || !surface.installersPublished || !surface.sellerDisclosed)
  ) {
    throw new Error(`${releaseSurfacePath}: ga requires an exact https accountOrigin and launch flags true`);
  }
  return Object.freeze(surface);
}

function readTree(directory, { includeBinary = false } = {}) {
  const files = new Map();
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const fullPath = resolve(entry.parentPath, entry.name);
    const rel = slash(relative(directory, fullPath));
    if (textExtensions.has(extname(fullPath)) || entry.name === "_headers" || /\.(?:astro|ts)$/u.test(fullPath)) {
      files.set(rel, readFileSync(fullPath, "utf8"));
    } else if (includeBinary) {
      files.set(rel, readFileSync(fullPath));
    } else {
      files.set(rel, null);
    }
  }
  return files;
}

/** Start tags with lowercased attributes; comments and script/style bodies are stripped. */
function startTags(html) {
  const markup = html
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/(<(script|style)\b[^>]*>)[\s\S]*?<\/\2\s*>/giu, "$1");
  return [...markup.matchAll(/<([a-z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?|\s*\/)*)\s*>/giu)]
    .map(([, name, source]) => ({
      name: name.toLowerCase(),
      attributes: new Map([...source.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gu)]
        .map(([, key, double, single, bare]) => [
          key.toLowerCase(),
          (double ?? single ?? bare ?? "").replaceAll("&amp;", "&").trim(),
        ])),
    }));
}

function scriptBlocks(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu)]
    .map(([, attributes, body]) => ({
      isJsonLd: /\btype\s*=\s*["']?application\/ld\+json["']?(?:\s|$)/iu.test(attributes),
      hasSrc: /\bsrc\s*=/iu.test(attributes),
      body,
    }));
}

function styleBlocks(html) {
  return [...html.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/giu)].map(([, , body]) => body);
}

function cssReferences(css) {
  return [
    ...[...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/giu)].map((m) => m[1] ?? m[2] ?? m[3]),
    ...[...css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/giu)].map((m) => m[1] ?? m[2]),
  ];
}

const pageAnchors = (html) => new Set(startTags(html).map(({ attributes }) => attributes.get("id")).filter(Boolean));
const visibleText = (html) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/giu, " ")
  .replace(/<!--[\s\S]*?-->|<[^>]*>/gu, " ");
const servedPathOf = (file) => (
  file === "index.html"
    ? "/"
    : file.endsWith("/index.html")
      ? `/${file.slice(0, -"index.html".length)}`
      : `/${file.replace(/\.html$/u, "")}`
);

/** Resolves a site-relative URL to the emitted file under Cloudflare Pages + Astro `format: "preserve"`. */
function servedFile(files, fromFile, path) {
  const target = decodeURI(new URL(path, `https://site.invalid/${fromFile}`).pathname).slice(1);
  return [target, `${target}.html`, `${target}index.html`, `${target}/index.html`].find((candidate) => files.has(candidate));
}

function collectNodeIds(node, ids) {
  if (Array.isArray(node)) {
    for (const item of node) collectNodeIds(item, ids);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  if (typeof node["@id"] === "string" && Object.keys(node).length > 1) {
    ids.add(node["@id"]);
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "@id") continue;
    collectNodeIds(value, ids);
  }
}

function hasExactOrigin(value, expectedOrigin) {
  try {
    return new URL(value).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function collectIdRefs(node, publicOrigin, refs) {
  if (Array.isArray(node)) {
    for (const item of node) collectIdRefs(item, publicOrigin, refs);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const keys = Object.keys(node);
  if (keys.length === 1 && keys[0] === "@id" && typeof node["@id"] === "string" && hasExactOrigin(node["@id"], publicOrigin)) {
    refs.push(node["@id"]);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "@id") continue;
    collectIdRefs(value, publicOrigin, refs);
  }
}

function containsBacktick(value) {
  if (typeof value === "string") return value.includes("`");
  if (Array.isArray(value)) return value.some(containsBacktick);
  if (typeof value === "object" && value !== null) return Object.values(value).some(containsBacktick);
  return false;
}

function parseHeadersDetaches(raw) {
  const blocks = new Map();
  let current = null;
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/u.test(line)) {
      current = new Set();
      blocks.set(line.trim(), current);
      continue;
    }
    if (!current) continue;
    const match = line.trim().match(/^!\s+([A-Za-z0-9-]+)$/u);
    if (match) current.add(match[1].toLowerCase());
  }
  return blocks;
}

function parseHeadersBlocks(raw) {
  const blocks = new Map();
  let current = null;
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/u.test(line)) {
      current = new Map();
      blocks.set(line.trim(), current);
      continue;
    }
    if (!current) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    current.set(name, value);
  }
  return blocks;
}

function parseCspDirectives(csp) {
  const map = new Map();
  for (const rawPart of csp.split(";")) {
    const part = rawPart.trim();
    if (!part) continue;
    const tokens = part.split(/\s+/u);
    map.set(tokens[0].toLowerCase(), tokens.slice(1).join(" "));
  }
  return map;
}

function referenceError(files, fromFile, reference, allowedOrigins, bucketLabel, { allowMailto = false } = {}) {
  if (/^(?:https?:)?\/\//iu.test(reference)) {
    let origin;
    try {
      origin = new URL(reference, "https://site.invalid").origin;
    } catch {
      return `invalid URL ${reference}`;
    }
    return allowedOrigins.includes(origin) ? undefined : `undeclared ${bucketLabel} origin ${origin} (${reference})`;
  }
  if (/^mailto:/iu.test(reference)) {
    if (allowMailto && allowedMailtos.has(reference.toLowerCase())) return undefined;
    return `disallowed mailto reference ${reference}`;
  }
  if (/^tel:/iu.test(reference)) return `disallowed tel reference ${reference}`;
  if (/^[a-z][a-z\d+.-]*:/iu.test(reference)) return `forbidden URL scheme ${reference.slice(0, 40)}`;
  if (reference === "" || reference === "#") return "dead link";
  const [path, fragment] = reference.split("#", 2);
  const target = path === "" ? fromFile : servedFile(files, fromFile, path.split("?", 1)[0]);
  if (target === undefined) return `missing local target ${reference}`;
  const targetContent = files.get(target);
  if (fragment && typeof targetContent === "string" && target.endsWith(".html")) {
    if (!pageAnchors(targetContent).has(fragment)) return `missing anchor ${reference}`;
  }
  return undefined;
}

function pngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}

/** Statically extracts top-level keys from `const definitions = { ... } as const satisfies Record<string, RouteDefinition>;`. */
function parseRouteKeysFromSource(source) {
  const decl = /\bconst\s+definitions\s*=\s*\{/u.exec(source);
  if (!decl) {
    throw new Error(`${marketingRoutesPath}: missing "const definitions = {" declaration`);
  }
  const openBrace = decl.index + decl[0].length - 1;
  let i = openBrace + 1;
  let depth = 1;
  let expectKey = true;
  const keys = [];
  const seen = new Set();

  const skipString = (quote) => {
    const start = i + 1;
    i += 1;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        const raw = source.slice(start, i);
        i += 1;
        return raw;
      }
      i += 1;
    }
    throw new Error(`${marketingRoutesPath}: unterminated string literal inside definitions`);
  };

  const skipTemplate = () => {
    i += 1;
    let exprDepth = 0;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (exprDepth === 0 && ch === "`") {
        i += 1;
        return;
      }
      if (exprDepth === 0 && ch === "$" && source[i + 1] === "{") {
        exprDepth = 1;
        i += 2;
        continue;
      }
      if (exprDepth > 0) {
        if (ch === "{") exprDepth += 1;
        else if (ch === "}") exprDepth -= 1;
        else if (ch === "'" || ch === '"') {
          skipString(ch);
          continue;
        }
      }
      i += 1;
    }
    throw new Error(`${marketingRoutesPath}: unterminated template literal inside definitions`);
  };

  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) throw new Error(`${marketingRoutesPath}: unterminated block comment inside definitions`);
      i = end + 2;
      continue;
    }
    if (depth === 1 && expectKey) {
      let key;
      if (ch === '"' || ch === "'") {
        key = skipString(ch);
      } else if (/[A-Za-z_$]/u.test(ch)) {
        const start = i;
        i += 1;
        while (i < source.length && /[A-Za-z0-9_$]/u.test(source[i])) i += 1;
        key = source.slice(start, i);
      } else if (ch === "}") {
        depth -= 1;
        i += 1;
        break;
      } else {
        throw new Error(`${marketingRoutesPath}: unexpected token while parsing definition key at offset ${i}`);
      }
      if (!key || seen.has(key)) {
        throw new Error(`${marketingRoutesPath}: empty or duplicate route key "${key}"`);
      }
      seen.add(key);
      keys.push(key);
      expectKey = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      skipString(ch);
      continue;
    }
    if (ch === "`") {
      skipTemplate();
      continue;
    }
    if (ch === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      i += 1;
      continue;
    }
    if (depth === 1 && ch === ",") {
      expectKey = true;
      i += 1;
      continue;
    }
    i += 1;
  }

  if (depth !== 0) {
    throw new Error(`${marketingRoutesPath}: unclosed definitions object`);
  }
  const suffix = source.slice(i);
  if (!/^\s*as\s+const\s+satisfies\s+Record<string,\s*RouteDefinition>\s*;/u.test(suffix)) {
    throw new Error(`${marketingRoutesPath}: definitions must end with "as const satisfies Record<string, RouteDefinition>;"`);
  }
  if (keys.length === 0) {
    throw new Error(`${marketingRoutesPath}: definitions contains zero routes`);
  }
  return keys;
}

/** Extracts inner HTML for every `<ul ...data-commercial-prices...>` balancing nested `<ul>`/`</ul>`. */
function extractBalancedUlRegion(html, attributeName) {
  const markup = html
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "");
  const escapedAttr = attributeName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const openPattern = new RegExp(`<ul\\b(?:[^"'<>]|"[^"]*"|'[^']*')*(?:^|\\s)${escapedAttr}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'<>]+))?(?=[\\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>`, "giu");
  const matches = [...markup.matchAll(openPattern)];
  const errors = [];
  const regions = [];

  if (matches.length === 0) {
    errors.push(`missing <ul ${attributeName}> region`);
    return { regions, errors };
  }
  if (matches.length !== 1) {
    errors.push(`expected exactly 1 <ul ${attributeName}> region, found ${matches.length}`);
  }

  for (const match of matches) {
    const contentStart = match.index + match[0].length;
    const tagPattern = /<\/?ul\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/giu;
    tagPattern.lastIndex = contentStart;
    let depth = 1;
    let closedAt = -1;
    let tagMatch;
    while ((tagMatch = tagPattern.exec(markup)) !== null) {
      if (tagMatch[0].startsWith("</")) {
        depth -= 1;
        if (depth === 0) {
          closedAt = tagMatch.index;
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (closedAt === -1) {
      errors.push(`unclosed <ul ${attributeName}> region`);
    } else {
      regions.push(markup.slice(contentStart, closedAt));
    }
  }

  return { regions, errors };
}

function marketingManifestErrors(files) {
  const raw = files.get("site.webmanifest");
  if (typeof raw !== "string") return ["missing site.webmanifest"];
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    return [`site.webmanifest: invalid JSON (${error.message})`];
  }
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
    return ["site.webmanifest: expected JSON object"];
  }
  if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    return ["site.webmanifest: icons must be a non-empty array"];
  }

  const errors = [];
  for (let index = 0; index < manifest.icons.length; index += 1) {
    const icon = manifest.icons[index];
    const label = `site.webmanifest: icons[${index}]`;
    if (typeof icon !== "object" || icon === null || Array.isArray(icon)) {
      errors.push(`${label} must be an object`);
      continue;
    }

    const src = icon.src;
    let resolved;
    if (typeof src !== "string" || src.length === 0 || src !== src.trim()) {
      errors.push(`${label}.src must be a non-empty string`);
    } else if (/^(?:https?:)?\/\//iu.test(src) || /^[a-z][a-z\d+.-]*:/iu.test(src) || src.includes("\\")) {
      errors.push(`${label}.src must be a same-origin relative path (${src})`);
    } else {
      try {
        resolved = servedFile(files, "site.webmanifest", src);
      } catch {
        resolved = undefined;
      }
      if (resolved === undefined || !files.has(resolved)) {
        errors.push(`${label}.src references missing emitted file (${src})`);
      }
    }

    const sizes = icon.sizes;
    if (typeof sizes !== "string" || sizes.length === 0 || sizes !== sizes.trim()) {
      errors.push(`${label}.sizes must be "any" or space-separated WxH tokens`);
      continue;
    }
    if (sizes.toLowerCase() === "any") continue;

    const tokens = sizes.split(/ +/u);
    const parsedSizes = [];
    let sizesValid = true;
    for (const token of tokens) {
      if (!/^\d+x\d+$/iu.test(token)) {
        sizesValid = false;
        break;
      }
      const [width, height] = token.toLowerCase().split("x", 2).map(Number);
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
        sizesValid = false;
        break;
      }
      parsedSizes.push([width, height]);
    }
    if (!sizesValid || parsedSizes.length === 0) {
      errors.push(`${label}.sizes is malformed (${sizes})`);
      continue;
    }

    if (resolved !== undefined && files.has(resolved)) {
      const dims = pngDimensions(files.get(resolved));
      if (!dims) {
        errors.push(`${label}.src (${resolved}) must be a valid PNG for sizes "${sizes}"`);
      } else if (!parsedSizes.some(([w, h]) => w === dims[0] && h === dims[1])) {
        errors.push(`${label}.sizes "${sizes}" does not match ${resolved} PNG dimensions ${dims[0]}x${dims[1]}`);
      }
    }
  }
  return errors;
}

/** Validates Cloudflare Pages `_headers` CSP, framing, CORP overrides, and pages.dev noindex rules. */
export function marketingHeadersErrors(headersRaw) {
  if (typeof headersRaw !== "string") return ["missing _headers"];
  const errors = [];
  const blocks = parseHeadersBlocks(headersRaw);
  const detaches = parseHeadersDetaches(headersRaw);
  const rootBlock = blocks.get("/*");
  if (!rootBlock) {
    errors.push("_headers: missing /* block");
  } else {
    const csp = rootBlock.get("content-security-policy") ?? "";
    if (csp.includes("'unsafe-inline'") || csp.includes("'unsafe-eval'")) {
      errors.push("_headers: CSP must not include 'unsafe-inline' or 'unsafe-eval'");
    }
    const directives = parseCspDirectives(csp);
    const requiredDirectives = [
      ["default-src", "'none'"],
      ["script-src", "'self'"],
      ["style-src", "'self'"],
      ["img-src", "'self'"],
      ["font-src", "'self'"],
      ["manifest-src", "'self'"],
      ["connect-src", "'none'"],
      ["frame-ancestors", "'none'"],
      ["base-uri", "'none'"],
      ["form-action", "'none'"],
      ["upgrade-insecure-requests", ""],
    ];
    for (const [directive, expectedValue] of requiredDirectives) {
      if (!directives.has(directive) || directives.get(directive) !== expectedValue) {
        errors.push(`_headers: CSP directive ${directive} must equal "${expectedValue}"`);
      }
    }
    if (rootBlock.get("x-frame-options") !== "DENY") {
      errors.push("_headers: /* must set X-Frame-Options: DENY");
    }
    if (rootBlock.get("cross-origin-resource-policy") !== "same-origin") {
      errors.push("_headers: /* must set Cross-Origin-Resource-Policy: same-origin");
    }
    if (rootBlock.has("x-robots-tag")) {
      errors.push("_headers: /* must not set X-Robots-Tag (would deindex production domain)");
    }
  }
  for (const pattern of [
    "/og/*",
    "/favicon.ico",
    "/favicon.svg",
    "/favicon-48.png",
    "/favicon-192.png",
    "/apple-touch-icon.png",
  ]) {
    const block = blocks.get(pattern);
    const detached = detaches.get(pattern);
    if (!detached?.has("cross-origin-resource-policy")) {
      errors.push(`_headers: ${pattern} block must detach Cross-Origin-Resource-Policy (! Cross-Origin-Resource-Policy)`);
    }
    if (!block || block.get("cross-origin-resource-policy") !== "cross-origin") {
      errors.push(`_headers: ${pattern} block must set Cross-Origin-Resource-Policy: cross-origin`);
    }
  }
  for (const pagesPattern of [
    "https://gooddealer-marketing.pages.dev/*",
    "https://:deployment.gooddealer-marketing.pages.dev/*",
  ]) {
    if (blocks.get(pagesPattern)?.get("x-robots-tag") !== "noindex, nofollow") {
      errors.push(`_headers: ${pagesPattern} must set X-Robots-Tag: noindex, nofollow`);
    }
  }
  return errors;
}

/**
 * Validates emitted marketing-web output.
 * `files` maps each emitted path (relative to `dist/`) to UTF-8 text, a `Buffer`, or `null`.
 */
export function marketingOutputErrors(files, options = {}) {
  const surface = options.releaseSurface ?? loadReleaseSurface();
  const fullSite = options.fullSite ?? true;
  const publicOrigin = surface.publicOrigin;
  const metadataOrigins = [publicOrigin];
  const navigableOrigins = surface.stage === "ga" ? [surface.accountOrigin] : [];
  const subresourceOrigins = [];
  const errors = [];

  const htmlEntries = [...files.entries()].filter(([path, content]) => path.endsWith(".html") && typeof content === "string");
  if (htmlEntries.length === 0) {
    errors.push("build output contains no HTML page");
    return errors;
  }

  const indexedPaths = [];
  for (const [file, text] of files) {
    if (typeof text !== "string") continue;
    if (inlineSvg.test(text)) errors.push(`${file}: inline SVG data URL`);

    if (file.endsWith(".html")) {
      const pagePath = servedPathOf(file);
      const is404 = pagePath === "/404";
      const tags = startTags(text);
      const ids = [];
      const symbolIds = new Set();
      const useRefs = [];

      for (const { name, attributes } of tags) {
        const id = attributes.get("id");
        if (id) ids.push(id);
        if (name === "symbol" && id) symbolIds.add(id);
        if (name === "base") errors.push(`${file}: forbidden <base> element`);
        if (name === "iframe" && attributes.has("srcdoc")) errors.push(`${file}: forbidden <iframe srcdoc>`);
        for (const [key, value] of attributes) {
          if (/^on[a-z]/u.test(key)) errors.push(`${file}: inline event handler ${key}`);
          if (key === "style") errors.push(`${file}: inline style attribute forbidden under strict CSP`);
          if (key === "srcset") {
            for (const part of value.split(",")) {
              const ref = part.trim().split(/\s+/u, 1)[0];
              const err = referenceError(files, file, ref, subresourceOrigins, "subresource");
              if (err) errors.push(`${file}: ${err}`);
            }
          }
          if (subresourceUrlAttrs.has(key) && !(name === "use" && key === "xlink:href")) {
            const err = referenceError(files, file, value, subresourceOrigins, "subresource");
            if (err) errors.push(`${file}: ${err}`);
          }
        }
        if (name === "use") {
          const ref = attributes.get("href") ?? attributes.get("xlink:href") ?? "";
          if (!ref.startsWith("#") || ref.length < 2) {
            errors.push(`${file}: SVG <use> must reference a same-document symbol (${ref || "empty"})`);
          } else {
            useRefs.push(ref.slice(1));
          }
        }
        if (svgHrefSubresourceTags.has(name)) {
          const ref = attributes.get("href");
          if (ref !== undefined) {
            const err = referenceError(files, file, ref, subresourceOrigins, "subresource");
            if (err) errors.push(`${file}: ${err}`);
          }
        }
        if (name === "a") {
          const href = attributes.get("href");
          if (href === undefined) {
            errors.push(`${file}: dead link (<a> without href)`);
          } else {
            const err = referenceError(files, file, href, navigableOrigins, "navigable", { allowMailto: true });
            if (err) errors.push(`${file}: ${err}`);
          }
        }
        if (name === "area") {
          const href = attributes.get("href");
          if (href !== undefined) {
            const err = referenceError(files, file, href, navigableOrigins, "navigable");
            if (err) errors.push(`${file}: ${err}`);
          }
        }
        if (name === "link") {
          const rel = (attributes.get("rel") ?? "").toLowerCase();
          const href = attributes.get("href");
          if (href !== undefined) {
            const rels = rel.split(/\s+/u);
            const isMeta = rels.some((r) => metadataLinkRels.has(r));
            const isAtom = (attributes.get("type") ?? "").toLowerCase() === "application/atom+xml";
            const allowed = isMeta && !isAtom ? metadataOrigins : subresourceOrigins;
            const label = isMeta && !isAtom ? "metadata" : "subresource";
            const err = referenceError(files, file, href, allowed, label);
            if (err) errors.push(`${file}: ${err}`);
          }
        }
        if (name === "meta") {
          const prop = (attributes.get("property") ?? "").toLowerCase();
          const mName = (attributes.get("name") ?? "").toLowerCase();
          const httpEquiv = (attributes.get("http-equiv") ?? "").toLowerCase();
          const content = attributes.get("content") ?? "";
          if (httpEquiv === "refresh") errors.push(`${file}: forbidden meta http-equiv="refresh"`);
          if (["og:url", "og:image"].includes(prop) || mName === "twitter:image") {
            const err = referenceError(files, file, content, metadataOrigins, "metadata");
            if (err) errors.push(`${file}: ${err}`);
          }
          if (fullSite && mName === "description" && content.includes("`")) {
            errors.push(`${file}: literal backtick in meta description`);
          }
        }
      }

      const idSet = new Set(ids);
      for (const ref of useRefs) {
        if (!symbolIds.has(ref) && !idSet.has(ref)) {
          errors.push(`${file}: SVG <use> references missing target #${ref}`);
        } else if (fullSite && !symbolIds.has(ref)) {
          errors.push(`${file}: SVG <use> must reference a defined <symbol> (#${ref})`);
        }
      }
      if (fullSite && ![...symbolIds].some((id) => id.startsWith("gd-ic-"))) {
        errors.push(`${file}: missing in-document #gd-ic-* SVG <symbol> sprite`);
      }

      if (styleBlocks(text).length > 0) errors.push(`${file}: inline <style> element forbidden under strict CSP`);

      const jsonLdBlocks = [];
      for (const block of scriptBlocks(text)) {
        if (block.isJsonLd) {
          jsonLdBlocks.push(block.body);
          continue;
        }
        if (!block.hasSrc && block.body.trim().length > 0) {
          errors.push(`${file}: inline executable <script> forbidden under strict CSP`);
        }
        if (domSink.test(block.body)) errors.push(`${file}: DOM HTML sink`);
      }

      if (new Set(ids).size !== ids.length) errors.push(`${file}: duplicate id attribute`);

      if (fullSite) {
        for (const tag of ["h1", "main", "header", "footer"]) {
          const n = count(text, `<${tag}>`) + count(text, `<${tag} `);
          if (n !== 1) errors.push(`${file}: expected 1 <${tag}>, found ${n}`);
        }
        if (!/<h1[^>]*\sid="main-heading"[^>]*\stabindex="-1"/u.test(text)) {
          errors.push(`${file}: missing <h1 id="main-heading" tabindex="-1">`);
        }

        // Catch accidental self-links inside <main> (e.g. a /pricing CTA linking back to /pricing).
        const mainHtml = text.match(/<main\b[^>]*>([\s\S]*?)<\/main>/iu)?.[1] ?? "";
        for (const { name, attributes } of startTags(mainHtml)) {
          if (name !== "a") continue;
          if (attributes.get("aria-current") === "page") continue;
          const href = attributes.get("href") ?? "";
          if (href.startsWith("#") || /^(?:https?:|mailto:|tel:)/iu.test(href)) continue;
          const [target] = href.split(/[?#]/u, 1);
          if (target && servedFile(files, file, target) === file) {
            errors.push(`${file}: self-link inside <main> (${href})`);
          }
        }

        const visible = visibleText(text);
        if (/[!\uFF01]|\p{Extended_Pictographic}/u.test(visible)) {
          errors.push(`${file}: forbidden exclamation mark or emoji in visible text`);
        }
        if (visible.includes("`")) {
          errors.push(`${file}: literal backtick in visible text`);
        }
        if (/\b(?:trial|lifetime|starter|professional|paypal)\b/iu.test(visible)) {
          errors.push(`${file}: banned legacy term in visible text`);
        }
        const visibleLower = visible.toLowerCase();
        for (const [needle, reason] of MARKETING_BANNED_PHRASES) {
          if (visibleLower.includes(needle.toLowerCase())) {
            errors.push(`${file}: found banned phrase "${needle}" (${reason})`);
          }
        }
        if (pagePath.startsWith("/zh/") && !legalZhPaths.has(pagePath) && /[您你]/u.test(visible)) {
          errors.push(`${file}: forbidden second-person pronoun 您/你 on non-legal Chinese page`);
        }
        if (/\/(?:pricing|compare|terms|refund-policy)$/u.test(pagePath)) {
          const allowed = pagePath.endsWith("/pricing") ? pricingAllowedPrices : baseAllowedPrices;
          for (const [price] of visible.matchAll(/\$\d+(?:\.\d+)?/gu)) {
            if (!allowed.has(price)) errors.push(`${file}: unexpected commercial price ${price}`);
          }
        } else if (pagePath === "/" || pagePath === "/zh/") {
          const { regions, errors: regionErrors } = extractBalancedUlRegion(text, "data-commercial-prices");
          for (const regionError of regionErrors) {
            errors.push(`${file}: ${regionError}`);
          }
          for (const region of regions) {
            const regionText = visibleText(region);
            for (const [price] of regionText.matchAll(/\$\d+(?:\.\d+)?/gu)) {
              if (!baseAllowedPrices.has(price)) {
                errors.push(`${file}: unexpected commercial price ${price} inside data-commercial-prices`);
              }
            }
          }
        }
        if (surface.stage === "ga" && /(?:not published yet|尚未发布|\bPre-release\b|预发布|计划首发)/iu.test(visible)) {
          errors.push(`${file}: pre-release placeholder text remains in ga build`);
        }
      }

      if (is404) {
        if (fullSite && !/<meta name="robots" content="noindex, nofollow"/u.test(text)) {
          errors.push(`${file}: 404 page missing noindex, nofollow`);
        }
        if (fullSite && jsonLdBlocks.length > 0) {
          errors.push(`${file}: 404 page must not emit JSON-LD`);
        }
      } else {
        if (fullSite) {
          indexedPaths.push(pagePath);
          const english = pagePath.startsWith("/zh/") ? pagePath.slice(3) : pagePath;
          const chinese = `/zh${english}`;
          const isEn = pagePath === english;
          if (!text.includes(`<html lang="${isEn ? "en" : "zh-Hans"}"`)) errors.push(`${file}: wrong html lang`);
          if (!text.includes(`<link rel="canonical" href="${publicOrigin}${pagePath}">`)) errors.push(`${file}: bad canonical`);
          for (const [lang, target] of [["en", english], ["zh-Hans", chinese], ["x-default", english]]) {
            if (!text.includes(`<link rel="alternate" hreflang="${lang}" href="${publicOrigin}${target}">`)) {
              errors.push(`${file}: missing hreflang ${lang}`);
            }
          }
          const expectedFeed = isEn ? "/feed.xml" : "/zh/feed.xml";
          if (!text.includes(`type="application/atom+xml"`) || !text.includes(`href="${expectedFeed}"`)) {
            errors.push(`${file}: missing Atom feed alternate ${expectedFeed}`);
          }
          if (!/<meta name="twitter:card" content="summary_large_image"/u.test(text)) {
            errors.push(`${file}: missing twitter:card summary_large_image`);
          }
          const reciprocal = isEn ? chinese : english;
          if (!tags.some(({ name, attributes }) => name === "a" && attributes.get("href") === reciprocal)) {
            errors.push(`${file}: missing reciprocal locale link ${reciprocal}`);
          }
        }

        if (fullSite || jsonLdBlocks.length > 0) {
          if (jsonLdBlocks.length !== 1) {
            errors.push(`${file}: expected exactly 1 JSON-LD @graph block, found ${jsonLdBlocks.length}`);
          } else {
            let parsed;
            try {
              parsed = JSON.parse(jsonLdBlocks[0]);
            } catch (error) {
              errors.push(`${file}: invalid JSON-LD (${error.message})`);
            }
            if (parsed) {
              if (parsed["@context"] !== "https://schema.org" || !Array.isArray(parsed["@graph"])) {
                errors.push(`${file}: JSON-LD must be a schema.org @graph document`);
              } else {
                const definedIds = new Set();
                collectNodeIds(parsed["@graph"], definedIds);
                if (!definedIds.has(`${publicOrigin}/#organization`)) {
                  errors.push(`${file}: JSON-LD @graph missing ${publicOrigin}/#organization`);
                }
                const refs = [];
                collectIdRefs(parsed["@graph"], publicOrigin, refs);
                for (const ref of refs) {
                  if (!definedIds.has(ref)) errors.push(`${file}: dangling JSON-LD @id reference ${ref}`);
                }
                if (fullSite && containsBacktick(parsed)) {
                  errors.push(`${file}: literal backtick in JSON-LD`);
                }
              }
            }
          }
        }
      }
    } else if (file.endsWith(".svg")) {
      if (/<script\b/iu.test(text)) errors.push(`${file}: <script> forbidden inside standalone SVG`);
      for (const { attributes } of startTags(text)) {
        for (const [key, value] of attributes) {
          if (key === "style") errors.push(`${file}: inline style attribute forbidden inside SVG`);
          if (/^on[a-z]/u.test(key)) errors.push(`${file}: inline event handler ${key} forbidden inside SVG`);
          if ((key === "href" || key === "xlink:href") && !value.startsWith("#")) {
            const err = referenceError(files, file, value, subresourceOrigins, "subresource");
            if (err) errors.push(`${file}: ${err}`);
          }
        }
      }
    } else if (file.endsWith(".css")) {
      for (const ref of new Set(cssReferences(text))) {
        const err = referenceError(files, file, ref, subresourceOrigins, "subresource");
        if (err) errors.push(`${file}: ${err}`);
      }
    } else if (/\.m?js$/u.test(file)) {
      if (domSink.test(text)) errors.push(`${file}: DOM HTML sink`);
      if (jsUnsafePattern.test(text)) errors.push(`${file}: unsafe dynamic style or code execution pattern`);
      if (protocolRelativeUrlLiteral.test(text)) errors.push(`${file}: protocol-relative external URL literal`);
      for (const [url] of text.matchAll(/(?:https?|wss?):\/\/[^\s"'`\\)<>]+/giu)) {
        if (namespaceUrls.has(url)) continue;
        if (!URL.canParse(url) || !subresourceOrigins.includes(new URL(url).origin)) {
          errors.push(`${file}: undeclared script URL ${url}`);
        }
      }
    }
  }

  if (fullSite) {
    const routeKeys = parseRouteKeysFromSource(options.routesSource ?? readFileSync(resolve(root, marketingRoutesPath), "utf8"));
    const expectedRoutePairs = routeKeys.length * 2;
    const expectedHtmlPages = expectedRoutePairs + 1;
    if (htmlEntries.length !== expectedHtmlPages) {
      errors.push(`expected ${expectedHtmlPages} HTML pages, found ${htmlEntries.length}`);
    }
    for (const path of indexedPaths) {
      const english = path.startsWith("/zh/") ? path.slice(3) : path;
      const chinese = `/zh${english}`;
      if (!indexedPaths.includes(english) || !indexedPaths.includes(chinese)) {
        errors.push(`route exists in one locale only: ${path}`);
      }
    }

    const cssFiles = [...files.keys()].filter((p) => /^_astro\/.+\.css$/u.test(p));
    if (cssFiles.length > 2) errors.push(`expected at most 2 CSS bundles in _astro/, found ${cssFiles.length}: ${cssFiles.join(", ")}`);

    for (const home of ["index.html", "zh/index.html"]) {
      const html = files.get(home);
      if (typeof html !== "string") {
        errors.push(`missing ${home}`);
        continue;
      }
      const buf = Buffer.from(html, "utf8");
      if (buf.length >= HOMEPAGE_MAX_RAW_BYTES) errors.push(`${home}: raw size ${buf.length} exceeds ${HOMEPAGE_MAX_RAW_BYTES}`);
      const gz = gzipSync(buf).length;
      if (gz >= HOMEPAGE_MAX_GZIP_BYTES) errors.push(`${home}: gzip size ${gz} exceeds ${HOMEPAGE_MAX_GZIP_BYTES}`);
    }

    const sitemap = files.get("sitemap.xml");
    if (typeof sitemap !== "string") {
      errors.push("missing sitemap.xml");
    } else {
      const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((m) => {
        if (!hasExactOrigin(m[1], publicOrigin)) {
          errors.push(`sitemap.xml: <loc> outside ${publicOrigin}: ${m[1]}`);
          return "";
        }
        return new URL(m[1]).pathname;
      }).filter(Boolean).sort();
      const expected = [...indexedPaths].sort();
      if (JSON.stringify(locs) !== JSON.stringify(expected)) {
        errors.push(`sitemap.xml <loc> mismatch (got ${locs.length}, expected ${expected.length})`);
      }
      if (count(sitemap, "<xhtml:link ") !== expectedRoutePairs * 3) {
        errors.push(`sitemap.xml expected ${expectedRoutePairs * 3} xhtml:link entries, found ${count(sitemap, "<xhtml:link ")}`);
      }
      if (count(sitemap, "<lastmod>") !== expectedRoutePairs) {
        errors.push(`sitemap.xml expected ${expectedRoutePairs} <lastmod> entries, found ${count(sitemap, "<lastmod>")}`);
      }
    }

    const robots = files.get("robots.txt");
    if (typeof robots !== "string" || !new RegExp(`^Sitemap: ${publicOrigin.replaceAll(".", "\\.")}/sitemap\\.xml$`, "mu").test(robots)) {
      errors.push("robots.txt missing expected Sitemap directive");
    }

    for (const [feedFile, expectedLang] of [["feed.xml", "en"], ["zh/feed.xml", "zh-Hans"]]) {
      const feed = files.get(feedFile);
      const expectedRoot = `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${expectedLang}">`;
      if (typeof feed !== "string" || !feed.includes(expectedRoot)) {
        errors.push(`${feedFile}: missing or invalid Atom 1.0 feed root (${expectedRoot})`);
        continue;
      }
      for (const [, href] of feed.matchAll(/<link\b[^>]*\bhref="([^"]+)"/gu)) {
        if (!hasExactOrigin(href, publicOrigin)) {
          errors.push(`${feedFile}: link outside ${publicOrigin}: ${href}`);
          continue;
        }
        const parsed = new URL(href);
        if (parsed.hash && parsed.hash.length > 1) {
          const target = servedFile(files, feedFile, parsed.pathname);
          const targetHtml = target ? files.get(target) : undefined;
          let fragment = parsed.hash.slice(1);
          try {
            fragment = decodeURIComponent(fragment);
          } catch {
            errors.push(`${feedFile}: malformed Atom link fragment ${href}`);
            continue;
          }
          if (typeof targetHtml !== "string" || !target.endsWith(".html") || !pageAnchors(targetHtml).has(fragment)) {
            errors.push(`${feedFile}: dangling Atom link fragment ${href}`);
          }
        }
      }
      const entries = [...feed.matchAll(/<entry>([\s\S]*?)<\/entry>/gu)];
      if (entries.length === 0) errors.push(`${feedFile}: feed contains zero entries`);
      for (const [, body] of entries) {
        if (!/<published>[^<]+<\/published>/u.test(body)) {
          errors.push(`${feedFile}: feed <entry> missing <published>`);
        }
      }
    }

    errors.push(...marketingHeadersErrors(files.get("_headers")));
    errors.push(...marketingManifestErrors(files));

    if (files.has("icons.svg")) {
      errors.push("icons.svg: external sprite must be absent (use in-document <symbol> sprite in Layout.astro)");
    }

    for (const family of ogFamilies) {
      for (const locale of ["en", "zh"]) {
        const path = `og/og-${family}-${locale}.png`;
        const dims = pngDimensions(files.get(path));
        if (!dims || dims[0] !== 1200 || dims[1] !== 630) {
          errors.push(`${path}: expected 1200x630 PNG, got ${dims ? `${dims[0]}x${dims[1]}` : "missing/invalid"}`);
        }
      }
    }
    const logoDims = pngDimensions(files.get("og/logo-512.png"));
    if (!logoDims || logoDims[0] !== 512 || logoDims[1] !== 512) {
      errors.push(`og/logo-512.png: expected 512x512 PNG, got ${logoDims ? `${logoDims[0]}x${logoDims[1]}` : "missing/invalid"}`);
    }
    for (const [iconPath, expectedSize] of [
      ["favicon-48.png", 48],
      ["favicon-192.png", 192],
      ["apple-touch-icon.png", 180],
    ]) {
      const dims = pngDimensions(files.get(iconPath));
      if (!dims || dims[0] !== expectedSize || dims[1] !== expectedSize) {
        errors.push(`${iconPath}: expected ${expectedSize}x${expectedSize} PNG, got ${dims ? `${dims[0]}x${dims[1]}` : "missing/invalid"}`);
      }
    }
    const faviconIco = files.get("favicon.ico");
    if (
      !Buffer.isBuffer(faviconIco)
      || faviconIco.length < 22
      || faviconIco.readUInt16LE(0) !== 0
      || faviconIco.readUInt16LE(2) !== 1
      || faviconIco.readUInt16LE(4) < 1
    ) {
      errors.push("favicon.ico: expected valid non-empty ICO file");
    }
    const faviconSvg = files.get("favicon.svg");
    if (typeof faviconSvg !== "string" || !faviconSvg.includes("<svg")) {
      errors.push("favicon.svg: missing or invalid SVG file");
    }
  }

  return errors;
}

/** Validates marketing-web source files (`files` maps paths relative to `apps/marketing-web/src`). */
export function marketingSourceErrors(files) {
  const errors = [];
  for (const [file, text] of files) {
    if (typeof text !== "string") continue;
    if (domSink.test(text)) errors.push(`${file}: DOM HTML sink`);
    if (inlineSvg.test(text)) errors.push(`${file}: inline SVG data URL`);
    if (/\bset:html\b/u.test(text) && file !== "layouts/Layout.astro") {
      errors.push(`${file}: raw HTML directive set:html outside layouts/Layout.astro`);
    }
  }
  return errors;
}

export const readMarketingSource = () => readTree(resolve(root, marketingSourceRoot));

export function readMarketingOutput() {
  const directory = resolve(root, marketingOutputRoot);
  if (!existsSync(directory)) {
    throw new Error(`${marketingOutputRoot} is missing; build @gooddealer/marketing-web first`);
  }
  return readTree(directory, { includeBinary: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = readMarketingOutput();
  const sourceErrors = marketingSourceErrors(readMarketingSource());
  const outputErrors = marketingOutputErrors(files);
  const errors = [...sourceErrors, ...outputErrors];
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`Marketing output policy passed for ${files.size} emitted files.`);
  }
}
