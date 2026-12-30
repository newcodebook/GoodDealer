import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(import.meta.dirname, "..");

export const desktopBarrelBannedTokens = Object.freeze([
  "assetLibrary",
  "manualTaskInbox",
  "runtimeMode",
  "dnsVerification",
  "batchOperation",
]);

export const accountWebBannedTokens = Object.freeze([
  ...desktopBarrelBannedTokens,
  "accountDevices",
  "accountBilling",
  "accountSecurity",
  "accountCloudData",
  "accountSettings",
  "accountDownload",
  "sample state",
  "示例状态",
  "v3 portable backup is designed",
  "已纳入设计",
]);

export const adminWebBannedTokens = Object.freeze([
  ...desktopBarrelBannedTokens,
  "Sana Qureshi",
  "Halcyon Group",
  "D-9110",
  "INC-241",
  "sample state",
  "示例状态",
  "gd_staff_session",
  "admin:boundary:read",
  "@gooddealer/protocol/admin",
  "admin-http",
  "adminDashboard",
  "adminCustomers",
  "adminLicenses",
  "adminFleet",
  "adminRevenue",
  "adminInfra",
  "adminSupport",
  "adminAudit",
  "adminConfig",
  "adminAnnouncements",
]);

function isPathInside(root, candidate) {
  const result = relative(root, candidate);
  return result !== "" && result !== ".." && !result.startsWith("../") && !result.startsWith("..\\");
}

function parseTagAttributes(rawAttrs) {
  const attrs = new Map();
  for (const match of rawAttrs.matchAll(/([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu)) {
    attrs.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

/** Verify emitted index.html contains exactly one non-data local .svg icon inside distDir. */
export function verifyDistFavicon(html, distDir, label) {
  const errors = [];
  const withoutComments = html.replace(/<!--[\s\S]*?-->/gu, "");
  const iconLinks = [];
  for (const match of withoutComments.matchAll(/<link\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/giu)) {
    const attrs = parseTagAttributes(match[1]);
    const rel = attrs.get("rel") ?? "";
    const relTokens = rel.toLowerCase().split(/\s+/u).filter(Boolean);
    if (relTokens.includes("icon")) iconLinks.push(attrs.get("href") ?? "");
  }
  if (iconLinks.length !== 1) {
    errors.push(`${label}: expected exactly 1 <link rel="icon">, found ${iconLinks.length}`);
    return errors;
  }
  const rawHref = iconLinks[0].trim();
  if (!rawHref) {
    errors.push(`${label}: <link rel="icon"> href is empty`);
    return errors;
  }
  if (/^data:/iu.test(rawHref)) {
    errors.push(`${label}: <link rel="icon"> must not use a data: URI`);
    return errors;
  }
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(rawHref)) {
    errors.push(`${label}: <link rel="icon"> must reference a local emitted asset: ${rawHref}`);
    return errors;
  }
  if (rawHref.includes("\\")) {
    errors.push(`${label}: <link rel="icon"> must not contain backslashes: ${rawHref}`);
    return errors;
  }
  const cleanHref = rawHref.split(/[?#]/u, 1)[0];
  if (!cleanHref.toLowerCase().endsWith(".svg")) {
    errors.push(`${label}: <link rel="icon"> must reference an emitted .svg asset: ${rawHref}`);
    return errors;
  }
  const relativeHref = cleanHref.replace(/^\.?\//u, "");
  const resolved = resolve(distDir, relativeHref);
  if (!isPathInside(distDir, resolved)) {
    errors.push(`${label}: <link rel="icon"> escapes dist directory: ${rawHref}`);
    return errors;
  }
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    errors.push(`${label}: <link rel="icon"> target does not exist in dist: ${rawHref}`);
  }
  return errors;
}

function matchesForbiddenToken(content, token) {
  // Pure identifier keys use word boundaries so protocol fields like accountSecurityEpoch do not
  // false-positive while the dictionary key accountSecurity itself is still rejected.
  if (/^[A-Za-z0-9_]+$/u.test(token)) {
    return new RegExp(`\\b${token}\\b`, "u").test(content);
  }
  return content.includes(token);
}

function inspectWebDist({ root, appDir, label, bannedTokens }) {
  const errors = [];
  const distDir = resolve(root, appDir);
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    errors.push(`${label}: missing emitted dist directory (${appDir})`);
    return errors;
  }
  const indexPath = resolve(distDir, "index.html");
  if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
    errors.push(`${label}: missing emitted index.html (${appDir}/index.html)`);
    return errors;
  }
  errors.push(...verifyDistFavicon(readFileSync(indexPath, "utf8"), distDir, `${label}/index.html`));

  const assetsDir = resolve(distDir, "assets");
  if (!existsSync(assetsDir) || !statSync(assetsDir).isDirectory()) {
    errors.push(`${label}: missing emitted assets directory (${appDir}/assets)`);
    return errors;
  }
  const jsFiles = readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && extname(entry.name) === ".js")
    .map((entry) => entry.name)
    .sort();
  if (jsFiles.length === 0) {
    errors.push(`${label}: no emitted JavaScript bundles found in ${appDir}/assets`);
    return errors;
  }
  for (const fileName of jsFiles) {
    const content = readFileSync(resolve(assetsDir, fileName), "utf8");
    for (const token of bannedTokens) {
      if (matchesForbiddenToken(content, token)) {
        errors.push(`${label}/assets/${fileName}: contains forbidden token "${token}"`);
      }
    }
  }
  return errors;
}

/** Validates emitted Account Web and Admin Web production dist outputs fail closed. */
export function webDistIsolationErrors({ root = repositoryRoot } = {}) {
  return [
    ...inspectWebDist({
      root,
      appDir: "apps/account-web/dist",
      label: "account-web/dist",
      bannedTokens: accountWebBannedTokens,
    }),
    ...inspectWebDist({
      root,
      appDir: "apps/admin-web/dist",
      label: "admin-web/dist",
      bannedTokens: adminWebBannedTokens,
    }),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = webDistIsolationErrors();
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log("web dist isolation policy passed (account-web, admin-web)");
}
