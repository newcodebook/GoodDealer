import assert from "node:assert/strict";
import test from "node:test";

import {
  brandAdherenceErrors, brandAdherenceSourceErrors, driftedTokens, foreignColors, offScaleFontSizes,
  offStepBreakpoints, unusedTokens,
} from "./brand-adherence-policy.mjs";

test("current presentation roots follow the brand adherence rules", () => {
  assert.deepEqual(brandAdherenceErrors(), []);
});

test("rejects remote fonts, stylesheets, and CDN assets", () => {
  for (const source of [
    '@import url("https://fonts.googleapis.com/css2?family=Inter");',
    "@font-face{src:url('https://cdn.fontshare.com/wf/a.woff2')}",
    '.a{background:url("//example.com/a.png")}',
  ]) {
    assert.equal(brandAdherenceSourceErrors("packages/ui/src/a.css", source).length, 1, source);
  }
  assert.equal(brandAdherenceSourceErrors("apps/desktop/src/a.tsx", 'const u = "https://unpkg.com/x";').length, 1);
});

test("keeps raw colors and font families inside the token layer", () => {
  assert.deepEqual(brandAdherenceSourceErrors("packages/ui/src/tokens/colors.css", ":root{--gd-ink:#0A0B0F}"), []);
  assert.equal(brandAdherenceSourceErrors("packages/ui/src/components/a.css", ".a{color:#D4A437}").length, 1);
  assert.equal(brandAdherenceSourceErrors("apps/desktop/src/a.tsx", 'const s = { color: "#fff" };').length, 1);
  assert.equal(brandAdherenceSourceErrors("packages/ui/src/components/a.css", ".a{font-family:Inter,sans-serif}").length, 1);
  assert.equal(brandAdherenceSourceErrors("apps/desktop/src/a.tsx", "const s = { fontFamily: 'Georgia' };").length, 1);
  assert.deepEqual(brandAdherenceSourceErrors("packages/ui/src/components/a.css", ".a{font-family: var(--font-mono)}"), []);
});

test("ignores colors and hosts that appear only in comments or non-color identifiers", () => {
  assert.deepEqual(brandAdherenceSourceErrors("packages/ui/src/components/a.css", "/* was #3A4256 */.a{color:var(--text-1)}"), []);
  assert.deepEqual(brandAdherenceSourceErrors("apps/desktop/src/a.ts", "// see https://fonts.googleapis.com\nclass A { #count = 0; }"), []);
  assert.deepEqual(brandAdherenceSourceErrors("apps/marketing-web/src/a.astro", '<a href="#pricing">Pricing</a>'), []);
});

test("rejects native dialogs in place of the brand risk confirmation", () => {
  for (const source of ['window.confirm("Delete?")', 'if (!confirm("Delete?")) return;', 'const v = prompt("Note");']) {
    assert.equal(brandAdherenceSourceErrors("apps/desktop/src/a.tsx", source).length, 1, source);
  }
  assert.deepEqual(brandAdherenceSourceErrors("apps/desktop/src/a.tsx", "journey.confirm(intent);"), []);
});

test("rejects hard-coded Desktop locales", () => {
  assert.equal(brandAdherenceSourceErrors("apps/desktop/src/a.tsx", '<AssetLibrary locale="en-US" />').length, 1);
  assert.deepEqual(brandAdherenceSourceErrors("packages/ui/src/a.tsx", 'const l = "zh-CN";'), []);
});

const typography = ":root{--font-sans:Arial;--text-xs:12px;--text-lg:16px; /* titles */}";

test("finds type set outside the --text-* scale however it is written", () => {
  const sizes = (path, source) => offScaleFontSizes(path, source, typography);
  assert.deepEqual(sizes("apps/desktop/src/a.css", ".a{font-size:12px}.b{font-size: var(--text-lg)}.c{font-size:inherit}"), []);
  assert.deepEqual(sizes("apps/desktop/src/a.css", ".a{font-size:12.5px}.b { font-size: 15px; }"), ["12.5px", "15px"]);
  assert.deepEqual(sizes("apps/desktop/src/a.css", ".a{font-size:var(--space-4)}.b{font-size:var(--text-1)}"), ["var(--space-4)", "var(--text-1)"]);
  assert.deepEqual(sizes("apps/desktop/src/a.css", ".a{font:600 15px/20px var(--font-sans)}.b{font:500 var(--text-xs)/1.4 var(--font-sans)}"), ["15px"]);
  assert.deepEqual(sizes("apps/desktop/src/a.tsx", "<b style={{ fontSize: 13.5 }} /><i style={{ fontSize: size }} />"), ["13.5px"]);
  assert.deepEqual(sizes("apps/desktop/src/a.tsx", "<Money amount={1} size={18} /><Money amount={1} size={16} /><Icon size={15} />"), ["18px"]);
  assert.deepEqual(sizes("apps/desktop/src/a.css", "/* font-size:15px */.a{font-size:16px}"), []);
  assert.deepEqual(sizes("apps/marketing-web/src/a.astro", "<style>.a{font-size:max(var(--mk-fs-badge),.9em)}</style>"), []);
});

test("finds layout changes that are not on a breakpoint step", () => {
  const css = (source) => offStepBreakpoints("apps/admin-web/src/a.css", source);
  assert.deepEqual(css("@media (max-width: 640px){.a{max-width:500px}}@container gd-workspace (max-width:960px){.a{}}"), []);
  assert.deepEqual(css("@media (min-width:641px) and (max-width:1080px){.a{}}@media (prefers-reduced-motion:reduce){.a{}}"), []);
  assert.deepEqual(css("@container (max-width: 700px){.a{}}@media (min-width: 640px){.a{}}"), ["max-width:700px", "min-width:640px"]);
  assert.deepEqual(css("@media (max-width: 40em){.a{}}@media (width <= 640px){.a{}}"), ["max-width:40em", "width <= 640px"]);
  assert.deepEqual(css("/* @media (max-width:700px) */.a{min-width:700px}"), []);
  const script = (source) => offStepBreakpoints("apps/admin-web/src/a.tsx", source);
  assert.deepEqual(script('const phone = "(max-width: 640px)"; const compact = "(max-width: 1024px) and (min-width: 641px)";'), ["max-width:1024px"]);
  const page = (source) => offStepBreakpoints("apps/marketing-web/src/a.astro", source);
  assert.deepEqual(page('<source media="(max-width:600px)" /><style>@media (max-width:420px){.a{}}</style>'), ["max-width:600px"]);
});

test("finds tokens that nothing renders, following references between tokens", () => {
  const layer = [":root{--gd-ink:#000000;--gd-gold:#D4A437;--surface-app:var(--gd-ink);--surface-card:var(--gd-gold)}", "body{background:var(--surface-app)}"];
  assert.deepEqual(unusedTokens(layer, []), ["--gd-gold", "--surface-card"]);
  assert.deepEqual(unusedTokens(layer, [".a{color:var(--surface-card)}"]), []);
  // Declaring a token again, or naming a longer one, is not a use.
  assert.deepEqual(unusedTokens(layer, [".a{--surface-card:none;color:var(--surface-card-edge)}"]), ["--gd-gold", "--surface-card"]);
});

test("finds copies of a token value that no longer match production", () => {
  const production = new Map([["--gd-text-muted", "#9CA2B2"], ["--font-mono", '"JetBrains Mono Variable",monospace']]);
  assert.deepEqual(driftedTokens(production, new Map([["--gd-text-muted", "#8D93A3"], ["--specimen-only", "1px"]])), ["--gd-text-muted"]);
  assert.deepEqual(driftedTokens(production, new Map([["--gd-text-muted", "#9CA2B2"], ["--font-mono", '"JetBrains Mono",monospace']])), []);
  const formatted = new Map([["--edge", "color-mix(in oklab, #1e2230 8%, transparent)"], ["--ease", "cubic-bezier(0.2, 0, 0, 1)"], ["--tint", "rgba(1, 2, 3, 0.1)"]]);
  assert.deepEqual(driftedTokens(formatted, new Map([["--edge", "color-mix(in oklab,#1E2230 8%,transparent)"], ["--ease", "cubic-bezier(.2,0,0,1)"], ["--tint", "rgba(1,2,3,.10)"]])), []);
  assert.deepEqual(driftedTokens(formatted, new Map([["--ease", "cubic-bezier(.2,0,1,1)"]])), ["--ease"]);
  assert.deepEqual(foreignColors(production, "p{color:#9ca2b2}small{color:#5C6272}"), ["#5C6272"]);
});
