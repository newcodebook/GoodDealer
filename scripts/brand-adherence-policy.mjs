import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot = fileURLToPath(new URL("..", import.meta.url));

/** Presentation roots that must render through the shared brand tokens. */
export const brandPresentationRoots = Object.freeze([
  "packages/ui/src",
  "apps/desktop/src",
  "apps/desktop/visual-fixtures",
  "apps/marketing-web/src",
  "apps/account-web/src",
  "apps/account-web/visual-fixtures",
  "apps/admin-web/src",
  "apps/admin-web/visual-fixtures",
]);

/** The token layer is the only place allowed to spell concrete colors and font families. */
const tokenRoot = "packages/ui/src/tokens/";
const scannedExtensions = /\.(?:css|ts|tsx|astro)$/u;
const skippedSegments = new Set(["node_modules", "dist", "screenshots"]);

const remoteAssetHost = /\b(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|(?:api|cdn)\.fontshare\.com|unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)/u;
const remoteCssReference = /(?:@import\s+(?:url\()?|url\()\s*["']?(?:https?:)?\/\//u;
const hexColor = /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/iu;
const quotedHexColor = /["'`][^"'`\n]*(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/iu;
const nativeDialog = /(?:^|[^.\w$])(?:window\.)?(?:alert|confirm|prompt)\s*\(|\bwindow\.(?:alert|confirm|prompt)\b/u;
const cssFontFamily = /font-family\s*:(?!\s*(?:var\(--font-|inherit\b))/u;
const jsxFontFamily = /fontFamily\s*:(?!\s*["'`]?var\(--font-)/u;
const localeLiteral = /["'`](?:en-US|zh-CN)["'`]/u;

const typographyTokens = `${tokenRoot}typography.css`;
const referenceTokenRoot = "brand/tokens";
/** The design tool's index repeats every reference token with its value. */
const referenceManifest = "brand/_ds_manifest.json";
/** The sign-in result page is served by the Host before any stylesheet exists, so it spells its colors. */
const inlineColorCopy = "apps/desktop/src-tauri/src/oauth_loopback.rs";

const extensionOf = (path) => path.slice(path.lastIndexOf(".") + 1);

function stripComments(source, extension) {
  const withoutBlocks = source.replace(/\/\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, " "));
  if (extension === "css") return withoutBlocks;
  return withoutBlocks.replace(/^\s*\/\/.*$/gmu, "");
}

function* presentationFiles(root, directory) {
  let entries;
  try {
    entries = readdirSync(join(root, directory), { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!skippedSegments.has(entry.name)) yield* presentationFiles(root, path);
    } else if (entry.isFile() && scannedExtensions.test(entry.name) && !/\.test\.[a-z]+$/u.test(entry.name)) {
      yield path;
    }
  }
}

/** Returns one error per violated rule and file; source text is never echoed into the error. */
export function brandAdherenceSourceErrors(path, source) {
  const extension = extensionOf(path);
  const text = stripComments(source, extension);
  const isToken = path.startsWith(tokenRoot);
  const isScript = extension === "ts" || extension === "tsx";
  const errors = [];
  const report = (rule) => errors.push(`${path}: ${rule}`);

  if (remoteAssetHost.test(text) || ((extension === "css" || extension === "astro") && remoteCssReference.test(text))) {
    report("loads a remote font, stylesheet, or CDN asset; bundle it instead");
  }
  if (!isToken && (isScript ? quotedHexColor.test(text) : hexColor.test(text))) {
    report("spells a raw hex color; use a brand color token via var()");
  }
  if (!isToken && (cssFontFamily.test(text) || jsxFontFamily.test(text))) {
    report("declares a font family outside the --font-* tokens");
  }
  if (isScript && nativeDialog.test(text)) {
    report("uses a native alert/confirm/prompt dialog; use the brand Dialog and risk confirmation");
  }
  if (isScript && path.startsWith("apps/desktop/src/") && localeLiteral.test(text)) {
    report("hard-codes a locale; resolve it from @gooddealer/i18n");
  }
  return errors;
}

/** Custom properties a stylesheet declares, by name; a later declaration of the same name wins. */
function declaredTokens(source) {
  return new Map([...stripComments(source, "css").matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/gu)]
    .map(([, name, value]) => [name, value.trim()]));
}

/**
 * Font sizes a file sets outside the type scale, one entry per use. `typography` is the token file that
 * defines the scale. The website sizes type with its own `--mk-fs-*` scale, which its tests guard.
 */
export function offScaleFontSizes(path, source, typography) {
  const scale = new Map([...declaredTokens(typography)].filter(([name]) => name.startsWith("--text-")));
  const sizes = new Set(scale.values());
  const text = stripComments(source, extensionOf(path));
  const isTypeSize = (value) => sizes.has(value) || value === "inherit" || value === "100%"
    || [...value.matchAll(/var\((--[\w-]+)/gu)].some(([, name]) => scale.has(name) || name.startsWith("--mk-fs-"));
  const used = [
    ...[...text.matchAll(/(?<![\w-])font-size\s*:\s*([^;}"'`]+)/gu)].map(([, value]) => value.trim()),
    ...[...text.matchAll(/(?<![\w-])font\s*:[^;}/"'`]*?(\d+(?:\.\d+)?px)/gu)].map(([, value]) => value),
    ...[...text.matchAll(/\bfontSize\s*:\s*["'`]?(\d+(?:\.\d+)?)(?:px)?/gu)].map(([, value]) => `${value}px`),
    // These components take their type size as a number.
    ...[...text.matchAll(/<(?:Money|DiffValue)\b[^>]*?\bsize=\{(\d+(?:\.\d+)?)\}/gu)].map(([, value]) => `${value}px`),
  ];
  return used.filter((value) => !isTypeSize(value)).sort();
}

/**
 * The widths, in pixels, at which a layout may change; CSS cannot read them from a custom property.
 * `max-width` takes the step itself and `min-width` the pixel after it, so two rules never both apply.
 * The widths at which a `Table` drops columns are not steps: each follows from that table's columns.
 */
export const layoutBreakpoints = Object.freeze([420, 640, 760, 960, 1080, 1180]);

/** Width conditions of media and container queries, in styles, markup and scripts, that are not a step. */
export function offStepBreakpoints(path, source) {
  const text = stripComments(source, extensionOf(path));
  const conditions = [
    ...[...text.matchAll(/@(?:media|container|custom-media)\b([^{;]*)/gu)].map(([, condition]) => condition),
    ...[...text.matchAll(/["'`]([^"'`\n]*\((?:min|max)-width\s*:[^"'`\n]*)["'`]/gu)].map(([, condition]) => condition),
  ];
  return conditions.flatMap((condition) => [
    ...[...condition.matchAll(/\b(min|max)-width\s*:\s*([\d.]+)([a-z]*)/gu)]
      .filter(([, bound, value, unit]) => unit !== "px" || !layoutBreakpoints.includes(bound === "min" ? value - 1 : Number(value)))
      .map(([match]) => match.replace(/\s+/gu, "")),
    // Range syntax says the same thing a second way; one spelling keeps the steps searchable.
    ...[...condition.matchAll(/\b(?:width|inline-size)\s*[<>]=?\s*[\w.]+|[\w.]+\s*[<>]=?\s*(?:width|inline-size)\b/gu)].map(([match]) => match),
  ]).sort();
}

/**
 * Tokens that nothing renders. A token counts as used when a component, an application or a rule in the
 * token layer refers to it, directly or through another used token.
 */
export function unusedTokens(tokenSources, consumerSources) {
  const declared = new Map(tokenSources.flatMap((source) => [...declaredTokens(source)]));
  const names = (text) => text.match(/(?<![\w-])--[a-z][\w-]*(?![\w-])(?!\s*:)/giu) ?? [];
  const used = new Set([
    ...tokenSources.flatMap((source) => names(stripComments(source, "css").replace(/--[\w-]+\s*:\s*[^;}]+/gu, ""))),
    ...consumerSources.flatMap(names),
  ]);
  for (const name of used) {
    for (const next of names(declared.get(name) ?? "")) used.add(next);
  }
  return [...declared.keys()].filter((name) => !used.has(name)).sort();
}

/**
 * A value without its spelling: spacing, the zeros around a decimal and the case of a hex color mean
 * nothing. The reference pages load the static web font; production bundles the variable build of the same face.
 */
const comparableValue = (value) => value
  .replace(/\s+/gu, " ").replace(/\s*([(),])\s*/gu, "$1").replace(/(?<![\w.])\d*\.\d+/gu, (number) => String(Number(number)))
  .replace(/#[0-9a-f]+/giu, (color) => color.toLowerCase())
  .replace('"JetBrains Mono Variable"', '"JetBrains Mono"');

/** Names present on both sides whose values differ. Names on one side only are allowed. */
export function driftedTokens(production, copy) {
  return [...copy]
    .filter(([name, value]) => production.has(name) && comparableValue(production.get(name)) !== comparableValue(value))
    .map(([name]) => name)
    .sort();
}

/** Hex colors a file spells that are not the value of any production token. */
export function foreignColors(production, source) {
  const known = new Set([...production.values()].map((value) => value.toLowerCase()));
  return [...new Set(source.match(/#[0-9a-f]{6}(?![\w-])/giu) ?? [])].filter((color) => !known.has(color.toLowerCase())).sort();
}

export function brandAdherenceErrors({ root = defaultRoot } = {}) {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const files = brandPresentationRoots.flatMap((directory) => [...presentationFiles(root, directory)])
    .map((path) => ({ path, source: read(path) }));
  const errors = files.flatMap(({ path, source }) => brandAdherenceSourceErrors(path, source));

  const isToken = ({ path }) => path.startsWith(tokenRoot);
  const tokenSources = files.filter(isToken).map(({ source }) => source);
  const consumers = files.filter((file) => !isToken(file));
  const production = new Map(tokenSources.flatMap((source) => [...declaredTokens(source)]));

  const typography = read(typographyTokens);
  for (const { path, source } of consumers) {
    for (const size of offScaleFontSizes(path, source, typography)) {
      errors.push(`${path}: sets type at ${size}, which is not a --text-* size`);
    }
    for (const condition of offStepBreakpoints(path, source)) {
      errors.push(`${path}: changes layout at ${condition}, which is not one of ${layoutBreakpoints.join(", ")}`);
    }
  }

  const consumerSources = consumers.map(({ path, source }) => stripComments(source, extensionOf(path)));
  for (const name of unusedTokens(tokenSources, consumerSources)) {
    errors.push(`${tokenRoot}: ${name} is used nowhere; remove it`);
  }

  const reference = readdirSync(join(root, referenceTokenRoot)).filter((name) => name.endsWith(".css"))
    .map((name) => `${referenceTokenRoot}/${name}`);
  const copies = [
    ...reference.map((path) => [path, declaredTokens(read(path))]),
    [referenceManifest, new Map(JSON.parse(read(referenceManifest)).tokens.map(({ name, value }) => [name, value]))],
  ];
  for (const [path, copy] of copies) {
    for (const name of driftedTokens(production, copy)) {
      errors.push(`${path}: ${name} differs from ${tokenRoot}, the production source of truth`);
    }
  }
  for (const color of foreignColors(production, read(inlineColorCopy))) {
    errors.push(`${inlineColorCopy}: ${color} is not the value of any token in ${tokenRoot}`);
  }
  return errors;
}
