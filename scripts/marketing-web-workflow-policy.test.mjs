import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  MARKETING_ALLOWED_EXTERNAL_ORIGINS,
  marketingOutputErrors,
  marketingSourceErrors,
  readMarketingSource,
} from "./marketing-web-output-policy.mjs";

const root = resolve(import.meta.dirname, "..");
const checkoutAction = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const setupNodeAction = "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1";
export const FIXED_MARKETING_DEPLOY_COMMAND = "pnpm exec wrangler pages deploy dist --project-name gooddealer-marketing --branch main";
export const MARKETING_OUTPUT_POLICY_COMMAND = "node scripts/marketing-web-output-policy.mjs";

const read = (path) => readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");
const count = (source, needle) => source.split(needle).length - 1;
const hasExactLines = (source, lines) => lines.every((line) => source.includes(line));
const endOfSource = "(?![\\s\\S])";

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

export function marketingWorkflowPassesPolicy(workflow, readme) {
  const check = jobBlock(workflow, "check");
  const deploy = jobBlock(workflow, "deploy");
  const deployStep = namedStep(deploy, "Deploy to Cloudflare Pages");
  const checkCheckout = checkoutStep(check);
  const deployCheckout = checkoutStep(deploy);
  const secrets = exactSecretReferences(workflow);
  const runs = runBlocks(workflow);
  const deployRuns = runBlocks(deployStep);

  const topLevelPermissions = workflow.match(/^permissions:\n([\s\S]*?)(?=^[A-Za-z][\w-]*:|\Z)/m)?.[1] ?? "";
  const exactSecretEnvironment = /^        env:\n          CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}\n          CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}$/mu;
  const hasUnsafeRunContent = runs.some((run) => /\$\{\{|\b(?:github\.(?:event|ref|sha)|inputs\.)\b|\$\(|`|\$(?:\{)?[A-Za-z_][A-Za-z0-9_]*(?:\})?/u.test(run));
  const hasSecretDisclosure = runs.some((run) => /\b(?:echo|printf|printenv|env)\b[^\n]*(?:CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)|secrets\.)/iu.test(run));
  const hasMaskedRunFailure = runs.some((run) => /\|\||\bset\s+\+e\b/iu.test(run));
  const unsupportedReadmeClaim = /idempotent(?:ly)?\s+(?:Pages\s+)?project\s+creat|Cloudflare never builds the repo|production[- ]ready|Cloudflare\s+(?:project|account|API|Pages|deployment)\b[^.\n]*(?:is|are|has|have|exists|available|configured|verified|bound|authorized|accepted|served|serving)\b|(?:rollback|monitoring|incident response)\b[^.\n]*(?:is|are|has|have|exists|available|configured|exercised|ready)\b/iu;

  return Boolean(check && deploy && deployStep)
    && /^  workflow_dispatch:\s*$/mu.test(workflow)
    && !/^    inputs:/mu.test(workflow)
    && !/\bpull_request_target\s*:/u.test(workflow)
    && /^  pull_request:/mu.test(workflow)
    && /^  push:/mu.test(workflow)
    && /^    branches: \[main\]$/mu.test(workflow)
    && !/^    tags:/mu.test(workflow)
    && count(workflow, "scripts/marketing-web-workflow-policy.test.mjs") === 3
    && hasExactLines(workflow, [checkoutAction, setupNodeAction])
    && count(check, "actions/checkout@") === 1
    && count(deploy, "actions/checkout@") === 1
    && checkCheckout.includes("persist-credentials: false")
    && deployCheckout.includes("persist-credentials: false")
    && checkCheckout.includes("ref: ${{ github.event.pull_request.head.sha || github.sha }}")
    && deployCheckout.includes("ref: ${{ github.sha }}")
    && topLevelPermissions.trim() === "contents: read"
    && !/^  permissions:/mu.test(workflow)
    && /^    needs: check$/mu.test(deploy)
    && /^    if: \$\{\{ github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' \}\}$/mu.test(deploy)
    && count(deploy, "github.event_name") === 1
    && count(deploy, "github.ref") === 1
    && secrets.length === 2
    && secrets.includes("CLOUDFLARE_API_TOKEN")
    && secrets.includes("CLOUDFLARE_ACCOUNT_ID")
    && exactSecretEnvironment.test(deployStep)
    && deployRuns.length === 1
    && deployRuns[0] === FIXED_MARKETING_DEPLOY_COMMAND
    && deploy.indexOf("pnpm install --frozen-lockfile") < deploy.indexOf("pnpm --filter @gooddealer/marketing-web build")
    && deploy.indexOf("pnpm --filter @gooddealer/marketing-web build") < deploy.indexOf(MARKETING_OUTPUT_POLICY_COMMAND)
    && deploy.indexOf(MARKETING_OUTPUT_POLICY_COMMAND) < deploy.indexOf(FIXED_MARKETING_DEPLOY_COMMAND)
    && check.includes("pnpm --filter @gooddealer/marketing-web build")
    && check.indexOf("pnpm --filter @gooddealer/marketing-web build") < check.indexOf(MARKETING_OUTPUT_POLICY_COMMAND)
    && runBlocks(check).filter((run) => run === MARKETING_OUTPUT_POLICY_COMMAND).length === 1
    && runBlocks(deploy).filter((run) => run === MARKETING_OUTPUT_POLICY_COMMAND).length === 1
    && count(workflow, "      - scripts/marketing-web-output-policy.mjs\n") === 2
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

export function marketingAnimationSourcePassesPolicy({ aggregate, astroConfig }) {
  return aggregate.includes("document.createElementNS")
    && aggregate.includes("textContent")
    && aggregate.includes("replaceChildren")
    && /assetsInlineLimit:\s*0/u.test(astroConfig);
}

const workflow = read(".github/workflows/marketing-web.yml");
const readme = read("apps/marketing-web/README.md");
const aggregate = read("apps/marketing-web/src/components/showcase/AggregateAnim.astro");
const astroConfig = read("apps/marketing-web/astro.config.mjs");

test("marketing workflow permits only a main push to reach deployment", () => {
  assert.equal(marketingWorkflowPassesPolicy(workflow, readme), true);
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
      `run: |\n          ${FIXED_MARKETING_DEPLOY_COMMAND}\n          echo \"$CLOUDFLARE_API_TOKEN\"`,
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
    ["unchecked pull-request build", (source) => source.replace(`        run: ${MARKETING_OUTPUT_POLICY_COMMAND}\n`, "        run: node --version\n")],
    ["unchecked deployment build", (source) => {
      const at = source.lastIndexOf(MARKETING_OUTPUT_POLICY_COMMAND);
      return `${source.slice(0, at)}node --version${source.slice(at + MARKETING_OUTPUT_POLICY_COMMAND.length)}`;
    }],
    ["missing check dependency", (source) => source.replace("    needs: check\n", "")],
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

test("animation source builds DOM nodes and keeps assets external", () => {
  assert.equal(marketingAnimationSourcePassesPolicy({ aggregate, astroConfig }), true);
  assert.equal(marketingAnimationSourcePassesPolicy({
    aggregate,
    astroConfig: astroConfig.replace("assetsInlineLimit: 0", "assetsInlineLimit: 4096"),
  }), false);
});

test("every marketing source file avoids HTML sinks and inline SVG", () => {
  const source = readMarketingSource();
  assert.ok(source.size > 20, "the scan must cover the whole source tree");
  assert.deepEqual(marketingSourceErrors(source), []);
  for (const regression of [
    "node.innerHTML = value",
    "node.outerHTML = value",
    "node.insertAdjacentHTML('beforeend', value)",
    "document.write(value)",
    "url(data:image/svg+xml;base64,PHN2Zy8+)",
    "<div set:html={value} />",
  ]) assert.equal(marketingSourceErrors(new Map([["components/SiteShell.astro", regression]])).length, 1, regression);
});

const page = (body) => `<!doctype html><html lang="en"><head><script type="application/ld+json">{"@context":"https://schema.org"}</script></head><body><main id="top">${body}</main></body></html>`;
const output = (body, extra = []) => new Map([
  ["index.html", page(body)],
  ["zh/index.html", page('<section id="faq"></section>')],
  ["_astro/mark.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
  ["_astro/mono.woff2", null],
  ["_astro/site.css", "@font-face{src:url(/_astro/mono.woff2)}"],
  ["_astro/site.js", 'document.createElementNS("http://www.w3.org/2000/svg","g")'],
  ...extra,
]);

test("output policy accepts a self-contained site with working links", () => {
  assert.deepEqual(MARKETING_ALLOWED_EXTERNAL_ORIGINS, []);
  assert.deepEqual(marketingOutputErrors(output(
    '<a href="#top">Top</a><a href="/zh/">中文</a><a href="/zh/#faq">FAQ</a><a href="mailto:a@example.invalid">Mail</a>'
    + '<img src="/_astro/mark.svg" alt=""><link rel="stylesheet" href="/_astro/site.css"><script type="module" src="/_astro/site.js"></script>',
  )), []);
});

test("output policy rejects external origins, dead links, missing files, and script injection", () => {
  for (const [name, files] of [
    ["external script", output('<script src="https://tracker.invalid/a.js"></script>')],
    ["protocol-relative script", output('<script src="//tracker.invalid/a.js"></script>')],
    ["external link", output('<a href="https://app.gooddealer.com">Sign in</a>')],
    ["remote font stylesheet", output('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono">')],
    ["external srcset", output('<img src="/_astro/mark.svg" srcset="/_astro/mark.svg 1x, https://cdn.invalid/m.png 2x">')],
    ["external inline style", output('<div style="background:url(https://cdn.invalid/a.png)"></div>')],
    ["external style element", output("<style>@import 'https://cdn.invalid/a.css';</style>")],
    ["external stylesheet font", output("", [["_astro/x.css", "@font-face{src:url('https://cdn.fontshare.com/f.woff2')}"]])],
    ["script beacon", output("", [["_astro/x.js", 'fetch("https://tracker.invalid/collect")']])],
    ["inline script beacon", output('<script>new WebSocket("wss://tracker.invalid")</script>')],
    ["dead link", output('<a href="#">Changelog</a>')],
    ["empty link", output('<a href="">Changelog</a>')],
    ["link without target", output("<a>Changelog</a>")],
    ["missing anchor", output('<a href="#download">Download</a>')],
    ["missing anchor on another page", output('<a href="/zh/#download">Download</a>')],
    ["missing page", output('<a href="/privacy/">Privacy</a>')],
    ["missing asset", output('<img src="/_astro/missing.svg" alt="">')],
    ["missing stylesheet asset", output("", [["_astro/x.css", "a{background:url(/_astro/missing.png)}"]])],
    ["script URL", output('<a href="javascript:alert(1)">Run</a>')],
    ["event handler", output('<div onclick="run()"></div>')],
    ["emitted DOM sink", output("", [["_astro/x.js", "node.innerHTML=value"]])],
    ["inline SVG data", output('<img src="data:image/svg+xml;base64,PHN2Zy8+" alt="">')],
    ["no pages", new Map([["_astro/site.css", ""]])],
  ]) assert.notDeepEqual(marketingOutputErrors(files), [], name);
});
