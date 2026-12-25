import { describe, expect, it } from "vitest";

import {
  COMMERCIAL_PRO_BUNDLE_ENTITLEMENT,
  createCommercialCapabilityPolicy,
  resolveCommercialCapabilities,
} from "../src/modules/licensing/index";

describe("Commercial capability policy", () => {
  it("resolves newly released plan capabilities for existing legacy snapshots without rewriting billing history", () => {
    const policy = createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: [
          "afternic:marketplace:observe",
          "afternic:marketplace:write",
          "cloudflare:dns:observe",
          "cloudflare:dns:write",
          "sedo:marketplace:observe",
          "sedo:marketplace:write",
        ],
      },
    });
    const legacySnapshot = {
      plan: "pro",
      featureEntitlements: [
        "afternic:marketplace:observe",
        "afternic:marketplace:write",
        "cloudflare:dns:observe",
        "feature:portfolio",
      ],
    };
    expect(resolveCommercialCapabilities(legacySnapshot, policy)).toEqual([
      "afternic:marketplace:observe",
      "afternic:marketplace:write",
      "cloudflare:dns:observe",
      "cloudflare:dns:write",
      "sedo:marketplace:observe",
      "sedo:marketplace:write",
    ]);
  });

  it("resolves coarse commercial bundle snapshots through the plan directory", () => {
    const policy = createCommercialCapabilityPolicy({
      planCapabilities: {
        "ten-year": ["cloudflare:dns:observe", "spaceship:registrar:observe"],
      },
    });
    expect(resolveCommercialCapabilities({
      plan: "ten-year",
      featureEntitlements: [COMMERCIAL_PRO_BUNDLE_ENTITLEMENT, "feature:portfolio"],
    }, policy)).toEqual(["cloudflare:dns:observe", "spaceship:registrar:observe"]);
  });

  it("immediately strips kill-switched capabilities even when legacy snapshots still list them", () => {
    const policy = createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: [
          "afternic:marketplace:observe",
          "afternic:marketplace:write",
          "cloudflare:dns:observe",
        ],
      },
      disabledCapabilities: ["afternic:marketplace:write"],
    });
    expect(resolveCommercialCapabilities({
      plan: "pro",
      featureEntitlements: [
        "afternic:marketplace:observe",
        "afternic:marketplace:write",
        "cloudflare:dns:observe",
      ],
    }, policy)).toEqual(["afternic:marketplace:observe", "cloudflare:dns:observe"]);
  });

  it("fails closed when a kill-switch disables observation while leaving its paired write enabled", () => {
    expect(() => createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: ["afternic:marketplace:observe", "afternic:marketplace:write"],
      },
      disabledCapabilities: ["afternic:marketplace:observe"],
    })).toThrow(/observation/u);
    expect(() => createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: ["aliyun:dns:observe", "aliyun:dns:write"],
      },
      disabledCapabilities: ["aliyun:dns:observe"],
    })).toThrow(/observation/u);
    expect(() => createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: ["namecheap:dns:observe", "namecheap:dns:write"],
      },
      disabledCapabilities: ["namecheap:dns:observe"],
    })).toThrow(/observation/u);
    expect(() => createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: ["namecheap:registrar:observe", "namecheap:registrar:write"],
      },
      disabledCapabilities: ["namecheap:registrar:observe"],
    })).toThrow(/observation/u);
  });

  it("fails closed to empty capabilities for unconfigured plans and enforces exact match without a policy", () => {
    const policy = createCommercialCapabilityPolicy({
      planCapabilities: {
        pro: ["cloudflare:dns:observe"],
      },
    });
    expect(resolveCommercialCapabilities({
      plan: "enterprise-unknown",
      featureEntitlements: ["cloudflare:dns:observe"],
    }, policy)).toEqual([]);

    expect(resolveCommercialCapabilities({
      plan: "pro",
      featureEntitlements: ["cloudflare:dns:observe", "feature:portfolio"],
    })).toEqual(["cloudflare:dns:observe"]);
    expect(() => resolveCommercialCapabilities({
      plan: "pro",
      featureEntitlements: ["sedo:marketplace:write", "feature:portfolio"],
    })).toThrow(/observation/u);
  });
});
