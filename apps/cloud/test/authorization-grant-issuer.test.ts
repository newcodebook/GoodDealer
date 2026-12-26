import { grantCommercialTerms } from "../src/modules/devices/authorization-grant-issuer";
import { generateKeyPairSync, sign } from "node:crypto";

import {
  encodeDesktopAuthorizationGrantSignatureTranscript,
  type DesktopAuthorizationGrant,
} from "@gooddealer/protocol/devices";
import { describe, expect, it } from "vitest";

import {
  DESKTOP_AUTHORIZATION_GRANT_KEY_PURPOSE,
  DenyingDesktopAuthorizationGrantSigner,
  DesktopAuthorizationGrantIssuer,
  type DesktopAuthorizationGrantSigner,
} from "../src/modules/devices/index";

const lease = {
  schemaVersion: 1,
  typ: "gd.active-device-lease.v1",
  iss: "https://accounts.gooddealer.com",
  aud: "gooddealer-desktop/active-device-lease",
  kid: "lease-key-1",
  accountId: "account-a",
  deviceId: "device-a",
  accountSecurityEpoch: 3,
  jti: "lease-a",
  issuedAt: "2026-08-30T00:00:00Z",
  expiresAt: "2026-08-31T00:00:00Z",
  payload: {
    leaseEpoch: 5,
    renewAfter: "2026-08-30T00:05:00Z",
    onlineExpiresAt: "2026-08-30T00:15:00Z",
    offlineExecuteUntil: "2026-08-31T00:00:00Z",
  },
  signature: "bGVhc2Utc2lnbmF0dXJl",
} as const;

const commercialSnapshot = {
  sourceEventId: "payment-event-2",
  sourceRevision: 2,
  occurredAt: "2026-08-29T00:00:00Z",
  state: "active",
  licenseId: "license-pro",
  plan: "pro",
  entitlementKind: "subscription",
  commercialExpiresAt: "2026-09-30T00:00:00Z",
  offlineGraceUntil: "2026-10-03T00:00:00Z",
  credentialRefreshDueAt: "2026-09-01T00:00:00Z",
  featureEntitlements: ["cloudflare:dns:observe", "feature:portfolio"],
  versionEntitlement: { kind: "subscription_supported" },
} as const;

describe("Desktop authorization Grant issuer", () => {
  it("publishes only a signer-returned envelope independently verified against exact claims", async () => {
    const issuer = new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(false));
    const result = await issuer.issue({
      accountId: "account-a",
      deviceId: "device-a",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: commercialSnapshot, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    });
    expect(result).toMatchObject({
      issued: true,
      grant: { workspace: { workspaceId: "workspace-a" }, activeDeviceLease: { jti: "lease-a" } },
    });
    expect(result.issued && result.receiptDigest).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("carries the ledger's Grant revision and a digest bound to it", async () => {
    const issuer = new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(false));
    const base = {
      accountId: "account-a", deviceId: "device-a", workspaceId: "workspace-a", activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: commercialSnapshot, trustedNow: "2026-08-30T00:00:00Z",
    };
    const first = await issuer.issue({ ...base, grantRevision: 3 });
    const second = await issuer.issue({ ...base, grantRevision: 4 });
    if (!first.issued || !second.issued) throw new Error("expected Grants");
    expect(first.grant.commercialAuthority.entitlementRevision).toBe(3);
    expect(second.grant.commercialAuthority.entitlementRevision).toBe(4);
    // A new revision for the same snapshot never reuses a digest a Desktop floor already holds.
    expect(second.grant.commercialAuthority.entitlementProjectionDigest)
      .not.toBe(first.grant.commercialAuthority.entitlementProjectionDigest);
    expect(grantCommercialTerms({ ...commercialSnapshot, featureEntitlements: [...commercialSnapshot.featureEntitlements] }).capabilities).toEqual(first.grant.commercialAuthority.capabilities);
    await expect(issuer.issue({ ...base, grantRevision: 1 })).rejects.toThrow(TypeError);
    await expect(issuer.issue({ ...base, grantRevision: 2.5 })).rejects.toThrow(TypeError);
  });

  it("fails closed for disabled signing, subject mismatch, and signer claim substitution", async () => {
    await expect(new DesktopAuthorizationGrantIssuer(
      new DenyingDesktopAuthorizationGrantSigner(),
    ).issue({
      accountId: "account-a",
      deviceId: "device-a",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: commercialSnapshot, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    }))
      .resolves.toEqual({ issued: false, code: "GRANT_SIGNING_DISABLED" });
    await expect(new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(false)).issue({
      accountId: "account-a",
      deviceId: "other-device",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: commercialSnapshot, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    })).rejects.toThrow(/does not match/u);
    await expect(new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(true)).issue({
      accountId: "account-a",
      deviceId: "device-a",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: commercialSnapshot, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    })).rejects.toThrow(/invalid authority/u);
  });

  it.each([
    { state: "grace" },
    { commercialExpiresAt: "2026-08-30T00:00:00Z" },
  ])("rejects inactive or expired commercial authority", async (override) => {
    const signer = new FixedGrantSigner(false);
    await expect(new DesktopAuthorizationGrantIssuer(signer).issue({
      accountId: "account-a",
      deviceId: "device-a",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: { ...commercialSnapshot, ...override }, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    })).rejects.toThrow(/commercial authority/u);
    expect(signer.calls).toBe(0);
  });

  it.each([
    [[], []],
    [["feature:portfolio", "feature:provider-read"], []],
    [["cloudflare:dns:observe", "feature:portfolio"], ["cloudflare:dns:observe"]],
    [["cloudflare:registrar:observe", "feature:portfolio"], ["cloudflare:registrar:observe"]],
    [["cloudflare:dns:*", "cloudflare:dns:observe", "cloudflare:dns:write"], ["cloudflare:dns:observe", "cloudflare:dns:write"]],
    [["aliyun:dns:observe", "aliyun:dns:write"], ["aliyun:dns:observe", "aliyun:dns:write"]],
    [["aliyun:registrar:observe", "feature:portfolio"], ["aliyun:registrar:observe"]],
    [["atom:marketplace:observe", "feature:portfolio"], ["atom:marketplace:observe"]],
    [["godaddy:dns:observe", "godaddy:dns:write"], ["godaddy:dns:observe", "godaddy:dns:write"]],
    [["feature:portfolio", "godaddy:registrar:observe"], ["godaddy:registrar:observe"]],
    [["22cn:dns:observe", "22cn:dns:write"], ["22cn:dns:observe", "22cn:dns:write"]],
    [["22cn:marketplace:observe", "22cn:marketplace:write"], ["22cn:marketplace:observe", "22cn:marketplace:write"]],
    [["22cn:registrar:observe", "22cn:registrar:write"], ["22cn:registrar:observe", "22cn:registrar:write"]],
    [["ename:dns:observe", "ename:dns:write"], ["ename:dns:observe", "ename:dns:write"]],
    [["ename:marketplace:observe", "ename:marketplace:write"], ["ename:marketplace:observe", "ename:marketplace:write"]],
    [["ename:registrar:observe", "ename:registrar:write"], ["ename:registrar:observe", "ename:registrar:write"]],
    [["namecheap:dns:observe", "namecheap:dns:write"], ["namecheap:dns:observe", "namecheap:dns:write"]],
    [["namecheap:registrar:observe", "namecheap:registrar:write"], ["namecheap:registrar:observe", "namecheap:registrar:write"]],
    [["feature:portfolio", "porkbun:registrar:observe"], ["porkbun:registrar:observe"]],
    [["feature:portfolio", "porkbun:dns:observe"], ["porkbun:dns:observe"]],
    [["porkbun:dns:observe", "porkbun:dns:write"], ["porkbun:dns:observe", "porkbun:dns:write"]],
    [["sedo:marketplace:observe", "sedo:marketplace:write"], ["sedo:marketplace:observe", "sedo:marketplace:write"]],
    [["spaceship:dns:observe", "spaceship:dns:write"], ["spaceship:dns:observe", "spaceship:dns:write"]],
    [["feature:portfolio", "spaceship:registrar:observe"], ["spaceship:registrar:observe"]],
    [["feature:portfolio", "spaceship:marketplace:observe"], ["spaceship:marketplace:observe"]],
    [["spaceship:marketplace:observe", "spaceship:marketplace:write"],
      ["spaceship:marketplace:observe", "spaceship:marketplace:write"]],
    [["afternic:marketplace:observe"], ["afternic:marketplace:observe"]],
    [["afternic:marketplace:observe", "afternic:marketplace:write", "cloudflare:dns:observe"],
      ["afternic:marketplace:observe", "afternic:marketplace:write", "cloudflare:dns:observe"]],
  ])("signs only the exact supported feature intersection %#", async (features, expected) => {
    const result = await new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(false)).issue({
      accountId: "account-a", deviceId: "device-a", workspaceId: "workspace-a", activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: { ...commercialSnapshot, featureEntitlements: features }, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    });
    expect(result).toMatchObject({ issued: true, grant: { schemaVersion: 4, typ: "gd.desktop-authorization-grant.v4",
      commercialAuthority: { schemaVersion: 2, capabilities: expected } } });
  });

  it.each([
    ["afternic:marketplace:write", "cloudflare:dns:observe"],
    ["aliyun:dns:write", "aliyun:registrar:observe"],
    ["godaddy:dns:write", "godaddy:registrar:observe"],
    ["22cn:dns:write", "22cn:registrar:observe"],
    ["22cn:marketplace:write", "22cn:registrar:observe"],
    ["22cn:registrar:write", "ename:registrar:observe"],
    ["ename:dns:write", "ename:registrar:observe"],
    ["ename:marketplace:write", "ename:registrar:observe"],
    ["ename:registrar:write", "godaddy:registrar:observe"],
    ["namecheap:dns:write", "namecheap:registrar:observe"],
    ["namecheap:registrar:write", "porkbun:registrar:observe"],
    ["porkbun:dns:write", "porkbun:registrar:observe"],
    ["sedo:marketplace:write", "spaceship:registrar:observe"],
    ["spaceship:dns:write", "spaceship:registrar:observe"],
    ["spaceship:marketplace:write", "spaceship:registrar:observe"],
  ])("never repairs write-only features into a more powerful signed authority (%s)", async (write, unrelatedObservation) => {
    const signer = new FixedGrantSigner(false);
    await expect(new DesktopAuthorizationGrantIssuer(signer).issue({
      accountId: "account-a", deviceId: "device-a", workspaceId: "workspace-a", activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: { ...commercialSnapshot, featureEntitlements: [write, unrelatedObservation] }, grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    })).rejects.toThrow(/require (?:registrar )?observation/u);
    expect(signer.calls).toBe(0);
  });

  it("resolves active Grant capabilities through an injected CommercialCapabilityPolicy and fails closed for unknown plans", async () => {
    const { createCommercialCapabilityPolicy } = await import("../src/modules/licensing/index");
    const policy = createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: ["cloudflare:dns:observe", "sedo:marketplace:observe", "sedo:marketplace:write"],
      },
      disabledCapabilities: ["sedo:marketplace:write"],
    });
    const issuer = new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(false), policy);
    const issued = await issuer.issue({
      accountId: "account-a",
      deviceId: "device-a",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: {
        ...commercialSnapshot,
        plan: "pro",
        featureEntitlements: ["bundle:pro-providers", "feature:portfolio"],
      },
      grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    });
    expect(issued).toMatchObject({
      issued: true,
      grant: {
        commercialAuthority: {
          capabilities: ["cloudflare:dns:observe", "sedo:marketplace:observe"],
        },
      },
    });

    const unknownPlan = await issuer.issue({
      accountId: "account-a",
      deviceId: "device-a",
      workspaceId: "workspace-a",
      activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: {
        ...commercialSnapshot,
        plan: "legacy-other",
        featureEntitlements: ["cloudflare:dns:observe"],
      },
      grantRevision: 3,
      trustedNow: "2026-08-30T00:00:00Z",
    });
    expect(unknownPlan).toMatchObject({
      issued: true,
      grant: { commercialAuthority: { capabilities: [] } },
    });
  });

  it("rejects a correctly signed but substituted capability set", async () => {
    await expect(new DesktopAuthorizationGrantIssuer(new FixedGrantSigner(false, true)).issue({
      accountId: "account-a", deviceId: "device-a", workspaceId: "workspace-a", activeDeviceLease: lease,
      authoritativeEntitlementSnapshot: commercialSnapshot, grantRevision: 3, trustedNow: "2026-08-30T00:00:00Z",
    })).rejects.toThrow(/invalid authority/u);
  });
});

class FixedGrantSigner implements DesktopAuthorizationGrantSigner {
  readonly #privateKey;
  readonly #publicKey;
  calls = 0;

  constructor(private readonly substituteWorkspace: boolean, private readonly substituteCapabilities = false) {
    const pair = generateKeyPairSync("ed25519");
    this.#privateKey = pair.privateKey;
    this.#publicKey = pair.publicKey;
  }

  async sign(input: Parameters<DesktopAuthorizationGrantSigner["sign"]>[0]) {
    this.calls += 1;
    expect(input.purpose).toBe(DESKTOP_AUTHORIZATION_GRANT_KEY_PURPOSE);
    const envelope: DesktopAuthorizationGrant = {
      ...input.claims,
      commercialAuthority: this.substituteCapabilities
        ? { ...input.claims.commercialAuthority, capabilities: ["afternic:marketplace:observe", "afternic:marketplace:write", "cloudflare:dns:observe"] }
        : input.claims.commercialAuthority,
      workspace: this.substituteWorkspace
        ? { workspaceId: "workspace-substituted", kind: "personal_default" }
        : input.claims.workspace,
      kid: "grant-key-1",
      signature: "AA",
    };
    const signature = sign(
      null,
      encodeDesktopAuthorizationGrantSignatureTranscript(envelope),
      this.#privateKey,
    ).toString("base64url");
    return {
      signed: true as const,
      envelope: { ...envelope, signature },
      verificationKey: this.#publicKey,
      receipt: new Uint8Array([1, 2, 3]),
    };
  }
}
