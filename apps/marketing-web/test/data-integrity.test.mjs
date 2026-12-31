import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const appRoot = resolve(import.meta.dirname, "..");
const read = (path) => readFileSync(resolve(appRoot, path), "utf8");

test("release-surface.json satisfies strict pre-release/ga discriminated contract", () => {
  const surface = JSON.parse(read("src/release-surface.json"));
  const expectedKeys = [
    "stage",
    "publicOrigin",
    "accountOrigin",
    "checkoutOpen",
    "installersPublished",
    "sellerDisclosed",
  ];
  assert.deepEqual(Object.keys(surface).sort(), [...expectedKeys].sort());
  assert.ok(surface.stage === "pre-release" || surface.stage === "ga");
  const parsed = new URL(surface.publicOrigin);
  assert.equal(parsed.protocol, "https:");
  assert.equal(parsed.origin, surface.publicOrigin);
  if (surface.stage === "pre-release") {
    assert.equal(surface.accountOrigin, null);
    assert.equal(surface.checkoutOpen, false);
    assert.equal(surface.installersPublished, false);
    assert.equal(surface.sellerDisclosed, false);
  } else {
    const accountParsed = new URL(surface.accountOrigin);
    assert.equal(accountParsed.protocol, "https:");
    assert.equal(accountParsed.origin, surface.accountOrigin);
    assert.equal(surface.checkoutOpen, true);
    assert.equal(surface.installersPublished, true);
    assert.equal(surface.sellerDisclosed, true);
  }
});

test("in-document prefixed SVG icon sprite replaces external public/icons.svg", () => {
  assert.equal(existsSync(resolve(appRoot, "public/icons.svg")), false, "public/icons.svg must be removed");
  const sprite = read("src/components/ui/IconSprite.astro");
  assert.match(sprite, /import \{ iconPaths \} from "\.\/icon-paths"/u);
  assert.match(sprite, /<symbol id=\{`gd-ic-\$\{name\}`\} viewBox="0 0 24 24">/u);
  const layout = read("src/layouts/Layout.astro");
  assert.match(layout, /<IconSprite \/>/u);
  const icon = read("src/components/ui/Icon.astro");
  assert.match(icon, /<use href=\{`#gd-ic-\$\{name\}`\} \/>/u);
});

test("routes.ts defines 43 unique routes with valid lastmod, ogFamily, and icon names", () => {
  const routesSrc = read("src/data/routes.ts");
  const legalSrc = read("src/data/content/legal.ts");
  const typesSrc = read("src/data/types.ts");
  const legalLastChanged = legalSrc.match(/export const LEGAL_LAST_CHANGED = "(\d{4}-\d{2}-\d{2})";/u)?.[1];
  assert.ok(legalLastChanged, "LEGAL_LAST_CHANGED must be defined as YYYY-MM-DD in src/data/content/legal.ts");
  const iconSet = new Set(
    [...typesSrc.match(/export const iconNames = \[([\s\S]*?)\] as const/u)?.[1].matchAll(/"([^"]+)"/gu) ?? []]
      .map((m) => m[1]),
  );
  const ogSet = new Set(["home", "products", "platforms", "pricing", "security", "guides"]);
  const block = routesSrc.match(/const definitions = \{([\s\S]*?)\} as const satisfies/u)?.[1] ?? "";
  const routeBlocks = [...block.matchAll(/^\s*(?:"([^"]+)"|([a-z-]+)):\s*\{([\s\S]*?)\n\s*\},/gmu)];
  assert.equal(routeBlocks.length, 43);
  for (const [, qKey, bKey, body] of routeBlocks) {
    const key = qKey ?? bKey;
    const ogFamily = body.match(/ogFamily:\s*"([^"]+)"/u)?.[1];
    const icon = body.match(/icon:\s*"([^"]+)"/u)?.[1];
    const lastmodLiteral = body.match(/lastmod:\s*"([^"]+)"/u)?.[1];
    const lastmodConst = body.match(/lastmod:\s*LEGAL_LAST_CHANGED\b/u) ? legalLastChanged : undefined;
    const lastmod = lastmodLiteral ?? lastmodConst;
    assert.ok(ogSet.has(ogFamily), `${key}: invalid ogFamily ${ogFamily}`);
    assert.ok(iconSet.has(icon), `${key}: invalid icon ${icon}`);
    assert.match(lastmod ?? "", /^\d{4}-\d{2}-\d{2}$/u, `${key}: invalid lastmod ${lastmod}`);
    if (key === "privacy" || key === "terms" || key === "refund-policy") {
      assert.equal(lastmodConst, legalLastChanged, `${key}: legal route must reuse LEGAL_LAST_CHANGED`);
    }
  }
});

test("commercial.ts numbers stay internally consistent", () => {
  const src = read("src/data/commercial.ts");
  const days = Number(src.match(/refundWindowDays:\s*(\d+)/u)?.[1]);
  const hours = Number(src.match(/refundWindowHours:\s*(\d+)/u)?.[1]);
  assert.equal(days * 24, hours);
  assert.equal(Number(src.match(/maxBoundDevices:\s*(\d+)/u)?.[1]), 2);
  for (const token of ['"$9.80"', '"$98"', '"$498"', '"$8.17"', '"$4.15"', '"$0"']) {
    assert.ok(src.includes(token), `missing ${token}`);
  }
});

test("chrome UI copy contains zero 您 or 你 pronouns", () => {
  const chrome = read("src/data/chrome.ts")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/^\s*\/\/.*$/gmu, "");
  assert.doesNotMatch(chrome, /[您你]/u);
});

test("structured-data.ts gates Offer behind checkoutOpen and emits connected @graph", () => {
  const sd = read("src/seo/structured-data.ts");
  assert.match(sd, /if \(RELEASE_SURFACE\.checkoutOpen\)[\s\S]*?base\.offers/u);
  assert.match(sd, /"@graph": graph/u);
  assert.match(sd, /logo-512\.png/u);
  assert.match(sd, /dateModified/u);
  assert.match(sd, /plainText\(q\)/u);
});

const sourceFiles = (directory, extension) =>
  readdirSync(resolve(appRoot, directory), { recursive: true })
    .filter((path) => path.endsWith(extension))
    .map((path) => `${directory}/${path}`);

test("every font-size comes from the nine-step --mk-fs-* scale", () => {
  const tokens = [...read("src/styles/marketing.css").matchAll(/^\s*(--mk-fs-[a-z0-9]+):/gmu)].map((match) => match[1]);
  assert.equal(new Set(tokens).size, 9, "the type scale has exactly nine steps");
  const strays = [];
  for (const path of [...sourceFiles("src", ".astro"), ...sourceFiles("src", ".css")]) {
    // SVG labels use font-size as an attribute in drawing units, so only CSS declarations are read.
    const source = read(path);
    const css = path.endsWith(".css") ? source : [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gu)].map((match) => match[1]).join("\n");
    for (const [, value] of css.matchAll(/font-size:\s*([^;}]+)/gu)) {
      const token = value.match(/^var\((--mk-fs-[a-z0-9]+)\)$/u)?.[1];
      // The root percentage keeps browser text-size settings; inline code follows its sentence with a floor.
      if (tokens.includes(token) || value === "100%" || value === "max(var(--mk-fs-badge), 0.9em)") continue;
      strays.push(`${path}: ${value}`);
    }
  }
  assert.deepEqual(strays, []);
});

test("pages that introduce the product stay free of internal vocabulary", () => {
  // The guides, the glossary and the legal pages may use these terms because they explain them there.
  const internal = /ADR-\d|GDBK|\.gdkey|local:export|allowlist|白名单(?! IPv4)|\blease\b(?![- ]to[- ]own)|租约|preflight|预检|upsert|fail-closed|失败关闭|\bSOAP\b|qualif|资格|\badapters?\b|适配器|roadmap spec|规划规格|target workflow|目标流程/iu;
  const pages = ["chrome", "home", "pricing", "download", "compare", "company", "security"].map((name) => `src/data/${name === "chrome" ? "" : "content/"}${name}.ts`);
  const families = ["products", "platforms", "solutions"].flatMap((name) => sourceFiles(`src/data/content/${name}`, ".ts"));
  for (const page of [...pages, ...families]) {
    const source = read(page).replace(/^\s*\/\/.*$/gmu, "");
    const strings = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/gu)].map((match) => match[1] ?? match[2]);
    const evidence = new Set([...source.matchAll(/evidence:\s*"([^"]*)"/gu)].map((match) => match[1]));
    // Bare lowercase tokens are keys or file names such as `visual: "lease"`, never visitor copy.
    const copy = strings.filter((text) => !/^[a-z0-9./_-]+$/u.test(text) && !evidence.has(text));
    assert.deepEqual(copy.filter((text) => internal.test(text)), [], page);
  }
});

test("every product picture exists in both languages and is shown on a page", () => {
  const files = readdirSync(resolve(appRoot, "src/assets/product")).filter((name) => name.endsWith(".webp"));
  const shots = (locale) => files.filter((name) => name.endsWith(`-${locale}.webp`)).map((name) => name.slice(0, -`-${locale}.webp`.length)).sort();
  assert.ok(shots("en").length > 0);
  assert.deepEqual(shots("en"), shots("zh"));
  assert.equal(shots("en").length + shots("zh").length, files.length, "a picture has no language suffix");

  // The home hero names its picture in the component; every other page names it in its content or view.
  const used = new Set(["library"]);
  for (const path of [...sourceFiles("src/data/content", ".ts"), ...sourceFiles("src/views", ".astro")]) {
    for (const match of read(path).matchAll(/\bshot(?::\s*(?:\{\s*name:\s*)?|=)"([a-z0-9-]+)"/gu)) used.add(match[1]);
  }
  assert.deepEqual([...new Set(shots("en").map((name) => name.replace(/-phone$/u, "")))].sort(), [...used].sort());
});

test("a page points only at parts the capture has located in both languages", () => {
  const marks = JSON.parse(read("src/assets/product/marks.json"));
  for (const page of ["home", "products/aftermarket"]) {
    const pointedAt = [...read(`src/data/content/${page}.ts`).matchAll(/mark: "([a-z]+)", label/gu)].map((match) => match[1]);
    assert.equal(pointedAt.length, 3, page);
    for (const locale of ["en", "zh"]) assert.deepEqual(Object.keys(marks[`reprice-${locale}`]), pointedAt, page);
  }
});
