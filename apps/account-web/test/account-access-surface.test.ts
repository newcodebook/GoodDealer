import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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

function stripComments(source: string): string {
  let out = "";
  let index = 0;
  while (index < source.length) {
    const ch = source[index];
    const next = source[index + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      index += 1;
      while (index < source.length) {
        const cur = source[index];
        if (cur === "\\") {
          out += source.slice(index, index + 2);
          index += 2;
          continue;
        }
        out += cur;
        index += 1;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      const newline = source.indexOf("\n", index + 2);
      if (newline === -1) break;
      out += "\n";
      index = newline + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = source.indexOf("*/", index + 2);
      if (close === -1) break;
      out += source.slice(index, close + 2).replace(/[^\r\n]/gu, " ");
      index = close + 2;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

function extractModuleSpecifiers(source: string, filePath: string): string[] {
  const code = stripComments(source);
  const specifiers: string[] = [];
  for (const match of code.matchAll(/(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\s+from\s+)?["']([^"']+)["']/gu)) {
    specifiers.push(match[1]!);
  }
  for (const match of code.matchAll(/\bimport\s*\(([^)]*)\)/gu)) {
    const inner = match[1]!.trim();
    const literal = /^["']([^"']+)["']$/u.exec(inner);
    if (literal === null) {
      throw new Error(`Computed dynamic import in ${filePath}: import(${inner})`);
    }
    specifiers.push(literal[1]!);
  }
  return specifiers;
}

function resolveRelativeModule(fromFile: string, specifier: string): string {
  const clean = specifier.split(/[?#]/u, 1)[0]!;
  const base = resolve(dirname(fromFile), clean);
  const candidates = /\.(?:ts|tsx)$/u.test(clean)
    ? [base]
    : [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`Unresolved relative import "${specifier}" from ${relative(packageRoot, fromFile)}`);
}

function reachableProductionFiles(entryFile: string): {
  readonly files: ReadonlySet<string>;
  readonly externalSpecifiers: readonly { readonly file: string; readonly specifier: string }[];
} {
  const files = new Set<string>();
  const externalSpecifiers: { readonly file: string; readonly specifier: string }[] = [];
  const queue = [entryFile];
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (files.has(current)) continue;
    files.add(current);
    const localPath = relative(packageRoot, current).replaceAll("\\", "/");
    for (const specifier of extractModuleSpecifiers(readFileSync(current, "utf8"), localPath)) {
      if (specifier.startsWith(".")) {
        const clean = specifier.split(/[?#]/u, 1)[0]!;
        if (/\.(?:css|svg)$/u.test(clean)) continue;
        const resolved = resolveRelativeModule(current, specifier);
        if (!files.has(resolved)) queue.push(resolved);
      } else {
        externalSpecifiers.push({ file: localPath, specifier });
      }
    }
  }
  return { files, externalSpecifiers };
}

const sources = productionSources(join(packageRoot, "src"));

describe("Account Web production surface", () => {
  it("loads one module entry and no inline script", () => {
    expect(html.match(/<script\b/gu)).toHaveLength(1);
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
  });

  it("names no absolute origin, so every request and navigation stays same-origin", () => {
    for (const source of sources) expect(source.text, source.path).not.toMatch(/https?:\/\//u);
  });

  it("keeps passwords and verification codes out of browser persistence", () => {
    for (const source of sources) {
      expect(source.text, source.path).not.toMatch(/(?:localStorage|sessionStorage|storage)\.setItem\([^\n]*(?:password|code)/iu);
      expect(source.text, source.path).not.toContain("sessionStorage");
    }
  });

  it("issues network requests only through the injected host fetch", () => {
    const callers = sources.filter((source) => /\bfetch\(/u.test(source.text)).map((source) => source.path);
    expect(callers).toEqual([join("src", "main.tsx")]);
  });

  it("composes only routes with a Cloud contract", () => {
    const app = readFileSync(join(packageRoot, "src", "app", "account-app.tsx"), "utf8");
    expect(app).toContain("availableRouteIds={productionAccountRouteIds}");
    expect(app).not.toMatch(/features\/(?:devices|billing|security|cloud-data|settings|download)\//u);
  });

  it("keeps the transitive import graph from src/main.tsx inside the account boundary", () => {
    const graph = reachableProductionFiles(join(packageRoot, "src", "main.tsx"));
    const localFiles = [...graph.files].map((file) => relative(packageRoot, file).replaceAll("\\", "/"));
    expect(localFiles).toContain("src/main.tsx");
    expect(localFiles).toContain("src/app/account-app.tsx");
    expect(localFiles).toContain("src/features/access/account-access.tsx");
    expect(localFiles).toContain("src/features/license/account-license.tsx");
    for (const file of localFiles) {
      expect(file, file).not.toMatch(/^src\/features\/(?:devices|billing|security|cloud-data|settings|download)\//u);
    }
    for (const { file, specifier } of graph.externalSpecifiers) {
      expect(specifier, `${file}: bare @gooddealer/i18n`).not.toBe("@gooddealer/i18n");
      expect(specifier, `${file}: console i18n bundle`).not.toMatch(/^@gooddealer\/i18n\/.*-console(?:\/|$)/u);
      expect(specifier, `${file}: cross-domain admin i18n`).not.toMatch(/^@gooddealer\/i18n\/admin(?:[/-]|$)/u);
    }
  });
});
