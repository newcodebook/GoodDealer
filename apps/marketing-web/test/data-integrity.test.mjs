import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
