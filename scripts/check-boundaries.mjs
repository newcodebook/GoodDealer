import { readFileSync, readdirSync } from "node:fs";
import { extname, relative, resolve } from "node:path";

import {
  cloudEntrypointSourceErrors,
  importBoundaryErrors,
} from "./boundary-policy.mjs";
import { cloudPersistenceBoundaryErrors } from "./cloud-persistence-policy.mjs";
import {
  repositoryTopologyImportErrors,
} from "./repository-topology-policy.mjs";
import { tauriCommandPolicyErrors } from "./tauri-command-policy.mjs";
import { repositoryUnsafeCodeBoundaryErrors } from "./unsafe-boundary-policy.mjs";

const root = resolve(import.meta.dirname, "..");
const sourceExtensions = new Set([".ts", ".tsx", ".mts", ".cts", ".astro", ".css", ".html"]);

/** Git-ignored build, cache, and nested worktree directories excluded from source boundary scans. */
export const BOUNDARY_SKIPPED_DIRECTORIES = Object.freeze([
  ".artifacts",
  ".claude",
  ".git",
  ".pnpm-store",
  ".ref",
  ".specability",
  "dist",
  "dist-visual",
  "node_modules",
  "target",
]);
const skippedDirectorySet = new Set(BOUNDARY_SKIPPED_DIRECTORIES);

export function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (skippedDirectorySet.has(entry.name)) return [];
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function preserveLineWhitespace(text) {
  return text.replace(/[^\r\n]/gu, " ");
}

function shouldSkipAssetSpecifier(raw) {
  // Never skip protocol-relative //host/... references.
  return !raw || raw.startsWith("#") || /^(?:data:|https?:|mailto:|tel:)/iu.test(raw);
}

function normalizeSpecifier(specifier) {
  if (specifier.startsWith("//") || specifier.includes("\\")) return specifier;
  return specifier.split(/[?#]/u, 1)[0];
}

function stripScriptComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, preserveLineWhitespace).replace(/^\s*\/\/.*$/gmu, "");
}

function cssImportsOf(source) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, preserveLineWhitespace);
  const imports = [];
  for (const match of withoutComments.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?/gu)) {
    const raw = match[1].trim();
    if (!shouldSkipAssetSpecifier(raw)) imports.push(normalizeSpecifier(raw));
  }
  for (const match of withoutComments.matchAll(/\burl\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/giu)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!shouldSkipAssetSpecifier(raw)) imports.push(normalizeSpecifier(raw));
  }
  return imports;
}

function htmlAttributeImportsOf(source) {
  const imports = [];
  for (const match of source.matchAll(/<(link|script|img|source)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/giu)) {
    const attrName = match[1].toLowerCase() === "link" ? "href" : "src";
    const pattern = new RegExp(
      `(?<![A-Za-z0-9_-])${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
      "giu",
    );
    for (const attr of match[2].matchAll(pattern)) {
      const raw = (attr[1] ?? attr[2] ?? attr[3] ?? "").trim();
      if (!shouldSkipAssetSpecifier(raw)) imports.push(normalizeSpecifier(raw));
    }
  }
  return imports;
}

function scriptImportsOf(chunk) {
  const imports = [];
  const cleaned = stripScriptComments(chunk);
  const patterns = [
    /(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']/gu,
    /import\(\s*["']([^"']+)["']\s*\)/gu,
    /import\s*\.\s*meta\s*\.\s*resolve\(\s*["']([^"']+)["']/gu,
  ];
  for (const pattern of patterns) {
    for (const match of cleaned.matchAll(pattern)) imports.push(normalizeSpecifier(match[1]));
  }
  return imports;
}

function scanMarkupForImports(source, localPath) {
  const imports = [];
  const templateChunks = [];
  let cursor = 0;

  while (cursor < source.length) {
    const nextComment = source.indexOf("<!--", cursor);
    const tail = source.slice(cursor);
    const scriptMatch = /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/iu.exec(tail);
    const styleMatch = /<style\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/iu.exec(tail);
    const nextScript = scriptMatch ? cursor + scriptMatch.index : -1;
    const nextStyle = styleMatch ? cursor + styleMatch.index : -1;
    const candidates = [
      nextComment >= 0 ? { kind: "comment", index: nextComment } : null,
      nextScript >= 0 ? { kind: "script", index: nextScript, match: scriptMatch } : null,
      nextStyle >= 0 ? { kind: "style", index: nextStyle, match: styleMatch } : null,
    ].filter(Boolean);
    if (candidates.length === 0) {
      templateChunks.push(source.slice(cursor));
      break;
    }
    candidates.sort((left, right) => left.index - right.index);
    const earliest = candidates[0];
    templateChunks.push(source.slice(cursor, earliest.index));
    if (earliest.kind === "comment") {
      const close = source.indexOf("-->", earliest.index + 4);
      const end = close === -1 ? source.length : close + 3;
      templateChunks.push(preserveLineWhitespace(source.slice(earliest.index, end)));
      cursor = end;
      continue;
    }
    const openTag = earliest.match[0];
    const rawAttrs = earliest.match[1];
    const openEnd = earliest.index + openTag.length;
    if (earliest.kind === "script") {
      imports.push(...htmlAttributeImportsOf(`<script ${rawAttrs}>`));
      if (openTag.endsWith("/>")) {
        templateChunks.push(preserveLineWhitespace(openTag));
        cursor = openEnd;
        continue;
      }
      const closeMatch = /<\/script\s*>/iu.exec(source.slice(openEnd));
      const bodyEnd = closeMatch ? openEnd + closeMatch.index : source.length;
      const blockEnd = closeMatch ? bodyEnd + closeMatch[0].length : source.length;
      imports.push(...scriptImportsOf(source.slice(openEnd, bodyEnd)));
      templateChunks.push(preserveLineWhitespace(source.slice(earliest.index, blockEnd)));
      cursor = blockEnd;
      continue;
    }
    if (openTag.endsWith("/>")) {
      templateChunks.push(preserveLineWhitespace(openTag));
      cursor = openEnd;
      continue;
    }
    const closeMatch = /<\/style\s*>/iu.exec(source.slice(openEnd));
    const bodyEnd = closeMatch ? openEnd + closeMatch.index : source.length;
    const blockEnd = closeMatch ? bodyEnd + closeMatch[0].length : source.length;
    imports.push(...cssImportsOf(source.slice(openEnd, bodyEnd)));
    templateChunks.push(preserveLineWhitespace(source.slice(earliest.index, blockEnd)));
    cursor = blockEnd;
  }

  const templateText = templateChunks.join("");
  imports.push(...htmlAttributeImportsOf(templateText));
  if (extname(localPath) === ".astro") {
    let pos = 0;
    while (pos < templateText.length) {
      if (templateText[pos] !== "{") {
        pos += 1;
        continue;
      }
      const start = pos + 1;
      let depth = 1;
      pos = start;
      while (pos < templateText.length && depth > 0) {
        const ch = templateText[pos];
        if (ch === "'" || ch === '"' || ch === "`") {
          const quote = ch;
          pos += 1;
          while (pos < templateText.length) {
            if (templateText[pos] === "\\") {
              pos += 2;
              continue;
            }
            if (templateText[pos] === quote) {
              pos += 1;
              break;
            }
            pos += 1;
          }
          continue;
        }
        if (ch === "{") depth += 1;
        else if (ch === "}") depth -= 1;
        pos += 1;
      }
      const end = depth === 0 ? pos - 1 : templateText.length;
      imports.push(...scriptImportsOf(templateText.slice(start, end)));
    }
  }
  return imports;
}

function importsOf(rawSource, extension, localPath, errors) {
  if (extension === ".css") return cssImportsOf(rawSource);
  if (extension === ".html") return scanMarkupForImports(rawSource, localPath);
  if (extension === ".astro") {
    const imports = [];
    let markupSource = rawSource;
    if (/^---(?:\r?\n|$)/u.test(rawSource)) {
      const closed = rawSource.match(/^---(?:\r?\n([\s\S]*?)\r?\n|\r?\n)---(?:\r?\n|$)/u);
      if (!closed) {
        errors.push(`${localPath}: unclosed Astro frontmatter`);
        return imports;
      }
      if (closed[1]) imports.push(...scriptImportsOf(closed[1]));
      markupSource = rawSource.slice(closed[0].length);
    }
    imports.push(...scanMarkupForImports(markupSource, localPath));
    return imports;
  }
  return scriptImportsOf(rawSource);
}

function withoutComments(source, extension) {
  if (extension === ".html") {
    return source.replace(/<!--[\s\S]*?-->/gu, preserveLineWhitespace);
  }
  if (extension === ".astro") {
    return source;
  }
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//gu, preserveLineWhitespace);
  return extension === ".css" ? noBlocks : noBlocks.replace(/^\s*\/\/.*$/gmu, "");
}

function main() {
  const errors = [...repositoryTopologyImportErrors()];

  for (const file of walk(root).filter((path) => sourceExtensions.has(extname(path)))) {
    const extension = extname(file);
    const localPath = relative(root, file).replaceAll("\\", "/");
    const rawSource = readFileSync(file, "utf8");
    const source = withoutComments(rawSource, extension);
    if (extension !== ".css" && extension !== ".html") {
      errors.push(
        ...cloudEntrypointSourceErrors(localPath, source).map((error) => `${localPath}: ${error}`),
        ...cloudPersistenceBoundaryErrors(localPath, source).map((error) => `${localPath}: ${error}`),
      );
    }
    const imports = importsOf(rawSource, extension, localPath, errors);
    for (const specifier of imports) {
      errors.push(...importBoundaryErrors(localPath, specifier).map((error) => `${localPath}: ${error}`));
    }
  }

  errors.push(
    ...tauriCommandPolicyErrors({ root }).map((error) => `Tauri command policy: ${error}`),
  );

  errors.push(...repositoryUnsafeCodeBoundaryErrors(root));

  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }

  console.log("import, dependency, and unsafe-code boundary checks passed");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main();
}
