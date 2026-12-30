import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const html = readFileSync(join(packageRoot, "index.html"), "utf8");

/** Production sources only: tests and the mock design host never ship. */
function productionSources(directory: string): { readonly path: string; readonly text: string }[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return productionSources(path);
    if (!/\.tsx?$/u.test(name) || /\.test\.tsx?$/u.test(name)) return [];
    return [{ path: relative(packageRoot, path), text: readFileSync(path, "utf8") }];
  });
}

const sources = productionSources(join(packageRoot, "src"));

describe("Admin Web production boundary surface", () => {
  it("loads one module entry and no inline script", () => {
    expect(html.match(/<script\b/gu)).toHaveLength(1);
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
  });

  it("names no absolute origin, so every request stays same-origin", () => {
    for (const source of sources) expect(source.text, source.path).not.toMatch(/https?:\/\//u);
  });

  it("never uses sessionStorage or password inputs in the production access gate", () => {
    for (const source of sources) {
      expect(source.text, source.path).not.toContain("sessionStorage");
    }
    const access = readFileSync(join(packageRoot, "src", "features", "access", "admin-access.tsx"), "utf8");
    expect(access).not.toMatch(/type\s*=\s*["']password["']/u);
    expect(access).not.toContain("<form");
  });

  it("issues network requests only through the injected host fetch", () => {
    const callers = sources.filter((source) => /\bfetch\(/u.test(source.text)).map((source) => source.path);
    expect(callers).toEqual([join("src", "main.tsx")]);
  });

  it("composes only the registered fail-closed boundary route", () => {
    const app = readFileSync(join(packageRoot, "src", "app", "admin-app.tsx"), "utf8");
    expect(app).toContain("availableRouteIds={productionAdminRouteIds}");
    expect(app).not.toMatch(/features\/(?:dashboard|customers|licenses|revenue|fleet|infra|audit|support|announcements|config)\//u);
  });
});
