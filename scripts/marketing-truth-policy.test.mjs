import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const read = (path) => readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//gu, "")
  .replace(/<!--[\s\S]*?-->/gu, "")
  .replace(/^\s*\/\/.*$/gmu, "");
const htmlVisibleText = (html) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/giu, " ")
  .replace(/<!--[\s\S]*?-->|<[^>]*>/gu, " ");

function listFiles(relativeDir, matcher) {
  const base = resolve(root, relativeDir);
  if (!existsSync(base)) return [];
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && matcher(entry.name))
    .map((entry) => resolve(entry.parentPath, entry.name).slice(root.length + 1).replaceAll("\\", "/"))
    .sort();
}

const listTsFiles = (relativeDir) => listFiles(relativeDir, (name) => name.endsWith(".ts"));
const listSourceFiles = (relativeDir) => listFiles(relativeDir, (name) => /\.(?:ts|astro)$/u.test(name));
const listHtmlFiles = (relativeDir) => listFiles(relativeDir, (name) => name.endsWith(".html"));

const manifestIdToMatrixId = {
  "22cn": "22-cn",
  aliyun: "alibaba-cloud",
  atom: "atom",
  cloudflare: "cloudflare",
  ename: "ename",
  godaddy: "godaddy",
  namecheap: "namecheap",
  porkbun: "porkbun",
  sedo: "sedo",
  spaceship: "spaceship",
};

test("platforms/matrix.ts stays aligned with capability-manifest.ts (read without protocol import)", () => {
  const manifest = read("packages/protocol/src/domain-providers/capability-manifest.ts");
  assert.match(manifest, /const implemented:/u);
  const implementedBlock = manifest.match(/const implemented:[\s\S]*?=\s*\{([\s\S]*?)\};/u)?.[1] ?? "";
  const implementedIds = [...implementedBlock.matchAll(/^\s*"?([a-z0-9]+)"?\s*:/gmu)].map((m) => m[1]);
  assert.equal(implementedIds.length, 10, `unexpected implemented keys: ${implementedIds.join(", ")}`);

  const matrix = read("apps/marketing-web/src/data/content/platforms/matrix.ts");
  const rows = new Map();
  for (const match of matrix.matchAll(/id:\s*"([a-z0-9-]+)"[\s\S]*?roles:\s*roles\("([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)"\)/gu)) {
    rows.set(match[1], [match[2], match[3], match[4], match[5]]);
  }
  assert.equal(rows.size, 12, "launch scope must list all 12 platforms");

  for (const key of implementedIds) {
    const matrixId = manifestIdToMatrixId[key];
    assert.ok(matrixId && rows.has(matrixId), `missing matrix row for manifest key ${key}`);
    assert.ok(rows.get(matrixId).includes("testing"), `${matrixId} must mark at least one role as testing`);
  }
  // Afternic has narrower admitted listing mutation (testing) while Dynadot has no adapter yet.
  assert.ok(rows.get("afternic").includes("testing"));
  assert.ok(!rows.get("dynadot").includes("testing"), "dynadot has no adapter yet and must not be marked testing");

  const testingCount = [...rows.values()].filter((roles) => roles.includes("testing")).length;
  assert.equal(testingCount, 11);
});

test("marketing content and CURRENT_IMPLEMENTATION.md contain zero ADR truthfulness regressions", () => {
  const contentFiles = listTsFiles("apps/marketing-web/src/data/content");
  assert.ok(contentFiles.length >= 25);

  const bannedPhrases = [
    ["At most 24 hours", "ADR-0032 forced takeover timing must not be understated"],
    ["最长 24 小时", "ADR-0032 forced takeover timing must not be understated"],
    ["最多等待 24 小时", "ADR-0032 forced takeover timing must not be understated"],
    ["secret store only", "ADR-0037 vault backup opt-in disclosure required"],
    ["仅在系统密钥库", "ADR-0037 vault backup opt-in disclosure required"],
    ["Task progress", "ADR-0016/0023 cloud replica does not host live task queues"],
    ["task status", "ADR-0016/0023 cloud replica does not host live task queues"],
    ["任务进度", "ADR-0016/0023 cloud replica does not host live task queues"],
  ];

  for (const file of contentFiles) {
    const text = stripComments(read(file));
    for (const [needle, reason] of bannedPhrases) {
      assert.equal(text.toLowerCase().includes(needle.toLowerCase()), false, `${file}: found "${needle}" (${reason})`);
    }
    const metaTitle = text.match(/meta:\s*\{[\s\S]*?title:\s*t\(([\s\S]*?)\)/u)?.[1] ?? "";
    assert.doesNotMatch(metaTitle, /GDBK v2/u, `${file}: meta.title still mentions GDBK v2`);
    assert.doesNotMatch(metaTitle, /SwitchDnsProvider/u, `${file}: meta.title exposes raw SwitchDnsProvider symbol`);
    if (file !== "apps/marketing-web/src/data/content/legal.ts") {
      assert.doesNotMatch(metaTitle, /您/u, `${file}: meta.title must not use 您`);
      const heroTitle = text.match(/^\s*title:\s*t\(([\s\S]*?)\)/mu)?.[1] ?? "";
      assert.doesNotMatch(heroTitle, /您/u, `${file}: hero title must not use 您`);
    }
  }

  // SellerHub uses a single-domain API (300 req / 300s), never a 500-item bulk batch.
  const marketplaces = read("apps/marketing-web/src/data/content/platforms/marketplaces.ts");
  assert.doesNotMatch(marketplaces, /SellerHub[\s\S]{0,120}\b500\b/iu);
  const spaceship = read("apps/marketing-web/src/data/content/platforms/spaceship.ts");
  assert.match(spaceship, /300/);

  const chrome = stripComments(read("apps/marketing-web/src/data/chrome.ts"));
  const routes = stripComments(read("apps/marketing-web/src/data/routes.ts"));
  assert.doesNotMatch(chrome, /您/u);
  assert.doesNotMatch(routes, /您/u);

  const allSrcFiles = listSourceFiles("apps/marketing-web/src").filter(
    (file) => !file.startsWith("apps/marketing-web/src/scripts/"),
  );
  assert.ok(allSrcFiles.length >= 40);
  for (const file of allSrcFiles) {
    const text = stripComments(read(file));
    for (const [needle, reason] of bannedPhrases) {
      assert.equal(text.toLowerCase().includes(needle.toLowerCase()), false, `${file}: found "${needle}" (${reason})`);
    }
  }

  const distFiles = listHtmlFiles("apps/marketing-web/dist");
  assert.ok(distFiles.length > 0, "apps/marketing-web/dist is missing; build @gooddealer/marketing-web first");
  const legalZhFiles = new Set([
    "apps/marketing-web/dist/zh/privacy.html",
    "apps/marketing-web/dist/zh/terms.html",
    "apps/marketing-web/dist/zh/refund-policy.html",
  ]);
  for (const file of distFiles) {
    const visible = htmlVisibleText(read(file));
    for (const [needle, reason] of bannedPhrases) {
      assert.equal(visible.toLowerCase().includes(needle.toLowerCase()), false, `${file}: found "${needle}" (${reason})`);
    }
    if (file.startsWith("apps/marketing-web/dist/zh/") && !legalZhFiles.has(file)) {
      assert.doesNotMatch(visible, /[您你]/u, `${file}: non-legal Chinese page must not contain 您/你`);
    }
  }

  const currentImpl = read("docs/CURRENT_IMPLEMENTATION.md");
  assert.match(currentImpl, /11/u);
  assert.match(currentImpl, /易名|eName/u);
  assert.match(currentImpl, /22\.cn/u);
});

test("extract-marketing-og-glyphs.py and generate-marketing-og-images.mjs share identical OG families and locales", () => {
  const py = read("scripts/extract-marketing-og-glyphs.py");
  const mjs = read("scripts/generate-marketing-og-images.mjs");
  const familiesBlock = py.match(/FAMILIES = \{([\s\S]*?)\n\}/u)?.[1] ?? "";
  const pyFamilies = [...familiesBlock.matchAll(/^    "([a-z]+)": \{$/gmu)].map((m) => m[1]);
  const mjsFamilies = [...(mjs.match(/OG_FAMILIES = Object\.freeze\(\[([^\]]+)\]\)/u)?.[1] ?? "").matchAll(/"([a-z]+)"/gu)]
    .map((m) => m[1]);
  assert.deepEqual(pyFamilies, mjsFamilies);
  assert.equal(pyFamilies.length, 6);

  const mjsLocales = [...(mjs.match(/OG_LOCALES = Object\.freeze\(\[([^\]]+)\]\)/u)?.[1] ?? "").matchAll(/"([a-z]+)"/gu)]
    .map((m) => m[1]);
  assert.deepEqual(mjsLocales, ["en", "zh"]);
});
