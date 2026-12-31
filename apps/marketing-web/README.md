# @gooddealer/marketing-web

## Role

Static public marketing site for presentation-only GoodDealer product and locale content.

## Owns

- Astro static-site composition and typed marketing locale content.
- The public route table, its sitemap, language alternates, structured data, and share images.
- Presentation-only navigation and calls-to-action whose destinations remain externally qualified.

## Touchpoints

- Imports supported tokens and assets through `../../packages/ui` exports.
- Uses repository release and verification evidence without owning deployment authority.
- Hands off account, payment, installer, and product actions only to approved external destinations.

## Change Guide

- Change static pages and locale content inside this application; keep business and account state out.
- Add a page by adding its key to `src/data/routes.ts`; navigation, footer, breadcrumbs, sitemap, and
  `getStaticPaths()` read that table. A new `.astro` entrypoint also needs a row in
  `../../scripts/repository-topology-policy.mjs`.
- Write both languages side by side with `t(en, zh)` in `src/data/content/`; views resolve them with
  `localize(content, locale)`.
- Treat brand material as design reference and shared UI as the production presentation boundary.
- Verify package typecheck, static build, and marketing workflow policy checks after changes.

## Purpose

The marketing web package owns a static Astro site and its presentation-only locale content. It is
not an account application, a business API, or evidence that a public deployment is live.

## Principles

- MUST: Prerender the site as static output and keep client-side behavior presentation-only.
- MUST: Import shared UI tokens and assets through `@gooddealer/ui` exports.
- MUST: Keep locale data typed and separate from Astro presentation components.
- MUST: Treat account, installer, payment, and product calls to action as future external handoffs, not evidence that their destinations are available.
- MUST: Keep runtime imports from `brand/` out of production source.

## Boundaries

- Does NOT handle: Authentication, account sessions, payments, commercial authorization, or customer data. (see: src)
- Does NOT handle: Server-side business routes or dynamic application state. (see: astro.config.mjs)
- Does NOT handle: Deployment authority, provider credentials, release issuance, or Gate closure. (see: ../../docs/VERIFICATION.md)
- Does NOT handle: Generic UI ownership. (see: ../../packages/ui/README.md)

## Adversarial Surfaces

- **Static-origin and CSP boundary**: Production source and emitted HTML enforce strict `script-src 'self'` / `style-src 'self'` headers (`public/_headers`), zero inline styles/handlers, zero DOM sinks, and a 3-bucket origin policy driven by `src/release-surface.json`. Verified by: `../../scripts/marketing-web-output-policy.mjs` and `../../scripts/marketing-web-workflow-policy.test.mjs`.
- **Product truthfulness boundary**: Platform capabilities and ADR claims are cross-checked against `packages/protocol/src/domain-providers/capability-manifest.ts` without importing protocol code. Verified by: `../../scripts/marketing-truth-policy.test.mjs`.
- **Design-reference isolation**: Brand material is a reference, not a production runtime import; styling imports only `@gooddealer/ui/tokens-primitives.css`. Verified by: repository boundary checks.
- **Deployment claim laundering**: Workflow configuration cannot be treated as an observed external deployment. Verified by: review of workflow evidence and external provider records.

## Open Questions

- [ ] Which account, installer, payment, or product handoff destination is approved for the public site? (open since: 2026-08)
- [ ] Which legal name, country, and contact address does the seller publish on the terms, privacy, and about pages? (open since: 2026-12)

## Source layout

| Path | Holds |
| --- | --- |
| `src/release-surface.json` | Single versioned release-stage contract (`pre-release` or `ga`), origins, and launch flags |
| `src/layouts/Layout.astro` | Shared document shell, metadata, JSON-LD `@graph`, and renders `src/components/ui/IconSprite.astro` (in-document `#gd-ic-*` SVG `<symbol>` sprite derived from `src/components/ui/icon-paths.ts`) |
| `src/pages` | Thin entrypoints: 18 English, the same 18 under `zh/`, and `404.astro`; plus `sitemap.xml.ts`, `robots.txt.ts`, `feed.xml.ts`, and `zh/feed.xml.ts` |
| `src/views` | One composition per page type, shared by both languages |
| `src/components` | The page kit: `ShotHero` opens product, platform, solution, and security pages with a photograph (or `FactsCard` where there is none), `OperationProofRows` answers one question per picture, `ProcedureSteps` walks through a job step by step, `LaunchNotice` closes a page; `ui/` has small primitives |
| `src/assets/product` | Photographs of the desktop application and `marks.json`, the parts the page points at; taken by the capture script below, do not edit them by hand |
| `src/data` | `routes.ts` (43 routes), `commercial.ts`, `chrome.ts`, `localize.ts`, and slug-split page content under `content/` |
| `src/scripts` | Progressive enhancement: menus, drawer, tabs, copy buttons, platform filter, scroll regions |
| `public/_headers` | Strict `'unsafe-inline'`-free CSP, `X-Frame-Options: DENY`, security headers, `/og/*` and root icon CORP overrides, and asset caching |
| `public/og` | 13 generated PNGs (6 family cards × 2 locales + `logo-512.png`); do not edit them by hand |
| `public/` (root icons) | Generated fixed-path `favicon.ico`, `favicon.svg`, `favicon-48.png`, `favicon-192.png`, and `apple-touch-icon.png`; do not edit them by hand |
| `src/styles/marketing.css` | Shared `mk-*` surfaces plus the nine-step `--mk-fs-*` type scale and the `--mk-radius`, `--mk-card-pad`, `--mk-card-gap`, and `--mk-band-y` geometry every component uses |
| `test/` | Data-integrity unit tests (`node --test test/*.test.mjs`), including the type scale, the rule that every product picture is shown on a page, and the rule that keeps internal vocabulary off every page except the guides, the glossary, the changelog, and the legal pages |

Contact links published on the static site use `mailto:hello@gooddealer.com` (general and privacy requests) and `mailto:security@gooddealer.com` (vulnerability reports); external mailbox hosting and delivery are outside this repository's scope.

The build emits 87 HTML pages: 43 routes in English, the same 43 in Simplified Chinese, and the bilingual 404 page, plus two Atom 1.0 feeds (`/feed.xml`, `/zh/feed.xml`), `sitemap.xml` with milestone `<lastmod>` dates, and `robots.txt`.

Share images and the square logo are drawn by `scripts/generate-marketing-og-images.mjs` at the repository root from the
design tokens and `mark.svg`. Text outlines live in `scripts/marketing-og-glyphs.json`, taken from Noto Sans,
Noto Sans CJK SC, and JetBrains Mono (all SIL Open Font License 1.1). To change the wording, edit
`scripts/extract-marketing-og-glyphs.py`, run it, then run the generator.

The product pictures are photographs of the production Renderer over sample data, taken by
`scripts/capture-marketing-product-shots.mjs` (needs `CHROME_PATH`). The sample portfolio lives in
`apps/desktop/visual-fixtures/showcase` and uses reserved `.example` names only. Take them again after a
change to those application screens, review every picture in both languages, and commit the result.
GoodDealer has no connection window for Dynadot, so that page opens with a facts card instead of a picture.

## Current surface

`astro.config.mjs` uses static output with `scopedStyleStrategy: "class"`, `build.format: "preserve"`,
`build.inlineStylesheets: "never"`, `vite.build.cssCodeSplit: false`, and `assetsInlineLimit: 0`. The repository workflow
describes a constrained build and potential upload step for a main-branch event, but source configuration and a successful
local build do not establish external project identity, credentials, serving state, approval, or deployment.

The current site is therefore a static repository surface. It describes a pre-release product: no
installer is offered, checkout is shown as closed, prices are marked as planned, and no platform is
called ready. Conversion and download destinations must remain visibly unavailable or externally
supplied until the corresponding product and release decisions exist.

An observed public deployment would additionally require all of the following external conditions:

- GitHub protected-main/review rules
- environment protection/approval
- Cloudflare project identity
- artifact acceptance and serving
- rollback, monitoring, and incident response

None of those conditions is established by this repository or its workflow configuration.

## Verification

```sh
pnpm --filter @gooddealer/marketing-web typecheck
pnpm --filter @gooddealer/marketing-web test
pnpm --filter @gooddealer/marketing-web build
node scripts/generate-marketing-og-images.mjs --check
node scripts/marketing-web-output-policy.mjs
node --test scripts/marketing-web-workflow-policy.test.mjs scripts/marketing-truth-policy.test.mjs
```

Run the output policy and policy tests after the build; they fail closed when `dist` is absent.

Passing these commands verifies a static repository build only.
