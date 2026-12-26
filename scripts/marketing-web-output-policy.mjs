import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Policy for the marketing site itself: what its source may contain and what its build may emit.
 * Run as a script it checks `apps/marketing-web/dist`, so the workflow calls it after each build.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
export const marketingSourceRoot = "apps/marketing-web/src";
export const marketingOutputRoot = "apps/marketing-web/dist";

/** The site is self-contained. Add an origin here only together with its approved destination. */
export const MARKETING_ALLOWED_EXTERNAL_ORIGINS = Object.freeze([]);

/** XML namespaces are identifiers, never requested. */
const namespaceUrls = new Set(["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink"]);
const textExtensions = new Set([".html", ".css", ".js", ".mjs", ".svg", ".xml", ".txt", ".webmanifest"]);
const domSink = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write(?:ln)?)\b/u;
const inlineSvg = /data:\s*image\/svg/iu;
const urlAttributes = new Set(["href", "src", "poster", "action", "formaction", "data", "xlink:href"]);

const slash = (path) => path.split(sep).join("/");

function readTree(directory) {
  const files = new Map();
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = resolve(entry.parentPath, entry.name);
    files.set(slash(relative(directory, path)), textExtensions.has(extname(path)) || /\.(?:astro|ts)$/u.test(path)
      ? readFileSync(path, "utf8")
      : null);
  }
  return files;
}

/** Start tags with their attributes; comments and script/style bodies are not markup. */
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

function inlineBodies(html, tag) {
  return [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}\\s*>`, "giu"))]
    .filter(([, attributes]) => !/application\/ld\+json/iu.test(attributes))
    .map(([, , body]) => body);
}

function cssReferences(css) {
  return [
    ...[...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/giu)].map((match) => match[1] ?? match[2] ?? match[3]),
    ...[...css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/giu)].map((match) => match[1] ?? match[2]),
  ];
}

const pageAnchors = (html) => new Set(startTags(html).map(({ attributes }) => attributes.get("id")).filter(Boolean));

/** Returns the emitted file a site-relative path is served from, following directory indexes. */
function servedFile(files, fromFile, path) {
  const target = decodeURI(new URL(path, `https://site.invalid/${fromFile}`).pathname).slice(1);
  return [target, `${target}index.html`, `${target}/index.html`].find((candidate) => files.has(candidate));
}

function referenceError(files, fromFile, reference, allowedOrigins) {
  if (/^(?:https?:)?\/\//iu.test(reference)) {
    const { origin } = new URL(reference, "https://site.invalid");
    return allowedOrigins.includes(origin) ? undefined : `undeclared external origin ${origin}`;
  }
  if (/^(?:mailto|tel):/iu.test(reference)) return undefined;
  if (/^[a-z][a-z\d+.-]*:/iu.test(reference)) return `forbidden URL scheme ${reference.slice(0, 40)}`;
  if (reference === "" || reference === "#") return "dead link";
  const [path, fragment] = reference.split("#", 2);
  const target = path === "" ? fromFile : servedFile(files, fromFile, path.split("?", 1)[0]);
  if (target === undefined) return `missing local target ${reference}`;
  if (fragment && !pageAnchors(files.get(target) ?? "").has(fragment)) return `missing anchor ${reference}`;
  return undefined;
}

/** `files` maps each emitted path to its text, or to null for binary files. */
export function marketingOutputErrors(files, allowedOrigins = MARKETING_ALLOWED_EXTERNAL_ORIGINS) {
  const errors = [];
  if (![...files.keys()].some((path) => path.endsWith(".html"))) errors.push("build output contains no HTML page");
  for (const [file, text] of files) {
    if (text === null) continue;
    const references = [];
    const scripts = [];
    if (inlineSvg.test(text)) errors.push(`${file}: inline SVG data URL`);
    if (file.endsWith(".html")) {
      for (const { name, attributes } of startTags(text)) {
        for (const [key, value] of attributes) {
          if (/^on[a-z]/u.test(key)) errors.push(`${file}: inline event handler ${key}`);
          if (urlAttributes.has(key)) references.push(value);
          if (key === "srcset") references.push(...value.split(",").map((part) => part.trim().split(/\s+/u, 1)[0]));
          if (key === "style") references.push(...cssReferences(value));
        }
        if (name === "a" && !attributes.has("href")) references.push("");
      }
      for (const css of inlineBodies(text, "style")) references.push(...cssReferences(css));
      scripts.push(...inlineBodies(text, "script"));
    } else if (file.endsWith(".css")) {
      references.push(...cssReferences(text));
    } else if (/\.m?js$/u.test(file)) {
      scripts.push(text);
    }
    for (const reference of new Set(references)) {
      const error = referenceError(files, file, reference, allowedOrigins);
      if (error) errors.push(`${file}: ${error}`);
    }
    for (const script of scripts) {
      if (domSink.test(script)) errors.push(`${file}: DOM HTML sink`);
      for (const [url] of script.matchAll(/(?:https?|wss?):\/\/[^\s"'`\\)<>]+/giu)) {
        if (namespaceUrls.has(url)) continue;
        if (!URL.canParse(url) || !allowedOrigins.includes(new URL(url).origin)) errors.push(`${file}: undeclared script URL ${url}`);
      }
    }
  }
  return errors;
}

/** `files` maps each source path to its text. */
export function marketingSourceErrors(files) {
  const errors = [];
  for (const [file, text] of files) {
    if (text === null) continue;
    if (domSink.test(text)) errors.push(`${file}: DOM HTML sink`);
    if (inlineSvg.test(text)) errors.push(`${file}: inline SVG data URL`);
    // The layout serializes static JSON-LD; nothing else may bypass Astro's escaping.
    if (/\bset:html\b/u.test(text) && file !== "layouts/Layout.astro") errors.push(`${file}: raw HTML directive`);
  }
  return errors;
}

export const readMarketingSource = () => readTree(resolve(root, marketingSourceRoot));

export function readMarketingOutput() {
  const directory = resolve(root, marketingOutputRoot);
  if (!existsSync(directory)) throw new Error(`${marketingOutputRoot} is missing; build @gooddealer/marketing-web first`);
  return readTree(directory);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = readMarketingOutput();
  const errors = marketingOutputErrors(files);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`Marketing output policy passed for ${files.size} emitted files.`);
  }
}
