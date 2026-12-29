import { describe, expect, it } from "vitest";

import {
  compositeOperationPlanSummarySchema,
  dnsProviderCapabilityDescriptors,
  marketplaceCapabilityDescriptorFor,
  marketplaceListingTermsSpecSchema,
  nameserverHostSchema,
  registrarNameserverCapabilityDescriptors,
  validateMarketplaceTermsAgainstDescriptors,
} from "../src/domain-providers/index";

describe("domain provider workflow contracts", () => {
  it("preserves exact per-platform marketplace, DNS, and registrar capabilities and limits", () => {
    const afternic = marketplaceCapabilityDescriptorFor("afternic")!;
    const spaceship = marketplaceCapabilityDescriptorFor("spaceship")!;
    const atom = marketplaceCapabilityDescriptorFor("atom")!;
    const sedo = marketplaceCapabilityDescriptorFor("sedo")!;
    const ename = marketplaceCapabilityDescriptorFor("ename")!;
    const twentyTwoCn = marketplaceCapabilityDescriptorFor("22cn")!;

    expect(afternic.supportsDecimalCents).toBe(false);
    expect(afternic.supportsZeroClearingPrice).toBe(true);
    expect(afternic.minOfferMinCents).toBe(2_000);
    expect(afternic.maxBatchSize).toBe(500);
    expect(afternic.maxPriceCents).toBe(4_999_999_900);
    expect(afternic.supportedFields.hidePrice).toBe(true);

    expect(spaceship.supportsDecimalCents).toBe(true);
    expect(spaceship.maxBatchSize).toBe(500);

    expect(atom.supportsDecimalCents).toBe(false);
    expect(atom.maxBatchSize).toBe(500);
    expect(atom.maxPriceCents).toBe(4_999_999_900);

    expect(sedo.supportedCurrencies).toEqual(["USD", "EUR", "GBP"]);
    expect(sedo.supportsDecimalCents).toBe(true);
    expect(sedo.maxBatchSize).toBe(50);
    expect(sedo.requiresExplicitDisclosure).toBe(true);
    expect(sedo.disclosureCode).toBe("sedo_domain_insert");
    expect(sedo.supportedFields.minOfferPrice).toBe(true);
    expect(sedo.supportedFields.fixedPrice).toBe(true);
    expect(sedo.supportedFields.domainLanguage).toBe(true);

    expect(ename.supportedCurrencies).toEqual(["CNY"]);
    expect(ename.supportsDecimalCents).toBe(false);
    expect(ename.supportedActions).toEqual(["reprice_listing", "delist_listing"]);
    expect(twentyTwoCn.supportedCurrencies).toEqual(["CNY"]);
    expect(twentyTwoCn.supportsDecimalCents).toBe(false);
    expect(twentyTwoCn.supportedActions).toEqual(["reprice_listing"]);

    expect(dnsProviderCapabilityDescriptors.map((entry) => entry.platform)).toEqual([
      "cloudflare",
      "porkbun",
      "godaddy",
      "aliyun",
      "spaceship",
      "namecheap",
      "ename",
      "22cn",
    ]);
    const aliyunDns = dnsProviderCapabilityDescriptors.find((entry) => entry.platform === "aliyun");
    const godaddyDns = dnsProviderCapabilityDescriptors.find((entry) => entry.platform === "godaddy");
    const spaceshipDns = dnsProviderCapabilityDescriptors.find((entry) => entry.platform === "spaceship");
    const namecheapDns = dnsProviderCapabilityDescriptors.find((entry) => entry.platform === "namecheap");
    const enameDns = dnsProviderCapabilityDescriptors.find((entry) => entry.platform === "ename");
    const twentyTwoCnDns = dnsProviderCapabilityDescriptors.find((entry) => entry.platform === "22cn");
    expect(aliyunDns?.supportsZoneProvision).toBe(true);
    expect(aliyunDns?.supportsRecordImport).toBe(true);
    expect(aliyunDns?.supportsVerificationTxtWrite).toBe(true);
    expect(godaddyDns?.supportsVerificationTxtWrite).toBe(true);
    expect(spaceshipDns?.supportsVerificationTxtWrite).toBe(true);
    expect(namecheapDns?.supportsVerificationTxtWrite).toBe(true);
    expect(enameDns?.supportsVerificationTxtWrite).toBe(true);
    expect(twentyTwoCnDns?.supportsVerificationTxtWrite).toBe(true);
    expect(
      registrarNameserverCapabilityDescriptors.find((entry) => entry.platform === "cloudflare")?.mode,
    ).toBe("official_api_absent");
    expect(
      registrarNameserverCapabilityDescriptors.find((entry) => entry.platform === "namecheap"),
    ).toMatchObject({
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 12,
      pollingIntervalSeconds: 20,
    });
    expect(
      registrarNameserverCapabilityDescriptors.find((entry) => entry.platform === "ename"),
    ).toMatchObject({
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 6,
      pollingIntervalSeconds: 20,
    });
    expect(
      registrarNameserverCapabilityDescriptors.find((entry) => entry.platform === "22cn"),
    ).toMatchObject({
      mode: "automatic_api",
      minNameservers: 2,
      maxNameservers: 6,
      pollingIntervalSeconds: 20,
    });
    expect(
      registrarNameserverCapabilityDescriptors.find((entry) => entry.platform === "spaceship")?.pollingIntervalSeconds,
    ).toBe(65);
  });

  it("enforces whole-dollar, clearing-zero, minOffer, EUR/GBP, and disclosure parity", () => {
    const afternic = marketplaceCapabilityDescriptorFor("afternic")!;
    const spaceship = marketplaceCapabilityDescriptorFor("spaceship")!;
    const sedo = marketplaceCapabilityDescriptorFor("sedo")!;

    const baseTerms = marketplaceListingTermsSpecSchema.parse({
      currency: "USD",
      buyNowCents: 1299,
      floorPriceCents: null,
      minOfferCents: null,
      autoAcceptCents: null,
      hidden: null,
      leaseToOwn: null,
      leaseMaxMonths: null,
      forSale: null,
      disclosureAccepted: false,
    });

    // Spaceship alone accepts decimal cents
    expect(
      validateMarketplaceTermsAgainstDescriptors(baseTerms, [spaceship], "reprice_listing"),
    ).toEqual([]);
    // Mixed Afternic + Spaceship rejects fractional cents rather than rounding, attributing only afternic
    const mixedFractionalErrors = validateMarketplaceTermsAgainstDescriptors(
      { ...baseTerms, buyNowCents: 1050 },
      [spaceship, afternic],
      "reprice_listing",
    );
    expect(mixedFractionalErrors.length).toBeGreaterThan(0);
    expect(mixedFractionalErrors.some((message) => message.includes("afternic"))).toBe(true);
    expect(mixedFractionalErrors.some((message) => message.includes("spaceship"))).toBe(false);

    // Afternic allows clearing floorPriceCents = 0 while enforcing minOffer >= 2000 and supporting hidden
    const afternicClearFloor = marketplaceListingTermsSpecSchema.parse({
      ...baseTerms,
      buyNowCents: 250_000,
      floorPriceCents: 0,
      minOfferCents: 2_000,
      hidden: true,
    });
    expect(
      validateMarketplaceTermsAgainstDescriptors(afternicClearFloor, [afternic], "update_terms"),
    ).toEqual([]);
    expect(
      validateMarketplaceTermsAgainstDescriptors(
        { ...afternicClearFloor, minOfferCents: 1_900 },
        [afternic],
        "update_terms",
      ).length,
    ).toBeGreaterThan(0);

    // Sedo accepts EUR + fixedPrice + domainLanguage when disclosure is confirmed
    const sedoEur = marketplaceListingTermsSpecSchema.parse({
      ...baseTerms,
      currency: "EUR",
      buyNowCents: 15_050,
      forSale: true,
      disclosureAccepted: true,
      extensions: { sedo: { fixedPrice: true, domainLanguage: "en" } },
    });
    expect(
      validateMarketplaceTermsAgainstDescriptors(sedoEur, [sedo], "create_listing"),
    ).toEqual([]);
    expect(
      validateMarketplaceTermsAgainstDescriptors(sedoEur, [afternic, sedo], "create_listing").length,
    ).toBeGreaterThan(0);
    expect(
      validateMarketplaceTermsAgainstDescriptors(
        { ...sedoEur, currency: "USD", disclosureAccepted: false },
        [sedo],
        "create_listing",
      ),
    ).toEqual(["sedo requires explicit disclosure confirmation"]);
  });

  it("enforces high-risk classification, unmigrated record visibility, and DAG references on DNS switches", () => {
    const valid = {
      schemaVersion: 1,
      planId: "plan-dns-1",
      intentKind: "switch_dns_provider",
      riskLevel: "high",
      totalItems: 1,
      automaticStepsCount: 2,
      manualStepsCount: 0,
      blockedStepsCount: 0,
      planHash: "a".repeat(64),
      steps: [
        {
          stepId: "step-1",
          dependsOnStepId: null,
          entityId: "biteyou.com",
          platform: "cloudflare",
          capabilityId: "dns.zone.provision",
          stepKind: "dns_zone_provision",
          mode: "automatic",
          blockedReason: null,
          manualInstructionSummary: null,
          oldNameservers: ["ns1.ename.net", "ns2.ename.net"],
          newNameservers: ["alan.ns.cloudflare.com", "vera.ns.cloudflare.com"],
          migratedRecordCount: 4,
          unmigratedRecordCount: 1,
          sourceObservationMissing: false,
          unmigratedRecordWarning: "1 non-migrated MX/CAA/SRV record detected; recreate manually before cutover.",
        },
        {
          stepId: "step-2",
          dependsOnStepId: "step-1",
          entityId: "biteyou.com",
          platform: "spaceship",
          capabilityId: "nameservers.manage",
          stepKind: "registrar_nameserver_update",
          mode: "automatic",
          blockedReason: null,
          manualInstructionSummary: null,
          oldNameservers: ["ns1.ename.net", "ns2.ename.net"],
          newNameservers: ["alan.ns.cloudflare.com", "vera.ns.cloudflare.com"],
          migratedRecordCount: 0,
          unmigratedRecordCount: 0,
          sourceObservationMissing: false,
          unmigratedRecordWarning: null,
        },
      ],
    };

    expect(compositeOperationPlanSummarySchema.parse(valid)).toEqual(valid);
    expect(
      compositeOperationPlanSummarySchema.safeParse({ ...valid, riskLevel: "medium" }).success,
    ).toBe(false);
    expect(
      compositeOperationPlanSummarySchema.safeParse({
        ...valid,
        steps: [valid.steps[0], { ...valid.steps[1], dependsOnStepId: "missing-step" }],
      }).success,
    ).toBe(false);
    expect(nameserverHostSchema.safeParse("ns1.example.com").success).toBe(true);
    expect(nameserverHostSchema.safeParse("ns1.example.com.").success).toBe(false);
  });
});
