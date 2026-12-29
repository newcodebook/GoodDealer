import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  marketingOutputErrors,
  marketingSourceErrors,
  readMarketingOutput,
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
const count = (source, needle) => source.split(needle).length - 1;
const hasExactLines = (source, lines) => lines.every((line) => source.includes(line));
const endOfSource = "(?![\\s\\S])";
const allowedUsesAllowlist = new Set([checkoutAction, setupNodeAction]);

function stripYamlComments(source) {
  return source
    .split("\n")
    .map((line) => {
      let inSingle = false;
      let inDouble = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
        else if (ch === "#" && !inSingle && !inDouble && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
          return line.slice(0, i).trimEnd();
        }
      }
      return line;
    })
    .join("\n");
}

function jobBlock(source, name) {
  return source.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [A-Za-z][\\w-]*:\\n|${endOfSource})`, "m"))?.[1] ?? "";
}

function namedStep(job, name) {
  return job.match(new RegExp(`^      - name: ${name}\\n([\\s\\S]*?)(?=^      - |${endOfSource})`, "m"))?.[0] ?? "";
}

function checkoutStep(job) {
  return job.match(new RegExp(`^      - uses: actions/checkout@[^\\n]+\\n[\\s\\S]*?(?=^      - |${endOfSource})`, "m"))?.[0] ?? "";
}

function runBlocks(source) {
  const lines = source.split(/\r?\n/u);
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(/^(\s*)run:\s*(.*)$/u);
    if (!match) continue;
    const [, indentation, tail] = match;
    if (!/^[|>][+-]?$/u.test(tail.trim())) {
      blocks.push(tail.trim());
      continue;
    }
    const body = [];
    const indent = indentation.length;
    for (index += 1; index < lines.length; index += 1) {
      const next = lines[index];
      if (next.trim() && next.match(/^\s*/u)[0].length <= indent) {
        index -= 1;
        break;
      }
      body.push(next);
    }
    blocks.push(body.join("\n").trim());
  }
  return blocks;
}

function exactSecretReferences(source) {
  return [...source.matchAll(/\bsecrets\.([A-Z0-9_]+)/gu)].map((match) => match[1]);
}

export function marketingDeployIsEligible(eventName, ref) {
  return eventName === "push" && ref === "refs/heads/main";
}

export function marketingWorkflowPassesPolicy(rawWorkflow, readme) {
  const workflow = stripYamlComments(rawWorkflow);
  const check = jobBlock(workflow, "check");
  const deploy = jobBlock(workflow, "deploy");
  const deployStep = namedStep(deploy, "Deploy to Cloudflare Pages");
  const checkCheckout = checkoutStep(check);
  const deployCheckout = checkoutStep(deploy);
  const secrets = exactSecretReferences(workflow);
  const runs = runBlocks(workflow);
  const deployRuns = runBlocks(deployStep);
  const usesLines = [...workflow.matchAll(/^\s*-\s*uses:\s*(\S+)\s*$/gmu)].map((m) => m[1]);
  const pnpmInstallMatches = [...workflow.matchAll(/npm install --global pnpm@(\S+)/gu)].map((m) => m[1]);

  const topLevelPermissions = workflow.match(new RegExp(`^permissions:\\n([\\s\\S]*?)(?=^[A-Za-z][\\w-]*:|${endOfSource})`, "m"))?.[1] ?? "";
  const exactSecretEnvironment = /^        env:\n          CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}\n          CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}$/mu;
  const hasUnsafeRunContent = runs.some((run) => /\$\{\{|\b(?:github\.(?:event|ref|sha)|inputs\.)\b|\$\(|`|\$(?:\{)?[A-Za-z_][A-Za-z0-9_]*(?:\})?/u.test(run));
  const hasSecretDisclosure = runs.some((run) => /\b(?:echo|printf|printenv|env)\b[^\n]*(?:CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)|secrets\.)/iu.test(run));
  const hasMaskedRunFailure = runs.some((run) => /\|\||\bset\s+\+e\b/iu.test(run));
  const unsupportedReadmeClaim = /idempotent(?:ly)?\s+(?:Pages\s+)?project\s+creat|Cloudflare never builds the repo|production[- ]ready|Cloudflare\s+(?:project|account|API|Pages|deployment)\b[^.\n]*(?:is|are|has|have|exists|available|configured|verified|bound|authorized|accepted|served|serving)\b|(?:rollback|monitoring|incident response)\b[^.\n]*(?:is|are|has|have|exists|available|configured|exercised|ready)\b/iu;

  const uiTypecheckCmd = "pnpm --filter @gooddealer/ui typecheck";
  const uiTestCmd = "pnpm --filter @gooddealer/ui test";
  const boundariesCmd = "node scripts/check-boundaries.mjs";
  const topologyCmd = "pnpm check:topology";
  const brandPolicyCmd = "node --test scripts/brand-adherence-policy.test.mjs";
  const buildCmd = "pnpm --filter @gooddealer/marketing-web build";
  const ogCheckCmd = "node scripts/generate-marketing-og-images.mjs --check";
  const outputPolicyCmd = "node scripts/marketing-web-output-policy.mjs";
  const deployStepNames = [...deploy.matchAll(/^      - name:\s*(.+)$/gmu)].map((m) => m[1].trim());
  const policyStepIdx = deployStepNames.indexOf("Verify marketing output policy");
  const deployStepIdx = deployStepNames.indexOf("Deploy to Cloudflare Pages");

  return Boolean(check && deploy && deployStep && expectedPnpmVersion)
    && /^  workflow_dispatch:\s*$/mu.test(workflow)
    && !/^    inputs:/mu.test(workflow)
    && !/\bpull_request_target\s*:/u.test(workflow)
    && /^  pull_request:/mu.test(workflow)
    && /^  push:/mu.test(workflow)
    && /^    branches: \[main\]$/mu.test(workflow)
    && !/^    tags:/mu.test(workflow)
    && count(workflow, "scripts/marketing-web-workflow-policy.test.mjs") === 3
    && usesLines.length === 4
    && usesLines.every((ref) => allowedUsesAllowlist.has(ref))
    && hasExactLines(workflow, [checkoutAction, setupNodeAction])
    && count(check, "actions/checkout@") === 1
    && count(deploy, "actions/checkout@") === 1
    && checkCheckout.includes("persist-credentials: false")
    && deployCheckout.includes("persist-credentials: false")
    && checkCheckout.includes("ref: ${{ github.event.pull_request.head.sha || github.sha }}")
    && deployCheckout.includes("ref: ${{ github.sha }}")
    && pnpmInstallMatches.length === 2
    && pnpmInstallMatches.every((ver) => ver === expectedPnpmVersion)
    && topLevelPermissions.trim() === "contents: read"
    && !/^[ \t]+permissions:/mu.test(workflow)
    && !/secrets\s*\[|toJSON\s*\(\s*secrets\s*\)/iu.test(workflow)
    && /^    needs: check$/mu.test(deploy)
    && /^    if: \$\{\{ github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' \}\}$/mu.test(deploy)
    && count(deploy, "github.event_name") === 1
    && count(deploy, "github.ref") === 1
    && secrets.length === 2
    && secrets.includes("CLOUDFLARE_API_TOKEN")
    && secrets.includes("CLOUDFLARE_ACCOUNT_ID")
    && exactSecretEnvironment.test(deployStep)
    && /^        working-directory: apps\/marketing-web$/mu.test(deployStep)
    && policyStepIdx > -1
    && deployStepIdx === policyStepIdx + 1
    && deployRuns.length === 1
    && deployRuns[0] === FIXED_MARKETING_DEPLOY_COMMAND
    && check.indexOf(uiTypecheckCmd) > -1
    && check.indexOf(uiTestCmd) > -1
    && check.indexOf(boundariesCmd) > -1
    && check.indexOf(topologyCmd) > -1
    && check.indexOf(brandPolicyCmd) > -1
    && check.indexOf(buildCmd) > -1
    && check.indexOf(buildCmd) < check.indexOf(ogCheckCmd)
    && check.indexOf(ogCheckCmd) < check.indexOf(outputPolicyCmd)
    && check.indexOf(outputPolicyCmd) < check.indexOf("scripts/marketing-web-workflow-policy.test.mjs")
    && deploy.indexOf("pnpm install --frozen-lockfile") < deploy.indexOf(buildCmd)
    && deploy.indexOf(buildCmd) < deploy.indexOf(ogCheckCmd)
    && deploy.indexOf(ogCheckCmd) < deploy.indexOf(outputPolicyCmd)
    && deploy.indexOf(outputPolicyCmd) < deploy.indexOf(FIXED_MARKETING_DEPLOY_COMMAND)
    && !/actions\/download-artifact|wrangler\s+pages\s+project\s+create|continue-on-error\s*:/iu.test(workflow)
    && !/github\.event\.inputs|\binputs\.[A-Za-z_]/u.test(workflow)
    && !hasUnsafeRunContent
    && !hasSecretDisclosure
    && !hasMaskedRunFailure
    && !unsupportedReadmeClaim.test(readme)
    && [
      "GitHub protected-main/review rules",
      "environment protection/approval",
      "Cloudflare project identity",
      "artifact acceptance and serving",
      "rollback, monitoring, and incident response",
    ].every((limitation) => readme.includes(limitation));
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
});

test("workflow policy rejects provenance, deployment-target, secret, input, and failure-masking mutations", () => {
  const mutations = [
    ["manual deployment", (source) => source.replace("github.ref == 'refs/heads/main'", "github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'")],
    ["PR deployment", (source) => source.replace("github.event_name == 'push'", "github.event_name == 'pull_request'")],
    ["tag deployment", (source) => source.replace("github.ref == 'refs/heads/main'", "startsWith(github.ref, 'refs/tags/')")],
    ["non-main deployment", (source) => source.replace("github.ref == 'refs/heads/main'", "startsWith(github.ref, 'refs/heads/')")],
    ["dispatch inputs", (source) => source.replace("  workflow_dispatch:\n", "  workflow_dispatch:\n    inputs:\n      branch:\n        required: true\n")],
    ["missing deploy checkout ref", (source) => source.replace("          ref: ${{ github.sha }}\n", "")],
    ["branch deploy checkout", (source) => source.replace("ref: ${{ github.sha }}", "ref: refs/heads/main")],
    ["caller-controlled deploy checkout", (source) => source.replace("ref: ${{ github.sha }}", "ref: ${{ github.event.inputs.ref }}")],
    ["checkout credentials", (source) => source.replace("persist-credentials: false", "persist-credentials: true")],
    ["extra permissions", (source) => source.replace("permissions:\n  contents: read", "permissions:\n  contents: read\n  actions: write")],
    ["global secret", (source) => source.replace("env:\n  CI: true", "env:\n  CI: true\n  FORGED: ${{ secrets.CLOUDFLARE_API_TOKEN }}")],
    ["secret echo", (source) => source.replace(
      `run: ${FIXED_MARKETING_DEPLOY_COMMAND}`,
      `run: |\n          ${FIXED_MARKETING_DEPLOY_COMMAND}\n          echo "$CLOUDFLARE_API_TOKEN"`,
    )],
    ["run ref variable", (source) => source.replace(
      "run: pnpm --filter @gooddealer/marketing-web build",
      "run: >-\n          echo $GITHUB_REF\n          pnpm --filter @gooddealer/marketing-web build",
    )],
    ["input to shell", (source) => source.replace("--branch main", "--branch ${{ inputs.branch }}")],
    ["command substitution", (source) => source.replace("deploy dist", "deploy $(pwd)/dist")],
    ["target directory", (source) => source.replace("deploy dist", "deploy output")],
    ["target project", (source) => source.replace("--project-name gooddealer-marketing", "--project-name caller-selected")],
    ["target branch", (source) => source.replace("--branch main", "--branch preview")],
    ["project creation", (source) => source.replace(
      `run: ${FIXED_MARKETING_DEPLOY_COMMAND}`,
      `run: |\n          pnpm exec wrangler pages project create gooddealer-marketing\n          ${FIXED_MARKETING_DEPLOY_COMMAND}`,
    )],
    ["generic masking", (source) => source.replace(FIXED_MARKETING_DEPLOY_COMMAND, `${FIXED_MARKETING_DEPLOY_COMMAND} || true`)],
    ["shell error masking", (source) => source.replace(FIXED_MARKETING_DEPLOY_COMMAND, `set +e\n          ${FIXED_MARKETING_DEPLOY_COMMAND}`)],
    ["workflow error masking", (source) => source.replace("timeout-minutes: 15", "timeout-minutes: 15\n    continue-on-error: true")],
    ["artifact promotion", (source) => source.replace("      - name: Build @gooddealer/marketing-web\n        run: pnpm --filter @gooddealer/marketing-web build", "      - uses: actions/download-artifact@v7\n      - name: Build @gooddealer/marketing-web\n        run: pnpm --filter @gooddealer/marketing-web build")],
    ["missing check dependency", (source) => source.replace("    needs: check\n", "")],
    ["missing deploy output policy", (source) => {
      const idx = source.lastIndexOf("node scripts/marketing-web-output-policy.mjs");
      return source.slice(0, idx) + "node --version" + source.slice(idx + "node scripts/marketing-web-output-policy.mjs".length);
    }],
    ["job-level 4-space permissions", (source) => source.replace("    needs: check\n", "    needs: check\n    permissions:\n      contents: write\n")],
    ["bracket secrets access", (source) => source.replace("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}", "CLOUDFLARE_API_TOKEN: ${{ secrets['CLOUDFLARE_API_TOKEN'] }}")],
    ["toJSON secrets dump", (source) => source.replace("env:\n  CI: true", "env:\n  CI: true\n  ALL: ${{ toJSON(secrets) }}")],
    ["unpinned action uses", (source) => source.replace(checkoutAction, "actions/checkout@v4")],
    ["comment-smuggled command", (source) => source.replace("run: node scripts/marketing-web-output-policy.mjs", "run: # node scripts/marketing-web-output-policy.mjs")],
    ["intervening step before deploy", (source) => source.replace(
      "      - name: Deploy to Cloudflare Pages\n",
      "      - name: Mutate dist\n        run: echo ok\n      - name: Deploy to Cloudflare Pages\n",
    )],
    ["missing deploy working-directory", (source) => source.replace("        working-directory: apps/marketing-web\n", "")],
    ["pnpm version mismatch", (source) => source.replace(`pnpm@${expectedPnpmVersion}`, "pnpm@9.0.0")],
  ];
  for (const [name, mutate] of mutations) assert.equal(marketingWorkflowPassesPolicy(mutate(workflow), readme), false, name);
});

test("README rejects unsupported provider, rollback, and monitoring claims", () => {
  for (const claim of [
    "\nCloudflare project is configured.\n",
    "\nRollback is available.\n",
    "\nMonitoring is configured.\n",
    "\nThe Pages project has idempotent project creation.\n",
  ]) assert.equal(marketingWorkflowPassesPolicy(workflow, `${readme}${claim}`), false, claim);
});

test("marketingOutputErrors and marketingSourceErrors reject CSP, origin, link, sink, and graph defects", () => {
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
    ["disallowed mailto", new Map([["index.html", '<a href="mailto:other@example.com">x</a>']]), /disallowed mailto/u],
  ];
  for (const [label, files, pattern] of sampleCases) {
    const errors = marketingOutputErrors(files, { releaseSurface: preRelease, fullSite: false });
    assert.ok(errors.some((e) => pattern.test(e)), `${label}: ${errors.join("; ")}`);
  }

  const fullOutput = new Map(readMarketingOutput());
  const badHeaders = fullOutput.get("_headers").replace("  X-Frame-Options: DENY\n", "");
  fullOutput.set("_headers", badHeaders);
  assert.ok(marketingOutputErrors(fullOutput).some((e) => e.includes("X-Frame-Options: DENY")));

  const withBacktick = new Map(readMarketingOutput());
  withBacktick.set("index.html", withBacktick.get("index.html").replace("</main>", "<p>`oops`</p></main>"));
  assert.ok(marketingOutputErrors(withBacktick).some((e) => e.includes("literal backtick")));

  const withZhPronoun = new Map(readMarketingOutput());
  withZhPronoun.set("zh/index.html", withZhPronoun.get("zh/index.html").replace("</main>", "<p>您好</p></main>"));
  assert.ok(marketingOutputErrors(withZhPronoun).some((e) => e.includes("您/你")));

  const sinkErrors = marketingSourceErrors(new Map([
    ["components/Bad.astro", '<div set:html={x} />'],
    ["scripts/bad.ts", "el.innerHTML = 'x';"],
  ]));
  assert.ok(sinkErrors.some((e) => e.includes("set:html")));
  assert.ok(sinkErrors.some((e) => e.includes("DOM HTML sink")));
});

test("marketing source and built dist pass unified output policy (fails closed if dist missing)", () => {
  assert.deepEqual(marketingSourceErrors(readMarketingSource()), []);
  assert.deepEqual(marketingOutputErrors(readMarketingOutput()), []);
});
