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
const sourceExtensions = new Set([".ts", ".tsx", ".mts", ".cts", ".astro", ".css"]);
const errors = [...repositoryTopologyImportErrors()];

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if ([".artifacts", ".git", ".pnpm-store", "dist", "node_modules", "target"].includes(entry.name)) return [];
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function stripImportQuery(specifier) {
  return specifier.split("?", 1)[0];
}

function cssImportsOf(source) {
  const imports = [];
  for (const match of source.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?/g)) {
    imports.push(stripImportQuery(match[1]));
  }
  for (const match of source.matchAll(/\burl\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/giu)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!raw || raw.startsWith("#") || /^(?:data:|https?:)/iu.test(raw)) continue;
    imports.push(stripImportQuery(raw));
  }
  return imports;
}

function importsOf(source, extension) {
  const imports = [];
  if (extension === ".css") {
    return cssImportsOf(source);
  }
  const frontmatter = extension === ".astro"
    ? source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u)?.[1]
    : undefined;
  const scripts = extension === ".astro"
    ? [
        ...(frontmatter ? [frontmatter] : []),
        ...[...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/giu)].map((match) => match[1]),
      ]
    : [source];
  const patterns = [
    /(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g,
    /import\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const chunk of scripts) {
    for (const pattern of patterns) {
      for (const match of chunk.matchAll(pattern)) imports.push(stripImportQuery(match[1]));
    }
  }
  if (extension === ".astro") {
    for (const match of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/giu)) {
      imports.push(...cssImportsOf(match[1]));
    }
  }
  return imports;
}

function withoutComments(source, extension) {
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//g, "");
  return extension === ".css" ? noBlocks : noBlocks.replace(/^\s*\/\/.*$/gm, "");
}

for (const file of walk(root).filter((path) => sourceExtensions.has(extname(path)))) {
  const extension = extname(file);
  const localPath = relative(root, file).replaceAll("\\", "/");
  const source = withoutComments(readFileSync(file, "utf8"), extension);
  if (extension !== ".css") {
    errors.push(
      ...cloudEntrypointSourceErrors(localPath, source).map((error) => `${localPath}: ${error}`),
      ...cloudPersistenceBoundaryErrors(localPath, source).map((error) => `${localPath}: ${error}`),
    );
  }
  const imports = importsOf(source, extension);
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
