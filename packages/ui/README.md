# @gooddealer/ui

## Role

Host-independent React presentation system for shared GoodDealer components, tokens, icons, and assets.

## Owns

- Generic accessible UI primitives and their package-root public exports.
- Production design tokens, icons, assets, and component-level presentation behavior.

## Touchpoints

- Supplies visual primitives to Desktop, Account Web, Marketing Web, and other applications.
- Receives typed data, copy, and callbacks from owning applications without acquiring business authority.
- Uses brand material as reference only and keeps gallery fixtures outside production graphs.

## Change Guide

- Add generic primitives under the owning component area and export supported APIs through the package root.
- Keep routing, network access, Host integration, permissions, and business state in consuming applications.
- Verify typecheck, component tests, gallery build, and relevant consumer tests after changes.

## Purpose

This package owns host-independent React components, tokens, icons, and assets for GoodDealer
surfaces. Components receive typed data and callbacks; they do not own routing, authorization,
business state, network access, Tauri integration, or fixture authority.

## Principles

- MUST: Import and export supported components, icons, and public types through the package root.
- MUST: Resolve presentation colors and font families through the exported token layer; only
  `src/tokens/` spells concrete values (enforced by `scripts/brand-adherence-policy.mjs`).
- MUST: Never load fonts from a runtime CDN. Sans text (Latin and CJK) uses the platform system faces
  named in `--font-sans`; JetBrains Mono, the only bundled face, comes from
  `@fontsource-variable/jetbrains-mono` (OFL-1.1) so numerals render identically on every platform.
- MUST: Keep behavior generic, DOM-native, accessible, and independent of product authority.
- MUST: Port design-reference decisions deliberately without importing `brand/` at runtime.
- MUST: Keep gallery and fixture data outside production consumer graphs.

## Boundaries

- Does NOT handle: Business copy, account/tenant state, routes, ports, network calls, Host access, or external side effects. (see: src/index.ts)
- Does NOT handle: Authorization enforcement through disabled controls or visual state. (see: src/components/button/button.tsx)
- Does NOT handle: Production Desktop or Cloud composition. (see: ../../apps/desktop/README.md)

## Adversarial Surfaces

- **Action semantics**: Package-owned action buttons default to non-submit behavior, and Dialog focus remains contained. Verified by: `src/components/component-system.test.tsx`.
- **Presentation boundary**: UI source contains no business authority, Tauri, network, or fixture imports. Verified by: repository boundary checks.
- **Visual authority confusion**: A component state cannot prove an operation or authorization. Verified by: consuming feature/host boundary tests.

## Open Questions

- [ ] Which owning application will first compose a new primitive with its data, permissions, and side effects? (open since: 2026-08)

## Public API

Consumers import components, icons, and types only from `@gooddealer/ui`, tokens from
`@gooddealer/ui/tokens.css` (or `@gooddealer/ui/tokens-primitives.css` for custom properties and
Latin-only JetBrains Mono without desktop resets or keyframes), and static assets from
`@gooddealer/ui/assets/*`. They must not import component source, component CSS, internal tokens, or
`brand/` directly.

The package provides generic primitives for buttons, input controls, navigation, overlays, status,
surfaces, tables, desktop presentation patterns, and accessible icons. Icons are a curated set of
Lucide glyphs wrapped with the brand size and stroke; add a named wrapper in
`src/components/icon/icon.tsx` rather than importing `lucide-react` from an application. Those primitives can
support future product flows but do not supply their data or permissions.

Data surfaces share these conventions, so a new screen does not restate them:

- A `Table` whose first column names the row marks it `pinned`: it becomes the row header and stays in
  view when the table scrolls sideways. Rows with `onRowClick` answer to Up, Down, Home, End and Enter.
- `DomainName` sets every domain; `CellStack` sets a cell's second line.
- `EmptyState` explains why a page has nothing to show and offers the way forward. Its `role` is set
  only when the state replaces content the person was waiting for.
- `TableSkeleton` takes the real table's columns, so nothing moves when the rows arrive.
- `KpiStat` and `MetricStrip` set numbers in the mono face; pass `mono={false}` for a value in words.
- A `Dialog` starts in its first text field, or on its first control when it asks for no text;
  `initialFocusRef` overrides both.

## Verification

```sh
pnpm --filter @gooddealer/ui typecheck
pnpm --filter @gooddealer/ui test
pnpm --filter @gooddealer/ui gallery:build
```

Gallery output is presentation QA, not a production application or external qualification.
