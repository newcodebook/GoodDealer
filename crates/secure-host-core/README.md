# Secure Host Core

## Role

Native non-storage security boundary for Desktop identity custody, authorization verification, and purpose-specific Provider I/O.

## Owns

- Native OAuth, device identity, refresh-token custody, and purpose-specific Grant and Lease verification.
- Unified provider credential custody (`src/credentials.rs`), portable encrypted credential vault encoding/decoding (`encode_portable_bytes` / `decode_portable_bytes`, ADR-0037), and orthogonal capability trait adapters (`src/adapters/*`) across 11 implemented platforms (Cloudflare, Spaceship, Atom, Afternic, Namecheap, GoDaddy, Porkbun, Sedo, Aliyun, eName, 22.cn).
- Isolated zero-IPC session cookie capture support for private CN providers (`ename`, `22cn`) composed with `apps/desktop/src-tauri/src/provider_runtime/webview_session_capture.rs` (ADR-0038).
- Safe OS power admission, backed by the two private Windows/macOS notification modules allowed by ADR-0006.

## Touchpoints

- Receives complete Host-issued plans from `../local-storage` without taking local database or backup ownership.
- Is composed only by native Desktop code under `../../apps/desktop/src-tauri`.
- Consumes fixed Cloud authorization and fixed platform-specific network boundaries without exposing secrets to Renderer code.

## Change Guide

- Keep credentials, provider wire types, and transport diagnostics private and zeroizing.
- Preserve purpose separation, exact tuple checks, bounded parsing, and before/after authority fences.
- Verify crate tests, public-surface tests, and affected Tauri orchestration tests after changes.

## Purpose

`gooddealer-secure-host-core` owns the non-storage native capabilities: native Desktop OAuth and device-identity custody, purpose-specific Desktop authorization signature verification, unified provider credential custody (`src/credentials.rs`), and orthogonal platform adapters (`src/adapters/*`) covering Cloudflare, Spaceship, Atom, Afternic, Namecheap, GoDaddy, Porkbun, Sedo, Aliyun, eName, and 22.cn. Their state, credentials, audiences, purposes, fences, and transports are intentionally disjoint. No capability can admit or convert authority held by another. The SQLCipher database key and every local backup container/handle/journal belong to the `gooddealer-local-storage` Desktop Local Host aggregate.

## Principles

- MUST: Verify Desktop authorization only with an immutable, purpose-specific Ed25519 public-key registry; unknown, malformed, globally duplicate ID/material, or revoked-by-omission keys fail closed.
- MUST: Let the private Native Provider orchestrator forward only borrowed Host plans containing the complete public tuple; Zone and token values come only from native capture or the purpose-specific Keychain envelope and never cross IPC.
- MUST: Keep token bytes in private zeroizing Host state, borrow the Keychain envelope across Provider awaits without cloning token or Zone strings, and check Host authority before and after every asynchronous boundary.
- MUST: Keep provider credential envelopes crate-private in `src/credentials.rs` and `src/provider_credential_slot.rs` and bind them to the exact Host-owned credential slot plan (`CredentialSlotPlan`). Perform guarded capture, publish, rotate, load, and purge operations exclusively through OS-backed custody (`secret_service_custody.rs` on Linux, `macos_pair_capture.rs` on macOS, `windows_custody` on Windows) without exposing secrets across IPC.
- MUST: Bound and strictly parse Provider data in each adapter under `src/adapters/*` before returning sanitized domain observations; discard the whole observation after any request, page, decode, validation, or fence failure.
- MUST: Keep `src/adapters/*` and `src/adapters/http.rs` as the sole runtime owner of provider endpoints, wire payloads, credentials, transport policies, errors, and domain mapping.
- MUST: Keep PKCE verifier/state and access tokens in Native memory, store only the validated refresh token plus its pending rotation request identity in one purpose-isolated OS credential record, and expose neither through Renderer IPC or diagnostics.
- MUST: Keep the stable device ID, Key ID and Ed25519 seed in a separate OS credential item; sign only declared device-purpose transcripts, including login and handoff drain, and never expose a generic signing primitive.
- MUST: Parse the build-pinned Grant/Lease public-key registry strictly and require both purposes; rotation uses an overlapping allowlist in a signed/notarized Desktop release before Cloud switches signing keys.

## Boundaries

- Does NOT handle: Caller-selected network authority; provider adapters under `src/adapters/*` fix platform HTTPS origins and paths, route requests through `src/adapters/http.rs`, disable redirects/environment proxies, and apply bounded response and timeout policies. (see: src/adapters/)
- Does NOT handle: Unbounded Provider data; response bytes, pages, records, strings, and parsed payloads are bounded per adapter. (see: src/adapters/)
- Does NOT handle: Production-selectable test authority or real-provider qualification; controlled transport scripts exist only under private `cfg(test)` code. (see: src/adapters/tests.rs)
- Does NOT handle: Reuse of OAuth session, credential, cookie-audience, or generic Host state as provider authority. Native capture (including ADR-0038 isolated zero-IPC WebView cookie capture for private CN providers) and purpose-specific OS credential custody are the only credential sources. (see: src/credentials.rs, src/provider_credential_slot.rs)
- Does NOT handle: Generic Provider execution or private request/response/transport types crossing the Host boundary. (see: src/adapters/mod.rs, src/lib.rs)
- Does NOT handle: Any local backup authority, GDBK parsing/sealing, Backup KEK custody or rollback anchor, native backup handle/journal, backup projection/candidate, or current-database restore. These are private to `gooddealer-local-storage`; no backup dependency or bridge crosses between the sibling crates. (see: `../../docs/adr/0023-business-backup-and-recovery.md`)

## Adversarial Surfaces

- **Authorization key and transcript substitution**: only registered Ed25519 keys verify the exact purpose-separated Grant or Lease transcript. Verified by: `src/desktop_authorization_verifier.rs` tests.
- **Secret and diagnostic disclosure**: Tokens, Authorization material, cookies, headers, bodies, and provider diagnostics cannot enter public errors or formatting. Verified by: `src/credentials.rs`, `src/adapters/tests.rs`, and `tests/public_surface.rs`.
- **Connection, incarnation, scope, proof, kind, or generation substitution**: strict credential envelope inspection and guarded custody compare the complete Host-owned `CredentialSlotPlan` tuple; adapters borrow only the admitted credential guard. Verified by: `src/credentials.rs`, `src/provider_credential_slot.rs`, and `src/adapters/tests.rs`.
- **Custody CAS race, rollback, and ACL substitution**: guarded OS custody transitions (`secret_service_custody.rs`, `macos_pair_capture.rs`, `windows_custody`) serialize and verify protection attributes and credential bytes, keeping secret-bearing buffers private and zeroizing. Verified by: `src/credentials.rs` and `src/provider_credential_slot.rs` tests.
- **Prewrite contradiction loss**: Secure Host accepts only the opaque post-COMMIT inspection handle (`CredentialGuard` / `CredentialSlotPlan`); mismatch, malformed, or unreadable custody fails closed without overwriting unrelated slots. Verified by: `src/credentials.rs` and `src/provider_credential_slot.rs` tests.
- **Origin, path, method, proxy, redirect, and retry confusion**: each adapter fixes its platform HTTPS origin and paths and executes through the hardened shared client policy in `src/adapters/http.rs`. Verified by: `src/adapters/tests.rs`.
- **Untrusted or exhausting provider data**: response, page, record, string, and parsed-payload bounds fail closed per adapter; IDs, types, timestamps, pagination, duplicates, and domain/zone bindings are validated. Verified by: `src/adapters/tests.rs`.
- **Partial observation publication**: every logical read and final fence check must succeed before a sanitized observation is returned. Verified by: `src/adapters/tests.rs`.
- **Backup authority confusion**: Secure Host exports no GDBK container, SQLCipher key, backup handle, journal, projection, candidate, or restore callback; `ProviderSecret::encode_portable_bytes` / `decode_portable_bytes` (ADR-0037) only encode/validate opaque secret bytes for Desktop portable vault orchestration. Verified by: `tests/public_surface.rs`, local-storage public-surface tests, and source scan of the sibling crates.
- **OAuth redirect, state, or credential substitution**: the Cloud origin, client, callback, S256 challenge, exact query fields, opaque token formats, and Keychain purpose are fixed and strictly checked; all secret-bearing debug output is redacted. Verified by: `src/desktop_oauth.rs` and `../../apps/desktop/src-tauri/src/oauth_runtime.rs` tests.
- **Refresh response loss**: the refresh token and one unpredictable logical-rotation request identity share an exact Keychain record, allowing restart to repeat the same outcome-unknown request without presenting a new identity or exposing either value. Verified by: `src/desktop_oauth.rs` tests.
- **Device proof substitution**: the challenge callback must match the pending state, local device and local key before the purpose-fixed Ed25519 transcript can be signed. Verified by: `src/desktop_device_identity.rs` and `src/desktop_oauth.rs` tests.
- **Authorization registry substitution**: build-pinned registry JSON rejects unknown fields, malformed/duplicate keys, missing purposes and oversized input; unknown or revoked-by-omission `kid` values fail closed. Verified by: `src/desktop_authorization_verifier.rs` tests.

## Contracts

- **DesktopOAuthAttempt** (defined in: src/desktop_oauth.rs): native-only PKCE verifier/state and exact callback admission. Consumers: `../../apps/desktop/src-tauri/src/oauth_runtime.rs`.
- **DesktopDeviceIdentity** (defined in: src/desktop_device_identity.rs): purpose-isolated Keychain identity that can sign only Desktop login-proof transcripts. Consumers: `src/desktop_oauth.rs`, `../../apps/desktop/src-tauri/src/oauth_runtime.rs`, `../../apps/desktop/src-tauri/src/execution_context_native.rs`.
- **DesktopAccessToken** (defined in: src/desktop_oauth.rs): strictly validated zeroizing memory-only access credential. Consumers: `../../apps/desktop/src-tauri/src/native_cloud_session.rs`.
- **DesktopRefreshToken** (defined in: src/desktop_oauth.rs): strictly validated zeroizing refresh credential admitted to purpose-isolated OS custody. Consumers: `../../apps/desktop/src-tauri/src/native_cloud_session.rs`.
- **DesktopRefreshRequestId** (defined in: src/desktop_oauth.rs): unpredictable, redacted identity durably paired with the presented refresh token until one logical rotation reaches a known result. Consumers: `../../apps/desktop/src-tauri/src/native_cloud_session.rs`.
- **Provider credentials & adapters** (defined in: src/credentials.rs, src/adapters/): Guarded OS Keychain custody (`capture`/`publish`/`rotate`/`load`/`purge_provider_credential_guarded`), portable secret byte codecs (`encode_portable_bytes`/`decode_portable_bytes`, ADR-0037), and orthogonal capability trait adapters across 11 platforms (Cloudflare, Spaceship, Atom, Afternic, Namecheap, GoDaddy, Porkbun, Sedo, Aliyun, eName, 22.cn); provider request, response, method, and transport types remain crate-private. Consumers: `../../apps/desktop/src-tauri/src/provider_runtime/*` (including `webview_session_capture.rs` for ADR-0038 isolated zero-IPC session capture) and `../../apps/desktop/src-tauri/src/portable_vault.rs`.
- **VerifiedLocalWorkspaceBindingParams** (defined in: src/local_workspace_binding.rs): Single validated constructor input for server-verified workspace authority, avoiding positional epoch, digest, and deadline confusion. Verified as a public-surface contract by `tests/public_surface.rs` (no current Tauri consumer).

## Open Questions

- [x] Native provider secret provisioning is composed through the private Tauri Provider credential orchestrator (`provider_runtime/connections.rs`); customer availability still requires Renderer and external Provider/native qualification. (open since: 2026-08)

## Backup Separation

This crate has no GDBK container, SQLCipher key, backup handle, journal, projection, candidate, or restore implementation or dependency. `ProviderSecret::encode_portable_bytes` and `decode_portable_bytes` (ADR-0037) only encode and validate opaque provider secret bytes for Desktop portable vault orchestration (`../../apps/desktop/src-tauri/src/portable_vault.rs`). The complete backup boundary is documented by
`../local-storage/README.md` and
`../../docs/adr/0023-business-backup-and-recovery.md`.


## Unified provider execution and power admission

All 11 implemented platform adapters (Cloudflare, Spaceship, Atom, Afternic, Namecheap, GoDaddy, Porkbun, Sedo, Aliyun, eName, and 22.cn) keep account identities, API keys/secrets/cookies, fixed endpoints, and raw responses in Native (ADR-0036). For private CN providers (`ename`, `22cn`), session cookies are captured through the isolated zero-IPC WebView flow in `../../apps/desktop/src-tauri/src/provider_runtime/webview_session_capture.rs` (ADR-0038). The desktop runtime (`../../apps/desktop/src-tauri/src/provider_runtime/`) accepts only local-storage's exact connection and workflow/claim tuples, runs preflight, write, and reconciliation steps through the orthogonal adapter traits, and leaves plans, attempts, results, and binding changes with the sole local-storage writer. Source composition does not grant real-provider qualification.

Power registration owns OS callbacks on the main thread and exports only safe epoch/commit guards.
Only `src/native_power/windows.rs` and `src/native_power/macos.rs` admit unsafe registration/teardown;
see [ADR-0006](../../docs/adr/0006-runtime-and-security-boundaries.md). Current power fencing covers
the delist runner/approval, not every older connection flow. Target-source compilation and Linux
unit tests do not replace Windows/macOS registration, sleep/wake or full-application qualification.
