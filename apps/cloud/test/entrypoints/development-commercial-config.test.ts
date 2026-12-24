import { describe, expect, it } from "vitest";

import { parseStripeTestProviderConfiguration } from "../../src/entrypoints/development-commercial-config";

const configuration = () => ({
  schemaVersion: 1,
  mode: "stripe_test",
  stripe: {
    apiKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    monthlyPriceId: "price_monthly",
    annualPriceId: "price_annual",
    tenYearPriceId: "price_tenyear",
    campaign: {
      code: "LAUNCH20",
      couponId: "coupon_launch20",
      monthlyAmountMinor: 784,
      annualAmountMinor: 7_840,
      tenYearAmountMinor: 39_840,
    },
  },
  returnUrls: {
    successUrl: "https://account.gooddealer.com/billing/success",
    cancelUrl: "https://account.gooddealer.com/billing/cancel",
  },
  policy: {
    subscriptionPlan: "pro",
    fixedTermPlan: "ten-year",
    featureEntitlements: ["cloudflare:dns:observe", "feature:portfolio", "feature:provider-read"],
    offlineGraceSeconds: 259_200,
    credentialRefreshSeconds: 86_400,
  },
});

describe("Stripe test provider configuration", () => {
  it("accepts the exact test-mode deployment shape", () => {
    expect(parseStripeTestProviderConfiguration(configuration())).toMatchObject({
      monthlyPriceId: "price_monthly",
      policy: { subscriptionPlan: "pro", offlineGraceSeconds: 259_200 },
    });
    for (const apiKey of ["rk_test_fixture", "rkcs_test_fixture"]) {
      expect(parseStripeTestProviderConfiguration({
        ...configuration(), stripe: { ...configuration().stripe, apiKey },
      }).apiKey).toBe(apiKey);
    }
  });

  it("rejects live keys, publishable keys, unexpected fields, unsafe return URLs, and unordered features", () => {
    for (const apiKey of ["sk_live_fixture", "rk_live_fixture", "rkcs_live_fixture", "pk_test_fixture"]) {
      expect(() => parseStripeTestProviderConfiguration({
        ...configuration(), stripe: { ...configuration().stripe, apiKey },
      })).toThrow(/test API key/u);
    }
    expect(() => parseStripeTestProviderConfiguration({ ...configuration(), unexpected: true })).toThrow(/invalid/u);
    expect(() => parseStripeTestProviderConfiguration({
      ...configuration(), returnUrls: { ...configuration().returnUrls, successUrl: "https://evil.example/billing/success" },
    })).toThrow(/return URL/u);
    expect(() => parseStripeTestProviderConfiguration({
      ...configuration(), policy: { ...configuration().policy,
        featureEntitlements: ["feature:provider-read", "feature:portfolio"] },
    })).toThrow(/strictly ascending/u);
  });

  it("accepts explicit local-only, Afternic, and SellerHub policies without inventing features", () => {
    for (const features of [["feature:portfolio", "feature:provider-read"],
      ["afternic:marketplace:observe", "afternic:marketplace:write"],
      ["spaceship:marketplace:observe", "spaceship:marketplace:write"]]) {
      expect(parseStripeTestProviderConfiguration({
        ...configuration(), policy: { ...configuration().policy, featureEntitlements: features },
      }).policy.featureEntitlements).toEqual(features);
    }
  });

  it("accepts separated providerCapabilities, bundle entitlements, and kill-switches while rejecting unsafe kill-switches", () => {
    const base = configuration();
    const separated = parseStripeTestProviderConfiguration({
      ...base,
      policy: {
        ...base.policy,
        featureEntitlements: ["bundle:pro-providers", "feature:portfolio", "feature:provider-read"],
        providerCapabilities: ["afternic:marketplace:observe", "afternic:marketplace:write", "cloudflare:dns:observe"],
        disabledCapabilities: ["afternic:marketplace:write"],
      },
    });
    expect(separated.policy.providerCapabilities).toEqual([
      "afternic:marketplace:observe",
      "afternic:marketplace:write",
      "cloudflare:dns:observe",
    ]);
    expect(separated.policy.disabledCapabilities).toEqual(["afternic:marketplace:write"]);

    expect(() => parseStripeTestProviderConfiguration({
      ...base,
      policy: {
        ...base.policy,
        featureEntitlements: ["bundle:pro-providers", "feature:portfolio"],
        providerCapabilities: ["afternic:marketplace:observe", "afternic:marketplace:write"],
        disabledCapabilities: ["afternic:marketplace:observe"],
      },
    })).toThrow(/disabled capabilities leave an invalid Provider capability dependency/u);

    expect(() => parseStripeTestProviderConfiguration({
      ...base,
      policy: {
        ...base.policy,
        featureEntitlements: ["bundle:pro-providers", "feature:portfolio"],
      },
    })).toThrow(/requires explicit providerCapabilities/u);
  });

  it("rejects writes without their explicit observation dependency", () => {
    expect(() => parseStripeTestProviderConfiguration({
      ...configuration(), policy: { ...configuration().policy,
        featureEntitlements: ["afternic:marketplace:write", "cloudflare:dns:observe"] },
    })).toThrow(/capability dependency/u);
  });

  it("accepts only namespaced lowercase capability names", () => {
    for (const invalid of ["portfolio", "Feature:portfolio", "feature:", ":portfolio", "feature:port folio"]) {
      expect(() => parseStripeTestProviderConfiguration({
        ...configuration(), policy: { ...configuration().policy,
          featureEntitlements: ["cloudflare:dns:observe", invalid].sort() },
      })).toThrow(/feature entitlements is invalid/u);
    }
  });
});
