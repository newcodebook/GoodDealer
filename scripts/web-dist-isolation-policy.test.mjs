import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { webDistIsolationErrors } from "./web-dist-isolation-policy.mjs";

function writeFile(root, path, content) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function createValidFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "gooddealer-web-dist-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFile(
    root,
    "apps/account-web/dist/index.html",
    '<!doctype html><html><head><link rel="icon" type="image/svg+xml" href="/assets/favicon-abc.svg" /></head></html>',
  );
  writeFile(root, "apps/account-web/dist/assets/favicon-abc.svg", "<svg></svg>");
  writeFile(root, "apps/account-web/dist/assets/index-123.js", 'console.log("accountShell");');

  writeFile(
    root,
    "apps/admin-web/dist/index.html",
    '<!doctype html><html><head><link rel="icon" type="image/svg+xml" href="/assets/favicon-def.svg" /></head></html>',
  );
  writeFile(root, "apps/admin-web/dist/assets/favicon-def.svg", "<svg></svg>");
  writeFile(root, "apps/admin-web/dist/assets/index-456.js", 'console.log("adminShell");');
  return root;
}

test("accepts isolated account-web and admin-web dist outputs with emitted svg favicons", (t) => {
  const root = createValidFixture(t);
  writeFile(
    root,
    "apps/account-web/dist/assets/index-123.js",
    'console.log("accountShell", "accountSecurityEpoch", "accountSecurityState");',
  );
  assert.deepEqual(webDistIsolationErrors({ root }), []);
});

test("fails closed when dist directories are missing", (t) => {
  const root = mkdtempSync(join(tmpdir(), "gooddealer-web-dist-empty-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const errors = webDistIsolationErrors({ root }).join("\n");
  assert.match(errors, /account-web\/dist: missing emitted dist directory/u);
  assert.match(errors, /admin-web\/dist: missing emitted dist directory/u);
});

test("rejects missing, duplicate, data-URI, and dangling favicon links", (t) => {
  const root = createValidFixture(t);
  writeFile(root, "apps/account-web/dist/index.html", "<!doctype html><html><head></head></html>");
  assert.match(webDistIsolationErrors({ root }).join("\n"), /expected exactly 1 <link rel="icon">, found 0/u);

  writeFile(
    root,
    "apps/account-web/dist/index.html",
    '<html><head><link rel="icon" href="/assets/favicon-abc.svg"><link rel="icon" href="/assets/favicon-abc.svg"></head></html>',
  );
  assert.match(webDistIsolationErrors({ root }).join("\n"), /expected exactly 1 <link rel="icon">, found 2/u);

  writeFile(
    root,
    "apps/account-web/dist/index.html",
    '<html><head><link rel="icon" href="data:image/svg+xml,<svg/>"></head></html>',
  );
  assert.match(webDistIsolationErrors({ root }).join("\n"), /must not use a data: URI/u);

  writeFile(
    root,
    "apps/account-web/dist/index.html",
    '<html><head><link rel="icon" href="/assets/missing.svg"></head></html>',
  );
  assert.match(webDistIsolationErrors({ root }).join("\n"), /target does not exist in dist/u);
});

test("rejects Desktop barrel keys in both account-web and admin-web bundles", (t) => {
  for (const key of ["assetLibrary", "manualTaskInbox", "runtimeMode", "dnsVerification", "batchOperation"]) {
    const root = createValidFixture(t);
    writeFile(root, "apps/account-web/dist/assets/index-123.js", `const k = "${key}";`);
    writeFile(root, "apps/admin-web/dist/assets/index-456.js", `const k = "${key}";`);
    const errors = webDistIsolationErrors({ root }).join("\n");
    assert.match(errors, new RegExp(`account-web/dist/assets/index-123\\.js: contains forbidden token "${key}"`, "u"));
    assert.match(errors, new RegExp(`admin-web/dist/assets/index-456\\.js: contains forbidden token "${key}"`, "u"));
  }
});

test("rejects leaked account-web console dictionaries, sample markers, and stale backup copy", (t) => {
  for (const token of [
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
  ]) {
    const root = createValidFixture(t);
    writeFile(root, "apps/account-web/dist/assets/index-123.js", `const leaked = "${token}";`);
    const errors = webDistIsolationErrors({ root }).join("\n");
    assert.ok(errors.includes(`contains forbidden token "${token}"`), token);
  }
});

test("rejects leaked admin-web mock entities, console dicts, sample markers, and internal disclosures", (t) => {
  for (const token of [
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
  ]) {
    const root = createValidFixture(t);
    writeFile(root, "apps/admin-web/dist/assets/index-456.js", `const leaked = "${token}";`);
    const errors = webDistIsolationErrors({ root }).join("\n");
    assert.ok(errors.includes(`contains forbidden token "${token}"`), token);
  }
});
