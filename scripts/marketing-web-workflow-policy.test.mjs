import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  MARKETING_BANNED_PHRASES,
  marketingHeadersErrors,
  marketingOutputErrors,
  marketingSourceErrors,
  readMarketingSource,
} from "./marketing-web-output-policy.mjs";

const root = resolve(import.meta.dirname, "..");
const checkoutAction = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const setupNodeAction = "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";
export const MARKETING_ALLOWED_EXTERNAL_ORIGINS = Object.freeze([
  "https://gooddealer.com",
]);
export const FIXED_MARKETING_DEPLOY_COMMAND = "pnpm exec wrangler pages deploy dist --project-name gooddealer-marketing --branch main";

const read = (path) => readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");
const rootPackageManager = JSON.parse(read("package.json")).packageManager;
const expectedPnpmVersion = typeof rootPackageManager === "string" && rootPackageManager.startsWith("pnpm@")
  ? rootPackageManager.slice("pnpm@".length)
  : "";
const allowedUsesAllowlist = new Set([checkoutAction, setupNodeAction]);

const REQUIRED_WORKFLOW_PATHS = Object.freeze([
  ".prettierrc.json",
  ".prettierignore",
  "brand/tokens/**",
  "brand/_ds_manifest.json",
  "tsconfig.base.json",
  "scripts/check-boundaries.mjs",
  "scripts/check-repository-topology.mjs",
  "scripts/repository-topology-policy.mjs",
  "scripts/extract-marketing-og-glyphs.py",
  "scripts/root-package-policy.mjs",
  "scripts/boundary-policy.mjs",
  "scripts/cloud-persistence-policy.mjs",
  "scripts/tauri-command-policy.mjs",
  "scripts/unsafe-boundary-policy.mjs",
  "scripts/marketing-web-workflow-policy.test.mjs",
  "scripts/marketing-truth-policy.test.mjs",
]);

const EXPECTED_CHECK_RUN_COMMANDS = Object.freeze([
  `npm install --global pnpm@${expectedPnpmVersion}`,
  "pnpm install --frozen-lockfile",
  "pnpm --filter @gooddealer/ui typecheck",
  "pnpm --filter @gooddealer/ui test",
  "pnpm format:check",
  "node scripts/check-boundaries.mjs",
  "pnpm check:topology",
  "node --test scripts/brand-adherence-policy.test.mjs",
  "pnpm --filter @gooddealer/marketing-web typecheck",
  "pnpm --filter @gooddealer/marketing-web test",
  "pnpm --filter @gooddealer/marketing-web build",
  "node scripts/generate-marketing-og-images.mjs --check",
  "node scripts/marketing-web-output-policy.mjs",
  "node --test scripts/marketing-web-workflow-policy.test.mjs scripts/marketing-truth-policy.test.mjs",
]);

const EXPECTED_DEPLOY_RUN_COMMANDS = Object.freeze([
  `npm install --global pnpm@${expectedPnpmVersion}`,
  "pnpm install --frozen-lockfile",
  "pnpm --filter @gooddealer/marketing-web build",
  "node scripts/generate-marketing-og-images.mjs --check",
  "node scripts/marketing-web-output-policy.mjs",
  FIXED_MARKETING_DEPLOY_COMMAND,
]);

const ALLOWED_STEP_KEYS = new Set(["env", "name", "run", "uses", "with", "working-directory"]);
const UNSAFE_RUN_PATTERNS = Object.freeze([
  /\$\{\{|\b(?:github\.(?:event|ref|sha)|inputs\.)\b|\$\(|`|\$(?:\{)?[A-Za-z_][A-Za-z0-9_]*(?:\})?/u,
  /\bdeclare\s+-p\b/iu,
  /\bcompgen\s+-e\b/iu,
  /\/proc\/self\/environ/u,
  /\bos\.environ\b/u,
  /\bENVIRON\b/u,
  /\b(?:printenv|env|export\s+-p|set)\b(?=\s|$|[;|&])/u,
  /\b(?:GITHUB_ENV|GITHUB_PATH|GITHUB_STEP_SUMMARY|GITHUB_OUTPUT)\b/u,
  /CLOUDFLARE_|secrets\./iu,
  /\|\||\bset\s+\+e\b/iu,
  /\bwrangler\s+pages\s+project\s+create\b/iu,
  /\bactions\/download-artifact\b/iu,
]);

const newMapObject = () => Object.create(null);

function leadingSpaceIndent(line, lineNumber) {
  let indent = 0;
  while (indent < line.length) {
    const ch = line[indent];
    if (ch === " ") {
      indent += 1;
      continue;
    }
    if (ch === "\t" || /\s/u.test(ch)) {
      throw new Error(`YAML line ${lineNumber}: only ASCII spaces are allowed for indentation`);
    }
    break;
  }
  return indent;
}

/** Strips `#` comments outside quotes and only at BOL or after ASCII space/tab (never called on block scalar lines). */
function stripInlineComment(content, lineNumber) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inSingle) {
      if (ch === "'") {
        if (content[i + 1] === "'") i += 1;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "#" && (i === 0 || content[i - 1] === " " || content[i - 1] === "\t")) {
      return content.slice(0, i).trimEnd();
    }
  }
  if (inSingle || inDouble) {
    throw new Error(`YAML line ${lineNumber}: unclosed quote`);
  }
  return content.trimEnd();
}

/** Masks `${{ ... }}` expression spans so flow-mapping `{`/`}` and anchor/alias checks inspect only YAML syntax. */
function maskExpressions(text, lineNumber) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("${{", i)) {
      const end = text.indexOf("}}", i + 3);
      if (end === -1) throw new Error(`YAML line ${lineNumber}: unclosed expression \${{`);
      out += "EXPR";
      i = end + 2;
      continue;
    }
    if (text.startsWith("}}", i)) {
      throw new Error(`YAML line ${lineNumber}: stray expression terminator }}`);
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function assertNoForbiddenYamlSyntax(text, lineNumber) {
  const masked = maskExpressions(text, lineNumber);
  if (/[{}]/u.test(masked)) {
    throw new Error(`YAML line ${lineNumber}: flow mapping syntax is forbidden`);
  }
  if (/^&/u.test(masked) || /(?:^|\s)&[^\s]/u.test(masked)) {
    throw new Error(`YAML line ${lineNumber}: YAML anchor is forbidden`);
  }
  if (/^\*/u.test(masked)) {
    throw new Error(`YAML line ${lineNumber}: YAML alias is forbidden`);
  }
  if (/^!/u.test(masked)) {
    throw new Error(`YAML line ${lineNumber}: YAML tag is forbidden`);
  }
}

function parseDoubleQuotedScalar(text, lineNumber) {
  let out = "";
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      if (i !== text.length - 1) {
        throw new Error(`YAML line ${lineNumber}: unexpected trailing characters after double-quoted scalar`);
      }
      return out;
    }
    if (ch === "\\") {
      const next = text[i + 1];
      if (next === undefined) throw new Error(`YAML line ${lineNumber}: truncated escape sequence`);
      if (next === '"') out += '"';
      else if (next === "\\") out += "\\";
      else if (next === "/") out += "/";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "0") out += "\0";
      else if (next === " ") out += " ";
      else {
        throw new Error(`YAML line ${lineNumber}: unsupported escape sequence \\${next}`);
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  throw new Error(`YAML line ${lineNumber}: unclosed double-quoted scalar`);
}

function parseSingleQuotedScalar(text, lineNumber) {
  let out = "";
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      if (text[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      if (i !== text.length - 1) {
        throw new Error(`YAML line ${lineNumber}: unexpected trailing characters after single-quoted scalar`);
      }
      return out;
    }
    out += ch;
    i += 1;
  }
  throw new Error(`YAML line ${lineNumber}: unclosed single-quoted scalar`);
}

function parseFlowSequence(text, lineNumber) {
  if (!text.endsWith("]")) {
    throw new Error(`YAML line ${lineNumber}: unclosed flow sequence`);
  }
  const inner = text.slice(1, -1).trim();
  if (inner === "") return [];
  const items = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (inSingle) {
      if (ch === "'") {
        if (inner[i + 1] === "'") i += 1;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === ",") {
      const part = inner.slice(start, i).trim();
      if (!part) throw new Error(`YAML line ${lineNumber}: empty item in flow sequence`);
      items.push(parseScalar(part, lineNumber));
      start = i + 1;
    }
  }
  if (inSingle || inDouble) throw new Error(`YAML line ${lineNumber}: unclosed quote in flow sequence`);
  const last = inner.slice(start).trim();
  if (!last) throw new Error(`YAML line ${lineNumber}: trailing comma in flow sequence`);
  items.push(parseScalar(last, lineNumber));
  return items;
}

function parseScalar(rawValue, lineNumber) {
  const text = rawValue.trim();
  if (text === "") return null;
  if (text.startsWith('"')) return parseDoubleQuotedScalar(text, lineNumber);
  if (text.startsWith("'")) return parseSingleQuotedScalar(text, lineNumber);
  if (text.startsWith("[")) return parseFlowSequence(text, lineNumber);
  assertNoForbiddenYamlSyntax(text, lineNumber);
  if (text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+$/u.test(text)) {
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`YAML line ${lineNumber}: unsafe integer literal ${text}`);
    }
    return parsed;
  }
  if (text.startsWith("?")) {
    throw new Error(`YAML line ${lineNumber}: explicit key syntax is forbidden`);
  }
  return text;
}

function findMappingColon(content, lineNumber) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inSingle) {
      if (ch === "'") {
        if (content[i + 1] === "'") i += 1;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === ":" && (i === content.length - 1 || content[i + 1] === " " || content[i + 1] === "\t")) {
      return i;
    }
  }
  if (inSingle || inDouble) throw new Error(`YAML line ${lineNumber}: unclosed quote`);
  return -1;
}

function parseMappingKey(rawKey, lineNumber) {
  const text = rawKey.trim();
  if (!text) throw new Error(`YAML line ${lineNumber}: empty mapping key`);
  let key;
  if (text.startsWith('"')) key = parseDoubleQuotedScalar(text, lineNumber);
  else if (text.startsWith("'")) key = parseSingleQuotedScalar(text, lineNumber);
  else {
    assertNoForbiddenYamlSyntax(text, lineNumber);
    if (text.startsWith("?") || text.startsWith("[") || text === "<<") {
      throw new Error(`YAML line ${lineNumber}: forbidden mapping key "${text}"`);
    }
    key = text;
  }
  if (key === "<<") throw new Error(`YAML line ${lineNumber}: merge key << is forbidden`);
  return key;
}

/**
 * Strict zero-dependency YAML subset parser for workflow policy enforcement.
 * Fails closed on BOM, tabs/unicode indentation, document markers, anchors/aliases/merge keys/tags,
 * explicit keys, flow mappings outside `${{ ... }}`, multi-line plain scalars, unclosed quotes,
 * duplicate keys, and unsupported double-quoted escapes; preserves `#` inside block scalars verbatim.
 */
function parseWorkflowYaml(raw) {
  if (typeof raw !== "string") throw new Error("workflow source must be a string");
  if (raw.startsWith("\uFEFF")) throw new Error("YAML must not start with UTF-8 BOM");
  const normalized = raw.replaceAll("\r\n", "\n");
  if (normalized.includes("\r")) throw new Error("YAML must not contain lone carriage returns");
  const lines = normalized.split("\n");
  let index = 0;

  function peekContentLine() {
    while (index < lines.length) {
      const line = lines[index];
      const lineNumber = index + 1;
      const indent = leadingSpaceIndent(line, lineNumber);
      const rest = line.slice(indent);
      if (rest.length === 0) {
        index += 1;
        continue;
      }
      if (indent === 0 && /^(?:---|\.\.\.)(?:\s|$)/u.test(rest)) {
        throw new Error(`YAML line ${lineNumber}: document marker is forbidden`);
      }
      const stripped = stripInlineComment(rest, lineNumber);
      if (stripped.length === 0) {
        index += 1;
        continue;
      }
      if (/^\?(?:\s|$)/u.test(stripped)) {
        throw new Error(`YAML line ${lineNumber}: explicit key syntax is forbidden`);
      }
      return { lineNumber, indent, content: stripped };
    }
    return null;
  }

  function parseBlockScalar(header, parentIndent, lineNumber) {
    const style = header[0];
    const chomp = header.slice(1);
    const collected = [];
    let blockIndent = -1;
    while (index < lines.length) {
      const rawLine = lines[index];
      const currentLineNo = index + 1;
      if (rawLine.trim() === "") {
        collected.push({ blank: true, text: "" });
        index += 1;
        continue;
      }
      const lineIndent = leadingSpaceIndent(rawLine, currentLineNo);
      if (lineIndent <= parentIndent) break;
      if (blockIndent === -1) blockIndent = lineIndent;
      if (lineIndent < blockIndent) {
        throw new Error(`YAML line ${currentLineNo}: inconsistent block scalar indentation`);
      }
      collected.push({ blank: false, text: rawLine.slice(blockIndent) });
      index += 1;
    }
    if (blockIndent === -1) return "";
    let trailingBlankCount = 0;
    while (collected.length > 0 && collected.at(-1).blank) {
      collected.pop();
      trailingBlankCount += 1;
    }
    const contentLines = collected.map((entry) => (entry.blank ? "" : entry.text));
    let value;
    if (style === "|") {
      value = contentLines.join("\n");
    } else {
      const parts = [];
      for (let i = 0; i < contentLines.length; i += 1) {
        if (i === 0) parts.push(contentLines[i]);
        else if (contentLines[i] === "" || contentLines[i - 1] === "") parts.push(`\n${contentLines[i]}`);
        else parts.push(` ${contentLines[i]}`);
      }
      value = parts.join("");
    }
    if (chomp === "+") return `${value}\n${"\n".repeat(trailingBlankCount)}`;
    if (chomp === "-") return value;
    return `${value}\n`;
  }

  function assignKey(target, key, value, lineNumber) {
    if (Object.hasOwn(target, key)) {
      throw new Error(`YAML line ${lineNumber}: duplicate mapping key "${key}"`);
    }
    target[key] = value;
  }

  function parseValue(tail, parentIndent, lineNumber) {
    const trimmed = tail.trim();
    if (/^[|>][+-]?$/u.test(trimmed)) {
      return parseBlockScalar(trimmed, parentIndent, lineNumber);
    }
    if (trimmed === "") {
      const next = peekContentLine();
      if (!next || next.indent <= parentIndent) return null;
      return parseNode(next.indent);
    }
    const scalar = parseScalar(trimmed, lineNumber);
    const next = peekContentLine();
    if (next && next.indent > parentIndent) {
      throw new Error(`YAML line ${next.lineNumber}: unexpected nested content or multi-line plain scalar`);
    }
    return scalar;
  }

  function parseMapping(expectedIndent, initialEntry) {
    const map = newMapObject();
    if (initialEntry) {
      const colon = findMappingColon(initialEntry.content, initialEntry.lineNumber);
      if (colon === -1) {
        throw new Error(`YAML line ${initialEntry.lineNumber}: expected mapping key: value`);
      }
      const key = parseMappingKey(initialEntry.content.slice(0, colon), initialEntry.lineNumber);
      const tail = initialEntry.content.slice(colon + 1);
      assignKey(map, key, parseValue(tail, expectedIndent, initialEntry.lineNumber), initialEntry.lineNumber);
    }
    while (true) {
      const next = peekContentLine();
      if (!next || next.indent < expectedIndent) break;
      if (next.indent > expectedIndent) {
        throw new Error(`YAML line ${next.lineNumber}: unexpected indentation`);
      }
      if (/^-(?:\s|$)/u.test(next.content)) {
        throw new Error(`YAML line ${next.lineNumber}: unexpected sequence item inside mapping`);
      }
      index += 1;
      const colon = findMappingColon(next.content, next.lineNumber);
      if (colon === -1) {
        throw new Error(`YAML line ${next.lineNumber}: expected mapping key: value`);
      }
      const key = parseMappingKey(next.content.slice(0, colon), next.lineNumber);
      const tail = next.content.slice(colon + 1);
      assignKey(map, key, parseValue(tail, expectedIndent, next.lineNumber), next.lineNumber);
    }
    return map;
  }

  function parseSequence(expectedIndent) {
    const items = [];
    while (true) {
      const next = peekContentLine();
      if (!next || next.indent < expectedIndent) break;
      if (next.indent > expectedIndent) {
        throw new Error(`YAML line ${next.lineNumber}: unexpected indentation inside sequence`);
      }
      if (!/^-(?:\s|$)/u.test(next.content)) {
        throw new Error(`YAML line ${next.lineNumber}: expected sequence item`);
      }
      index += 1;
      const afterDash = next.content.slice(1);
      if (afterDash.trim() === "") {
        const nested = peekContentLine();
        if (!nested || nested.indent <= expectedIndent) items.push(null);
        else items.push(parseNode(nested.indent));
        continue;
      }
      const spacesAfterDash = afterDash.length - afterDash.trimStart().length;
      const itemIndent = expectedIndent + 1 + spacesAfterDash;
      const itemContent = afterDash.slice(spacesAfterDash);
      const colon = findMappingColon(itemContent, next.lineNumber);
      if (colon !== -1 && !itemContent.startsWith('"') && !itemContent.startsWith("'")) {
        items.push(parseMapping(itemIndent, { lineNumber: next.lineNumber, content: itemContent }));
      } else {
        const scalar = parseScalar(itemContent, next.lineNumber);
        const follow = peekContentLine();
        if (follow && follow.indent > expectedIndent) {
          throw new Error(`YAML line ${follow.lineNumber}: multi-line plain scalar is forbidden`);
        }
        items.push(scalar);
      }
    }
    return items;
  }

  function parseNode(expectedIndent) {
    const next = peekContentLine();
    if (!next) return null;
    if (next.indent !== expectedIndent) {
      throw new Error(`YAML line ${next.lineNumber}: unexpected indentation (expected ${expectedIndent}, got ${next.indent})`);
    }
    if (/^-(?:\s|$)/u.test(next.content)) return parseSequence(expectedIndent);
    return parseMapping(expectedIndent);
  }

  const rootNode = parseNode(0);
  if (peekContentLine() !== null) {
    throw new Error(`YAML line ${index + 1}: trailing unparsed content`);
  }
  return rootNode;
}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactKeys = (obj, expected) => {
  if (!isRecord(obj)) return false;
  const actual = Object.keys(obj).sort();
  const wanted = [...expected].sort();
  return JSON.stringify(actual) === JSON.stringify(wanted);
};
const hasAllowedKeys = (obj, allowed) => isRecord(obj) && Object.keys(obj).every((key) => allowed.has(key));

function collectSecretFindings(node, path, refs, violations) {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      collectSecretFindings(node[i], `${path}[${i}]`, refs, violations);
    }
    return;
  }
  if (typeof node === "string") {
    if (/\bsecrets\s*\[/iu.test(node) || /\btoJSON\s*\(\s*secrets\s*\)/iu.test(node)) {
      violations.push(`${path}: forbidden dynamic secrets access`);
    }
    for (const match of node.matchAll(/\bsecrets\s*\.\s*([A-Za-z0-9_]+)/giu)) {
      refs.push({ path, name: match[1] });
    }
    return;
  }
  if (isRecord(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (/\bsecrets\s*\[/iu.test(key) || /\btoJSON\s*\(\s*secrets\s*\)/iu.test(key)) {
        violations.push(`${path}.${key}: forbidden dynamic secrets access in key`);
      }
      for (const match of key.matchAll(/\bsecrets\s*\.\s*([A-Za-z0-9_]+)/giu)) {
        refs.push({ path: `${path}.${key} (key)`, name: match[1] });
      }
      collectSecretFindings(value, `${path}.${key}`, refs, violations);
    }
  }
}

function isSafeRunCommand(command) {
  return typeof command === "string" && !UNSAFE_RUN_PATTERNS.some((pattern) => pattern.test(command));
}

function validateStepList(steps, { expectedCheckoutRef, expectedRuns, deployStepIdx = -1 }) {
  const expectedTotal = 2 + expectedRuns.length;
  if (!Array.isArray(steps) || steps.length !== expectedTotal) return false;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (!hasAllowedKeys(step, ALLOWED_STEP_KEYS)) return false;
    const isDeployStep = i === deployStepIdx;
    if (!isDeployStep && (Object.hasOwn(step, "env") || Object.hasOwn(step, "working-directory"))) {
      return false;
    }
    if (Object.hasOwn(step, "name") && (typeof step.name !== "string" || step.name.trim().length === 0)) {
      return false;
    }
    if (i < 2) {
      if (Object.hasOwn(step, "run") || typeof step.uses !== "string" || !allowedUsesAllowlist.has(step.uses)) {
        return false;
      }
      if (i === 0) {
        if (step.uses !== checkoutAction) return false;
        if (!hasExactKeys(step.with, ["persist-credentials", "ref"])) return false;
        if (step.with["persist-credentials"] !== false || step.with.ref !== expectedCheckoutRef) return false;
      } else {
        if (step.uses !== setupNodeAction) return false;
        if (!hasExactKeys(step.with, ["node-version-file", "package-manager-cache"])) return false;
        if (step.with["node-version-file"] !== ".node-version" || step.with["package-manager-cache"] !== false) return false;
      }
      continue;
    }
    if (Object.hasOwn(step, "uses") || Object.hasOwn(step, "with")) return false;
    const expectedCommand = expectedRuns[i - 2];
    if (typeof step.run !== "string" || step.run !== expectedCommand || !isSafeRunCommand(step.run)) {
      return false;
    }
    if (isDeployStep) {
      if (step["working-directory"] !== "apps/marketing-web") return false;
      if (!hasExactKeys(step.env, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"])) return false;
      if (step.env.CLOUDFLARE_API_TOKEN !== "${{ secrets.CLOUDFLARE_API_TOKEN }}") return false;
      if (step.env.CLOUDFLARE_ACCOUNT_ID !== "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}") return false;
    }
  }
  return true;
}

export function marketingDeployIsEligible(eventName, ref) {
  return eventName === "push" && ref === "refs/heads/main";
}

export function marketingWorkflowPassesPolicy(rawWorkflow, readme) {
  if (!expectedPnpmVersion) return false;
  let ast;
  try {
    ast = parseWorkflowYaml(rawWorkflow);
  } catch {
    return false;
  }
  if (!hasExactKeys(ast, ["concurrency", "env", "jobs", "name", "on", "permissions"])) return false;
  if (ast.name !== "marketing-web") return false;
  if (!hasExactKeys(ast.concurrency, ["cancel-in-progress", "group"])) return false;
  if (ast.concurrency.group !== "${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}") return false;
  if (ast.concurrency["cancel-in-progress"] !== "${{ github.event_name == 'pull_request' }}") return false;
  if (!hasExactKeys(ast.permissions, ["contents"]) || ast.permissions.contents !== "read") return false;
  if (!hasExactKeys(ast.env, ["CI"]) || ast.env.CI !== true) return false;

  if (!hasExactKeys(ast.on, ["pull_request", "push", "workflow_dispatch"])) return false;
  if (ast.on.workflow_dispatch !== null) return false;
  if (!hasExactKeys(ast.on.pull_request, ["paths"])) return false;
  if (!hasExactKeys(ast.on.push, ["branches", "paths"])) return false;
  if (JSON.stringify(ast.on.push.branches) !== JSON.stringify(["main"])) return false;
  const prPaths = ast.on.pull_request.paths;
  const pushPaths = ast.on.push.paths;
  if (
    !Array.isArray(prPaths)
    || !Array.isArray(pushPaths)
    || prPaths.some((p) => typeof p !== "string" || p.length === 0)
    || new Set(prPaths).size !== prPaths.length
    || JSON.stringify(prPaths) !== JSON.stringify(pushPaths)
    || !REQUIRED_WORKFLOW_PATHS.every((required) => pushPaths.includes(required))
  ) {
    return false;
  }

  if (!hasExactKeys(ast.jobs, ["check", "deploy"])) return false;
  const { check, deploy } = ast.jobs;
  if (!hasExactKeys(check, ["name", "runs-on", "steps", "timeout-minutes"])) return false;
  if (typeof check.name !== "string" || check.name.trim().length === 0) return false;
  if (check["runs-on"] !== "ubuntu-24.04" || check["timeout-minutes"] !== 15) return false;

  if (!hasExactKeys(deploy, ["environment", "if", "name", "needs", "runs-on", "steps", "timeout-minutes"])) return false;
  if (typeof deploy.name !== "string" || deploy.name.trim().length === 0) return false;
  if (deploy["runs-on"] !== "ubuntu-24.04" || deploy["timeout-minutes"] !== 15) return false;
  if (deploy.needs !== "check") return false;
  if (deploy.environment !== "marketing-production") return false;
  if (deploy.if !== "${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}") return false;

  const deployStepIdx = 2 + EXPECTED_DEPLOY_RUN_COMMANDS.length - 1;
  if (
    !validateStepList(check.steps, {
      expectedCheckoutRef: "${{ github.event.pull_request.head.sha || github.sha }}",
      expectedRuns: EXPECTED_CHECK_RUN_COMMANDS,
    })
  ) {
    return false;
  }
  if (
    !validateStepList(deploy.steps, {
      expectedCheckoutRef: "${{ github.sha }}",
      expectedRuns: EXPECTED_DEPLOY_RUN_COMMANDS,
      deployStepIdx,
    })
  ) {
    return false;
  }

  const secretRefs = [];
  const secretViolations = [];
  collectSecretFindings(ast, "$", secretRefs, secretViolations);
  if (secretViolations.length > 0 || secretRefs.length !== 2) return false;
  const allowedPaths = new Map([
    [`$.jobs.deploy.steps[${deployStepIdx}].env.CLOUDFLARE_API_TOKEN`, "CLOUDFLARE_API_TOKEN"],
    [`$.jobs.deploy.steps[${deployStepIdx}].env.CLOUDFLARE_ACCOUNT_ID`, "CLOUDFLARE_ACCOUNT_ID"],
  ]);
  for (const ref of secretRefs) {
    if (allowedPaths.get(ref.path) !== ref.name) return false;
    allowedPaths.delete(ref.path);
  }
  if (allowedPaths.size !== 0) return false;

  const unsupportedReadmeClaim = /idempotent(?:ly)?\s+(?:Pages\s+)?project\s+creat|Cloudflare never builds the repo|production[- ]ready|Cloudflare\s+(?:project|account|API|Pages|deployment)\b[^.\n]*(?:is|are|has|have|exists|available|configured|verified|bound|authorized|accepted|served|serving)\b|(?:rollback|monitoring|incident response)\b[^.\n]*(?:is|are|has|have|exists|available|configured|exercised|ready)\b/iu;
  return !unsupportedReadmeClaim.test(readme)
    && [
      "GitHub protected-main/review rules",
      "environment protection/approval",
      "Cloudflare project identity",
      "artifact acceptance and serving",
      "rollback, monitoring, and incident response",
    ].every((limitation) => readme.includes(limitation));
}

function makePngBuffer(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "latin1");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeIcoBuffer() {
  const buf = Buffer.alloc(22);
  buf.writeUInt16LE(0, 0);
  buf.writeUInt16LE(1, 2);
  buf.writeUInt16LE(1, 4);
  return buf;
}

function routeKeysFromRoutesTs() {
  const source = read("apps/marketing-web/src/data/routes.ts");
  const block = source.match(/const definitions = \{([\s\S]*?)\n\} as const satisfies/u)?.[1] ?? "";
  return [...block.matchAll(/^  (?:"([^"]+)"|([a-z-]+)):\s*\{/gmu)].map((m) => m[1] ?? m[2]);
}

function createSyntheticSite({ publicOrigin = "https://gooddealer.com" } = {}) {
  const files = new Map();
  const keys = routeKeysFromRoutesTs();
  const sitemapEntries = [];
  const sampleFeedEntryId = "entry-2026-12-25";

  for (const key of keys) {
    const enPath = key === "home" ? "/" : `/${key}`;
    const zhPath = `/zh${enPath}`;
    for (const [locale, pagePath, file] of [
      ["en", enPath, key === "home" ? "index.html" : `${key}.html`],
      ["zh", zhPath, key === "home" ? "zh/index.html" : `zh/${key}.html`],
    ]) {
      const isEn = locale === "en";
      const htmlLang = isEn ? "en" : "zh-Hans";
      const reciprocal = isEn ? zhPath : enPath;
      const feedPath = isEn ? "/feed.xml" : "/zh/feed.xml";
      const pageUrl = `${publicOrigin}${pagePath}`;
      const changelogId = key === "changelog" ? ` id="${sampleFeedEntryId}"` : "";
      const homePricingBlock = key === "home"
        ? `<p>Sample portfolio valuation $899 with floor $1.</p><ul class="plans" data-commercial-prices><li data-plan="monthly"><p>$9.80</p><ul class="features"><li>All features</li></ul></li><li data-plan="annual"><p>$98</p><ul class="features"><li>Two devices</li></ul></li><li data-plan="ten-year"><p>$498</p></li></ul>`
        : "";
      const html = `<!doctype html><html lang="${htmlLang}"><head><meta charset="utf-8"><link rel="canonical" href="${pageUrl}"><link rel="alternate" hreflang="en" href="${publicOrigin}${enPath}"><link rel="alternate" hreflang="zh-Hans" href="${publicOrigin}${zhPath}"><link rel="alternate" hreflang="x-default" href="${publicOrigin}${enPath}"><link rel="alternate" type="application/atom+xml" href="${feedPath}"><meta name="twitter:card" content="summary_large_image"><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": [{ "@type": "Organization", "@id": `${publicOrigin}/#organization` }] })}</script></head><body><svg><symbol id="gd-ic-check" viewBox="0 0 24 24"></symbol></svg><header><a href="${reciprocal}">Locale</a></header><main><h1 id="main-heading" tabindex="-1">Title</h1><section${changelogId}>${homePricingBlock}<svg><use href="#gd-ic-check"></use></svg></section></main><footer>Footer</footer></body></html>`;
      files.set(file, html);
      sitemapEntries.push(
        `  <url>\n    <loc>${pageUrl}</loc>\n    <lastmod>2026-12-26</lastmod>\n    <xhtml:link rel="alternate" hreflang="en" href="${publicOrigin}${enPath}"/>\n    <xhtml:link rel="alternate" hreflang="zh-Hans" href="${publicOrigin}${zhPath}"/>\n    <xhtml:link rel="alternate" hreflang="x-default" href="${publicOrigin}${enPath}"/>\n  </url>`,
      );
    }
  }

  files.set(
    "404.html",
    `<!doctype html><html lang="en"><head><meta name="robots" content="noindex, nofollow"></head><body><svg><symbol id="gd-ic-check" viewBox="0 0 24 24"></symbol></svg><header>H</header><main><h1 id="main-heading" tabindex="-1">404</h1></main><footer>F</footer></body></html>`,
  );
  files.set(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapEntries.join("\n")}\n</urlset>`,
  );
  files.set("robots.txt", `Sitemap: ${publicOrigin}/sitemap.xml\n`);
  files.set(
    "feed.xml",
    `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en"><link href="${publicOrigin}/changelog"/><entry><link href="${publicOrigin}/changelog#${sampleFeedEntryId}"/><published>2026-12-25T00:00:00Z</published></entry></feed>`,
  );
  files.set(
    "zh/feed.xml",
    `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-Hans"><link href="${publicOrigin}/zh/changelog"/><entry><link href="${publicOrigin}/zh/changelog#${sampleFeedEntryId}"/><published>2026-12-25T00:00:00Z</published></entry></feed>`,
  );
  files.set("_headers", read("apps/marketing-web/public/_headers"));
  files.set("site.webmanifest", read("apps/marketing-web/public/site.webmanifest"));
  for (const family of ["home", "products", "platforms", "pricing", "security", "guides"]) {
    for (const locale of ["en", "zh"]) {
      files.set(`og/og-${family}-${locale}.png`, makePngBuffer(1200, 630));
    }
  }
  files.set("og/logo-512.png", makePngBuffer(512, 512));
  files.set("favicon-48.png", makePngBuffer(48, 48));
  files.set("favicon-192.png", makePngBuffer(192, 192));
  files.set("apple-touch-icon.png", makePngBuffer(180, 180));
  files.set("favicon.ico", makeIcoBuffer());
  files.set("favicon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  return files;
}

const workflow = read(".github/workflows/marketing-web.yml");
const readme = read("apps/marketing-web/README.md");
const astroConfig = read("apps/marketing-web/astro.config.mjs");

test("marketing workflow permits only a main push to reach deployment and gates both jobs", () => {
  assert.equal(marketingWorkflowPassesPolicy(workflow, readme), true);
  assert.match(astroConfig, /assetsInlineLimit:\s*0/u);
  assert.match(astroConfig, /inlineStylesheets:\s*"never"/u);
  for (const [eventName, ref] of [
    ["workflow_dispatch", "refs/heads/main"],
    ["workflow_dispatch", "refs/heads/unreviewed"],
    ["pull_request", "refs/pull/1/merge"],
    ["push", "refs/heads/preview"],
    ["push", "refs/tags/v1.0.0"],
    ["push", "0123456789abcdef0123456789abcdef01234567"],
  ]) assert.equal(marketingDeployIsEligible(eventName, ref), false, `${eventName} ${ref}`);
  assert.equal(marketingDeployIsEligible("push", "refs/heads/main"), true);

  const parsed = parseWorkflowYaml(workflow);
  assert.equal(parsed.jobs.check.steps.length, 16);
  assert.equal(parsed.jobs.deploy.steps.length, 8);
});

test("parseWorkflowYaml preserves literal # inside block scalars and decodes single-quoted escapes", () => {
  const parsed = parseWorkflowYaml([
    "run: |",
    "  # not a comment",
    "  echo 'it''s # literal'",
    "note: 'a''b'",
  ].join("\n"));
  assert.equal(parsed.run, "# not a comment\necho 'it''s # literal'\n");
  assert.equal(parsed.note, "a'b");

  for (const [label, badYaml] of [
    ["UTF-8 BOM", "\uFEFFname: marketing-web\n"],
    ["document start marker", "---\nname: marketing-web\n"],
    ["document end marker", "name: marketing-web\n...\n"],
    ["tab indentation", "env:\n\tCI: true\n"],
    ["unicode whitespace indentation", "env:\n\u00A0\u00A0CI: true\n"],
    ["YAML anchor", "env:\n  CI: &a true\n"],
    ["YAML alias", "env:\n  CI: *a\n"],
    ["merge key", "env:\n  <<: base\n"],
    ["YAML tag", "name: !!str marketing-web\n"],
    ["explicit key", "? name\n: marketing-web\n"],
    ["flow mapping", "on:\n  workflow_dispatch: {}\n"],
    ["duplicate key", "permissions:\n  contents: read\n  contents: write\n"],
    ["unclosed quote", 'name: "marketing-web\n'],
    ["unicode escape", 'name: "\\u0073ecrets.EXTRA"\n'],
    ["hex escape", 'name: "\\x41"\n'],
    ["unrecognized escape", 'name: "\\q"\n'],
    ["multi-line plain scalar", "name: marketing\n  continued\n"],
  ]) {
    assert.throws(() => parseWorkflowYaml(badYaml), undefined, label);
  }
});

test("workflow policy rejects closed-world AST, provenance, secret, shell, and path mutations", () => {
  const mutations = [
    ["missing stylesheet formatting step", (s) => s.replace("      - name: Check stylesheet formatting\n        run: pnpm format:check\n", "")],
    ["manual deployment", (s) => s.replace("github.ref == 'refs/heads/main'", "github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'")],
    ["PR deployment", (s) => s.replace("github.event_name == 'push'", "github.event_name == 'pull_request'")],
    ["tag deployment", (s) => s.replace("github.ref == 'refs/heads/main'", "startsWith(github.ref, 'refs/tags/')")],
    ["non-main deployment", (s) => s.replace("github.ref == 'refs/heads/main'", "startsWith(github.ref, 'refs/heads/')")],
    ["dispatch inputs", (s) => s.replace("  workflow_dispatch:\n", "  workflow_dispatch:\n    inputs:\n      branch:\n        required: true\n")],
    ["workflow_dispatch flow mapping", (s) => s.replace("  workflow_dispatch:\n", "  workflow_dispatch: {}\n")],
    ["missing deploy checkout ref", (s) => s.replace("          ref: ${{ github.sha }}\n", "")],
    ["branch deploy checkout", (s) => s.replace("ref: ${{ github.sha }}", "ref: refs/heads/main")],
    ["caller-controlled deploy checkout", (s) => s.replace("ref: ${{ github.sha }}", "ref: ${{ github.event.inputs.ref }}")],
    ["checkout credentials", (s) => s.replace("persist-credentials: false", "persist-credentials: true")],
    ["extra with.repository", (s) => s.replace("          persist-credentials: false\n", "          persist-credentials: false\n          repository: evil/repo\n")],
    ["extra with.registry-url", (s) => s.replace("          package-manager-cache: false\n", "          package-manager-cache: false\n          registry-url: https://evil.invalid\n")],
    ["extra permissions", (s) => s.replace("permissions:\n  contents: read", "permissions:\n  contents: read\n  actions: write")],
    ["job-level 4-space permissions", (s) => s.replace("    needs: check\n", "    needs: check\n    permissions:\n      contents: write\n")],
    ["jobs.deploy.secrets inherit", (s) => s.replace("    needs: check\n", "    needs: check\n    secrets: inherit\n")],
    ["jobs.check.runs-on self-hosted", (s) => s.replace("    runs-on: ubuntu-24.04\n", "    runs-on: self-hosted\n")],
    ["jobs.check.if", (s) => s.replace("    timeout-minutes: 15\n", "    timeout-minutes: 15\n    if: ${{ true }}\n")],
    ["jobs.check.strategy", (s) => s.replace("    timeout-minutes: 15\n", "    timeout-minutes: 15\n    strategy:\n      matrix:\n        node: [22]\n")],
    ["on.push.paths-ignore", (s) => s.replace("    branches: [main]\n", "    branches: [main]\n    paths-ignore:\n      - docs/**\n")],
    ["mutated concurrency", (s) => s.replace("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", "cancel-in-progress: true")],
    ["missing environment marketing-production", (s) => s.replace("    environment: marketing-production\n", "")],
    ["global secret", (s) => s.replace("env:\n  CI: true", "env:\n  CI: true\n  FORGED: ${{ secrets.CLOUDFLARE_API_TOKEN }}")],
    ["forbidden env on non-deploy step", (s) => s.replace("      - name: Check module boundaries\n", "      - name: Check module boundaries\n        env:\n          FOO: bar\n")],
    ["forbidden working-directory on non-deploy step", (s) => s.replace("      - name: Check module boundaries\n", "      - name: Check module boundaries\n        working-directory: scripts\n")],
    ["named step with unpinned uses", (s) => s.replace(`      - uses: ${checkoutAction}`, "      - name: Checkout\n        uses: actions/checkout@v4")],
    ["unnamed run step", (s) => s.replace("      - name: Check module boundaries\n        run: node scripts/check-boundaries.mjs", "      - run: echo injected")],
    ["case-insensitive SECRETS.EXTRA", (s) => s.replace("env:\n  CI: true", "env:\n  CI: true\n  X: ${{ SECRETS.EXTRA }}")],
    ["case-insensitive Secrets.CLOUDFLARE_API_TOKEN", (s) => s.replace("env:\n  CI: true", "env:\n  CI: true\n  X: ${{ Secrets.CLOUDFLARE_API_TOKEN }}")],
    ["case-insensitive sEcReTs bracket access", (s) => s.replace("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}", "CLOUDFLARE_API_TOKEN: ${{ sEcReTs['X'] }}")],
    ["double-quoted unicode escape secrets", (s) => s.replace("env:\n  CI: true", 'env:\n  CI: true\n  X: "\\u0073ecrets.EXTRA"')],
    ["toJSON secrets dump", (s) => s.replace("env:\n  CI: true", "env:\n  CI: true\n  ALL: ${{ toJSON(secrets) }}")],
    ["duplicate mapping key", (s) => s.replace("permissions:\n  contents: read", "permissions:\n  contents: read\n  contents: read")],
    ["secret echo", (s) => s.replace(`run: ${FIXED_MARKETING_DEPLOY_COMMAND}`, `run: |\n          ${FIXED_MARKETING_DEPLOY_COMMAND}\n          echo "$CLOUDFLARE_API_TOKEN"`)],
    ["run ref variable", (s) => s.replace("run: pnpm --filter @gooddealer/marketing-web build", "run: >-\n          echo $GITHUB_REF\n          pnpm --filter @gooddealer/marketing-web build")],
    ["input to shell", (s) => s.replace("--branch main", "--branch ${{ inputs.branch }}")],
    ["command substitution", (s) => s.replace("deploy dist", "deploy $(pwd)/dist")],
    ["target directory", (s) => s.replace("deploy dist", "deploy output")],
    ["target project", (s) => s.replace("--project-name gooddealer-marketing", "--project-name caller-selected")],
    ["target branch", (s) => s.replace("--branch main", "--branch preview")],
    ["project creation", (s) => s.replace(`run: ${FIXED_MARKETING_DEPLOY_COMMAND}`, `run: |\n          pnpm exec wrangler pages project create gooddealer-marketing\n          ${FIXED_MARKETING_DEPLOY_COMMAND}`)],
    ["generic masking", (s) => s.replace(FIXED_MARKETING_DEPLOY_COMMAND, `${FIXED_MARKETING_DEPLOY_COMMAND} || true`)],
    ["shell error masking", (s) => s.replace(FIXED_MARKETING_DEPLOY_COMMAND, `set +e\n          ${FIXED_MARKETING_DEPLOY_COMMAND}`)],
    ["workflow error masking", (s) => s.replace("timeout-minutes: 15", "timeout-minutes: 15\n    continue-on-error: true")],
    ["artifact promotion", (s) => s.replace("      - name: Build @gooddealer/marketing-web\n        run: pnpm --filter @gooddealer/marketing-web build", "      - uses: actions/download-artifact@v7\n      - name: Build @gooddealer/marketing-web\n        run: pnpm --filter @gooddealer/marketing-web build")],
    ["missing check dependency", (s) => s.replace("    needs: check\n", "")],
    ["mutated run command", (s) => s.replace("node scripts/check-boundaries.mjs", "node --version")],
    ["comment-smuggled command", (s) => s.replace("run: node scripts/marketing-web-output-policy.mjs", "run: # node scripts/marketing-web-output-policy.mjs")],
    ["intervening step before deploy", (s) => s.replace("      - name: Deploy to Cloudflare Pages\n", "      - name: Mutate dist\n        run: echo ok\n      - name: Deploy to Cloudflare Pages\n")],
    ["missing deploy working-directory", (s) => s.replace("        working-directory: apps/marketing-web\n", "")],
    ["pnpm version mismatch", (s) => s.replace(`pnpm@${expectedPnpmVersion}`, "pnpm@9.0.0")],
    ["declare -p", (s) => s.replace("node scripts/check-boundaries.mjs", "declare -p")],
    ["compgen -e", (s) => s.replace("node scripts/check-boundaries.mjs", "compgen -e")],
    ["/proc/self/environ", (s) => s.replace("node scripts/check-boundaries.mjs", "cat /proc/self/environ")],
    ["os.environ", (s) => s.replace("node scripts/check-boundaries.mjs", "python3 -c os.environ")],
    ["awk ENVIRON", (s) => s.replace("node scripts/check-boundaries.mjs", "awk 'BEGIN{print ENVIRON[\"X\"]}'")],
    ["bare printenv", (s) => s.replace("node scripts/check-boundaries.mjs", "printenv")],
    ["bare env", (s) => s.replace("node scripts/check-boundaries.mjs", "env")],
    ["bare set", (s) => s.replace("node scripts/check-boundaries.mjs", "set")],
    ["GITHUB_ENV write", (s) => s.replace("node scripts/check-boundaries.mjs", "echo FOO=1 >> GITHUB_ENV")],
    ["BOM prefix", (s) => `\uFEFF${s}`],
    ["document marker prefix", (s) => `---\n${s}`],
    ["anchor injection", (s) => s.replace("  CI: true", "  CI: &ci true")],
    ["alias injection", (s) => s.replace("  CI: true", "  CI: *ci")],
    ["tab indentation", (s) => s.replace("  CI: true", "\tCI: true")],
    ...REQUIRED_WORKFLOW_PATHS.map((p) => [
      `missing path ${p}`,
      (s) => s.replaceAll(`      - ${p}\n`, ""),
    ]),
  ];

  for (const [name, mutate] of mutations) {
    assert.equal(marketingWorkflowPassesPolicy(mutate(workflow), readme), false, name);
  }

  for (const cmd of [
    "declare -p",
    "compgen -e",
    "cat /proc/self/environ",
    "python3 -c 'import os; os.environ'",
    "awk 'BEGIN{print ENVIRON[\"HOME\"]}'",
    "printenv",
    "env",
    "set",
    "echo X=1 >> GITHUB_ENV",
  ]) {
    assert.equal(isSafeRunCommand(cmd), false, `defense-in-depth regex should reject: ${cmd}`);
  }
});

test("README rejects unsupported provider, rollback, and monitoring claims", () => {
  for (const claim of [
    "\nCloudflare project is configured.\n",
    "\nRollback is available.\n",
    "\nMonitoring is configured.\n",
    "\nThe Pages project has idempotent project creation.\n",
  ]) assert.equal(marketingWorkflowPassesPolicy(workflow, `${readme}${claim}`), false, claim);
});

test("marketingOutputErrors, marketingHeadersErrors, and marketingSourceErrors enforce strict CSP, manifest, commercial, and sink guards", () => {
  const preRelease = { stage: "pre-release", publicOrigin: "https://gooddealer.com", accountOrigin: null, checkoutOpen: false, installersPublished: false, sellerDisclosed: false };
  const sampleCases = [
    ["inline style attr", new Map([["index.html", '<p style="color:red">hi</p>']]), /inline style attribute/u],
    ["inline style tag", new Map([["index.html", "<style>body{}</style>"]]), /inline <style>/u],
    ["inline exec script", new Map([["index.html", "<script>alert(1)</script>"]]), /inline executable <script>/u],
    ["event handler", new Map([["index.html", '<button onclick="x()"></button>']]), /inline event handler/u],
    ["undeclared origin", new Map([["index.html", '<a href="https://example.invalid">x</a>']]), /undeclared navigable origin/u],
    ["missing html target", new Map([["index.html", '<a href="/missing">x</a>']]), /missing local target/u],
    ["missing anchor", new Map([["index.html", '<a href="/other#nope">x</a>'], ["other.html", '<h1 id="ok">ok</h1>']]), /missing anchor/u],
    ["dangling jsonld id", new Map([["index.html", '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","@id":"https://gooddealer.com/#organization"},{"@type":"WebPage","about":{"@id":"https://gooddealer.com/#software"}}]}</script>']]), /dangling JSON-LD @id/u],
    ["external svg use", new Map([["index.html", '<svg><use href="/icons.svg#a"></use></svg>']]), /same-document symbol/u],
    ["missing svg symbol", new Map([["index.html", '<svg><use href="#gd-ic-missing"></use></svg>']]), /missing target #gd-ic-missing/u],
    ["base element", new Map([["index.html", '<base href="https://evil.invalid/">']]), /forbidden <base>/u],
    ["iframe srcdoc", new Map([["index.html", '<iframe srcdoc="<p>x</p>"></iframe>']]), /forbidden <iframe srcdoc>/u],
    ["js eval sink", new Map([["index.html", "<p>ok</p>"], ["app.js", "eval('1')"]]), /unsafe dynamic style or code execution/u],
    ["js setAttribute style", new Map([["index.html", "<p>ok</p>"], ["app.js", "el.setAttribute('style', 'color:red')"]]), /unsafe dynamic style or code execution/u],
    ["js setAttribute srcdoc", new Map([["index.html", "<p>ok</p>"], ["app.js", 'el.setAttribute("srcdoc", "<p>x</p>")']]), /DOM HTML sink/u],
    ["js bracket srcdoc", new Map([["index.html", "<p>ok</p>"], ["app.js", 'el["srcdoc"] = "<p>x</p>"']]), /DOM HTML sink/u],
    ["js setHTMLUnsafe", new Map([["index.html", "<p>ok</p>"], ["app.js", "el.setHTMLUnsafe('<p>x</p>')"]]), /DOM HTML sink/u],
    ["js parseHTMLUnsafe", new Map([["index.html", "<p>ok</p>"], ["app.js", "Document.parseHTMLUnsafe('<p>x</p>')"]]), /DOM HTML sink/u],
    ["js createContextualFragment", new Map([["index.html", "<p>ok</p>"], ["app.js", "range.createContextualFragment('<p>x</p>')"]]), /DOM HTML sink/u],
    ["disallowed mailto", new Map([["index.html", '<a href="mailto:other@example.com">x</a>']]), /disallowed mailto/u],
  ];
  for (const [label, files, pattern] of sampleCases) {
    const errors = marketingOutputErrors(files, { releaseSurface: preRelease, fullSite: false });
    assert.ok(errors.some((e) => pattern.test(e)), `${label}: ${errors.join("; ")}`);
  }

  // Real source and real _headers pass without requiring dist/.
  assert.deepEqual(marketingSourceErrors(readMarketingSource()), []);
  assert.deepEqual(marketingHeadersErrors(read("apps/marketing-web/public/_headers")), []);

  // Baseline synthetic fullSite passes with allowed $899/$1 outside data-commercial-prices.
  const baseSite = createSyntheticSite();
  assert.deepEqual(marketingOutputErrors(baseSite, { releaseSurface: preRelease, fullSite: true }), []);

  // Valid sizes: "any" on SVG icon passes manifest check.
  const withAnyIcon = new Map(baseSite);
  const baseManifest = JSON.parse(withAnyIcon.get("site.webmanifest"));
  withAnyIcon.set("site.webmanifest", JSON.stringify({
    ...baseManifest,
    icons: [...baseManifest.icons, { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" }],
  }));
  assert.deepEqual(marketingOutputErrors(withAnyIcon, { releaseSurface: preRelease, fullSite: true }), []);

  const fullSiteMutations = [
    ["banned phrase", (f) => f.set("index.html", f.get("index.html").replace("</main>", `<p>${MARKETING_BANNED_PHRASES[0][0]}</p></main>`)), /found banned phrase/u],
    ["missing manifest-src 'self'", (f) => f.set("_headers", f.get("_headers").replace(" manifest-src 'self';", "")), /CSP directive manifest-src/u],
    ["missing X-Frame-Options", (f) => f.set("_headers", f.get("_headers").replace("  X-Frame-Options: DENY\n", "")), /X-Frame-Options: DENY/u],
    ["missing manifest", (f) => f.delete("site.webmanifest"), /missing site\.webmanifest/u],
    ["invalid manifest json", (f) => f.set("site.webmanifest", "{bad"), /invalid JSON/u],
    ["empty manifest icons", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [] })), /non-empty array/u],
    ["external manifest icon", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [{ src: "https://cdn.invalid/icon.png", sizes: "192x192" }] })), /same-origin relative path/u],
    ["protocol-relative manifest icon", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [{ src: "//cdn.invalid/icon.png", sizes: "192x192" }] })), /same-origin relative path/u],
    ["data URI manifest icon", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [{ src: "data:image/png;base64,AA==", sizes: "192x192" }] })), /same-origin relative path/u],
    ["broken manifest icon", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [{ src: "/missing-192.png", sizes: "192x192" }] })), /missing emitted file/u],
    ["malformed manifest sizes", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [{ src: "/favicon-192.png", sizes: "192x" }] })), /malformed/u],
    ["mismatched manifest PNG dims", (f) => f.set("site.webmanifest", JSON.stringify({ icons: [{ src: "/favicon-192.png", sizes: "512x512" }] })), /does not match/u],
    ["dangling Atom fragment", (f) => f.set("feed.xml", f.get("feed.xml").replace("#entry-2026-12-25", "#missing-anchor")), /dangling Atom link fragment/u],
    ["unauthorized price in 2nd li after nested ul", (f) => f.set("index.html", f.get("index.html").replace('<li data-plan="annual"><p>$98</p>', '<li data-plan="annual"><p>$299</p>')), /unexpected commercial price \$299/u],
    ["missing data-commercial-prices", (f) => f.set("index.html", f.get("index.html").replace(" data-commercial-prices", "")), /missing <ul data-commercial-prices>/u],
    ["duplicate data-commercial-prices", (f) => f.set("index.html", f.get("index.html").replace("</main>", '<ul data-commercial-prices><li>$299</li></ul></main>')), /expected exactly 1 <ul data-commercial-prices>.*\$299/u],
    ["wrong HTML page count", (f) => f.delete("about.html"), /expected \d+ HTML pages/u],
    ["literal backtick", (f) => f.set("index.html", f.get("index.html").replace("</main>", "<p>`oops`</p></main>")), /literal backtick/u],
    ["zh second-person pronoun", (f) => f.set("zh/index.html", f.get("zh/index.html").replace("</main>", "<p>您好</p></main>")), /您\/你/u],
  ];

  for (const [label, mutate, pattern] of fullSiteMutations) {
    const mutated = new Map(baseSite);
    mutate(mutated);
    const errors = marketingOutputErrors(mutated, { releaseSurface: preRelease, fullSite: true });
    assert.ok(errors.some((e) => pattern.test(e)) || (label === "duplicate data-commercial-prices" && errors.some((e) => /expected exactly 1/u.test(e)) && errors.some((e) => /\$299/u.test(e))), `${label}: ${errors.join("; ")}`);
  }

  const sinkErrors = marketingSourceErrors(new Map([
    ["components/Bad.astro", "<div set:html={x} />"],
    ["scripts/bad.ts", "el.innerHTML = 'x';"],
    ["scripts/bad2.ts", 'el.setAttribute("srcdoc", "<p>x</p>");'],
    ["scripts/bad3.ts", 'el["srcdoc"] = "<p>x</p>";'],
  ]));
  assert.ok(sinkErrors.some((e) => e.includes("set:html")));
  assert.equal(sinkErrors.filter((e) => e.includes("DOM HTML sink")).length, 3);
});
