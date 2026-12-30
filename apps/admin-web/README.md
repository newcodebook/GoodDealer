# Admin Web

## Role

Internal browser application for GoodDealer staff boundary verification and future operator console presentation.

## Owns

- Fail-closed staff boundary verification UI (`GET /admin/v1/boundary/identity`, `POST /admin/v1/boundary/validate` with strict `{}` body).
- Same-origin staff boundary client, generation-fenced boundary controller, and isolated operator console screens rendered exclusively inside `visual-fixtures`.

## Touchpoints

- Consumes strict staff-admin wire schemas from `../../packages/protocol` via `@gooddealer/protocol/admin` only.
- Delegates staff session enforcement, uniform 404 denials, and boundary routing to `../cloud/src/entrypoints/admin-http.ts`.
- Uses shared presentation contracts from `../../packages/ui` and `../../packages/i18n`.

## Change Guide

- Keep `src/main.tsx` a thin composition root and `src/app/admin-app.tsx` strictly bound to `productionAdminRouteIds` (`["boundary"]`).
- Add or modify unbacked operator console screens in `src/features` and wire them only into `visual-fixtures` until the corresponding Cloud staff endpoints and scopes are registered and audited.
- Verify with this package's typecheck, test, build, and `visual:build` commands plus root `pnpm check` when changing shared packages or policies.

## Purpose

Admin Web is the separate staff trust-domain presentation owner. It never exposes a password login form,
never distinguishes unauthenticated, under-scoped, or unknown routes, and never owns commercial authority,
Cloud persistence, OpenBao keys, or Desktop business data.

`src/index.ts` exports `createSameOriginAdminClient` and `adminWebBoundary`. The production build compiles
`index.html` and `src/main.tsx`, reading `GOODDEALER_ADMIN_WEB_ENVIRONMENT` (`development` when unset,
`staging`, or `production`; anything else fails the build). `src/api/same-origin-admin-client.ts` calls
only the two registered same-origin endpoints using `credentials: "same-origin"` and `redirect: "error"`,
strictly parses every JSON response with `@gooddealer/protocol/admin`, and fails closed on 404, non-200
status, redirects, malformed JSON, or schema mismatches. `src/app/admin-controller.ts` fences overlapping
boundary checks with a monotonic generation counter so stale async replies can never overwrite newer state.

The full 12-screen design system lives in `src/app-shell`, `src/features`, and `visual-fixtures`
(`pnpm visual:dev` / `pnpm visual:build`): `access`, `shell`, `dashboard`, `customers`, `licenses`,
`revenue`, `fleet`, `infra`, `audit`, `support`, `announcements`, and `config`. Every screen renders
bilingual `zh-CN` / `en-US` copy from `@gooddealer/i18n`, labels `BOUNDARY` vs `MOCK`, keeps `⌘K`
command palette and right-docked inspector sheets accessible, and gates destructive operations behind
Tier-3 confirmation dialogs. Production composes only `access` and `boundary`.

## Principles

- MUST: Fail closed on every non-200 response, uniform 404 denial, redirect, network failure, or strict schema mismatch.
- MUST: Never render a staff password login form or store staff credentials/tokens in browser storage.
- MUST: Keep production strictly bound to `productionAdminRouteIds = ["boundary"]` until Cloud registers staff business endpoints, scopes, and purpose-bound audit records.
- MUST: Require `adminPurposeRef` (`support_case`, `data_rights_request`, `security_incident`) disclosures on cross-customer inspection and record staff actions separately from `user` and `service` audit chains.
- MUST: Gate destructive operations (force-revoking a Desktop lease, first-purchase refund processing, and Cloud maintenance mode) behind Tier-3 danger dialogs with explicit acknowledgment.
- MUST: Represent Cloud capabilities accurately: single-tier pricing (USD 9.80 monthly, USD 98 annual, USD 498 prepaid 10-year fixed term with no free trial), Stripe-hosted launch checkout, Desktop-only execution fleet, OpenBao Transit purpose-isolated signing, and append-only signed audit hash chains.

## Boundaries

- Does NOT handle: Staff authentication issuance, `gd_staff_session` cookie custody, RBAC evaluation, or audit signing. (see: `../cloud/src/entrypoints/admin-http.ts`)
- Does NOT handle: Payment capture, refund execution, Entitlement projection, or OpenBao signing keys. (see: `../cloud/src/modules/licensing` and `../cloud/src/entrypoints/openbao-transit-signer.ts`)
- Does NOT handle: Registrar/marketplace/DNS connectors or end-user domain inventory. (Desktop-owned)

## Adversarial Surfaces

- **Uniform 404 denial leakage**: `admin-access.tsx` renders one uniform denial message without distinguishing unauthenticated, under-scoped, or unknown routes. Verified by: `src/api/same-origin-admin-client.test.ts` and `visual-fixtures/design-host.test.tsx`.
- **Malformed boundary response**: extra properties, wrong `surface`, or non-JSON bodies fail strict Zod parsing and collapse to `invalid`. Verified by: `src/api/same-origin-admin-client.test.ts`.
- **Stale async overwrite**: `AdminController` drops out-of-order responses via its monotonic generation counter. Verified by: `src/app/admin-controller.test.ts`.
- **Unbacked screen composition / secret persistence**: production `admin-app.tsx` cannot import the 10 unbacked console screens, uses zero `https?://` origins, zero `sessionStorage`, and keeps `fetch(` confined to `src/main.tsx`. Verified by: `test/admin-boundary-surface.test.ts`.
- **Unacknowledged destructive actions**: force-revoke, refund confirmation, and maintenance mode remain disabled until explicitly acknowledged. Verified by: `visual-fixtures/design-host.test.tsx`.

## Open Questions

- [ ] Which Cloud staff endpoints, scoped roles, and `adminPurposeRef` audit contracts will promote the first operator console route beyond `boundary`? (open since: 2026-12)
