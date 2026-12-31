import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  cloudEntrypointSourceErrors,
  importBoundaryErrors,
} from "./boundary-policy.mjs";
import {
  BOUNDARY_SKIPPED_DIRECTORIES,
  walk,
} from "./check-boundaries.mjs";

test("leaves workspace direction to the repository topology policy", () => {
  assert.deepEqual(
    importBoundaryErrors("apps/desktop/src/app.tsx", "@gooddealer/connector-cloudflare"),
    [],
  );
  assert.deepEqual(
    importBoundaryErrors("apps/admin-web/src/index.ts", "@gooddealer/protocol/admin"),
    [],
  );
});

test("keeps Host APIs out of client-core", () => {
  assert.notDeepEqual(
    importBoundaryErrors("packages/client-core/src/index.ts", "@tauri-apps/api"),
    [],
  );
});

test("keeps Public and Admin composition-root imports disjoint", () => {
  assert.deepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/http.ts", "./ports/public-session"),
    [],
  );
  assert.notDeepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/http.ts", "./ports/staff-session"),
    [],
  );
  assert.deepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/admin-http.ts", "./ports/staff-session"),
    [],
  );
  assert.notDeepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/admin-http.ts", "./routes/public/boundary"),
    [],
  );
});

test("keeps Cloud adapters mechanism-only", () => {
  assert.deepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/adapter/schema.ts", "@gooddealer/protocol/wire"),
    [],
  );
  assert.notDeepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/adapter/schema.ts", "../ports/public-session"),
    [],
  );
  assert.deepEqual(
    cloudEntrypointSourceErrors(
      "apps/cloud/src/entrypoints/adapter/rate-limit.ts",
      "export const NO_IDENTITY_HEADERS: readonly [] = [];",
    ),
    [],
  );
  assert.notDeepEqual(
    cloudEntrypointSourceErrors(
      "apps/cloud/src/entrypoints/adapter/rate-limit.ts",
      'export const COOKIE = "gd_session";',
    ),
    [],
  );
});

test("allows Cloud routes only through declared contracts and ports", () => {
  assert.deepEqual(
    importBoundaryErrors(
      "apps/cloud/src/entrypoints/routes/public/boundary.ts",
      "@gooddealer/protocol/wire",
    ),
    [],
  );
  assert.deepEqual(
    importBoundaryErrors(
      "apps/cloud/src/entrypoints/routes/public/boundary.ts",
      "../../ports/public-session",
    ),
    [],
  );
  assert.deepEqual(
    importBoundaryErrors(
      "apps/cloud/src/entrypoints/routes/public/account.ts",
      "../../../modules/identity/index",
    ),
    [],
  );
  assert.notDeepEqual(
    importBoundaryErrors(
      "apps/cloud/src/entrypoints/routes/public/account.ts",
      "../../../modules/identity/private-repository",
    ),
    [],
  );
  assert.notDeepEqual(
    importBoundaryErrors("apps/cloud/src/entrypoints/routes/admin/boundary.ts", "node:fs"),
    [],
  );
});

test("keeps HTTP and network primitives out of Cloud business modules", () => {
  assert.deepEqual(
    cloudEntrypointSourceErrors(
      "apps/cloud/src/modules/licensing/index.ts",
      "export const licensingModule = 'boundary-only';",
    ),
    [],
  );
  assert.notDeepEqual(
    cloudEntrypointSourceErrors(
      "apps/cloud/src/modules/licensing/index.ts",
      'import Fastify from "fastify";',
    ),
    [],
  );
  assert.notDeepEqual(
    cloudEntrypointSourceErrors(
      "apps/cloud/src/modules/licensing/index.ts",
      'app.get("/v1/licenses", handler);',
    ),
    [],
  );
});

test("skips git-ignored worktree, reference, and visual-build directories during boundary scans", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "gooddealer-boundary-walk-"));
  try {
    const liveFile = resolve(tempRoot, "apps/desktop/src/ok.ts");
    mkdirSync(resolve(tempRoot, "apps/desktop/src"), { recursive: true });
    writeFileSync(liveFile, "export const ok = true;\n");

    const ignoredFixtures = new Map([
      [".claude", ".claude/worktrees/temp/apps/cloud/src/modules/x/bad.ts"],
      [".ref", ".ref/bad.ts"],
      [".specability", ".specability/bad.ts"],
      ["dist-visual", "dist-visual/index.html"],
    ]);
    for (const dir of BOUNDARY_SKIPPED_DIRECTORIES) {
      const relativeTarget = ignoredFixtures.get(dir) ?? `${dir}/ignored.ts`;
      const target = resolve(tempRoot, relativeTarget);
      mkdirSync(resolve(target, ".."), { recursive: true });
      writeFileSync(target, "export const ignored = true;\n");
    }

    assert.deepEqual(walk(tempRoot), [liveFile]);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
