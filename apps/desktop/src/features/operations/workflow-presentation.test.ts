import type { OpenManualTaskRecord, WorkflowIntentKind } from "@gooddealer/client-core";
import { describe, expect, it } from "vitest";

import { workflowBlockedReason, workflowManualInstruction, workflowPlanTitle } from "./workflow-presentation";

const locales = ["zh-CN", "en-US"] as const;
const CONNECTION_ID = "66666666-6666-4666-8666-666666666666";

describe("workflowPlanTitle", () => {
  it("names every intent and counts distinct domains, not steps", () => {
    const steps = [{ entityId: "a.com" }, { entityId: "a.com" }, { entityId: "b.cc" }];
    expect(workflowPlanTitle("zh-CN", { intentKind: "publish_listings", steps })).toBe("多平台联动上架 · 2 个域名");
    expect(workflowPlanTitle("en-US", { intentKind: "publish_listings", steps })).toBe("Publish listings · 2 domains");
    const kinds: readonly WorkflowIntentKind[] = [
      "publish_listings", "reprice_listings", "update_listing_terms",
      "delist_listings", "reactivate_ownership_review", "switch_dns_provider",
    ];
    for (const locale of locales) {
      const titles = kinds.map((intentKind) => workflowPlanTitle(locale, { intentKind, steps }));
      expect(new Set(titles).size).toBe(kinds.length);
      for (const title of titles) expect(title).not.toMatch(/_|undefined/u);
    }
  });

  it("omits the count when the Host returned no steps", () => {
    expect(workflowPlanTitle("en-US", { intentKind: "switch_dns_provider", steps: [] })).toBe("Switch DNS provider");
  });
});

describe("workflowBlockedReason", () => {
  // Every value `capability_resolver.rs` can write.
  const hostReasons = [
    "missing active connection or sedo:marketplace:write scope",
    "dns_provider_txt_write_unsupported",
    "missing_dns_write_permission",
    "external_dns_no_binding",
    "official_api_absent",
    "missing_registrar_write_scope",
    "external_registrar",
  ];

  it("gives each Host reason its own translated text", () => {
    for (const locale of locales) {
      const unknown = workflowBlockedReason(locale, { platform: "sedo", blockedReason: "not_a_reason" });
      const texts = hostReasons.map((blockedReason) => workflowBlockedReason(locale, { platform: "sedo", blockedReason }));
      expect(new Set([...texts, unknown]).size).toBe(hostReasons.length + 1);
      for (const text of texts) expect(text).not.toMatch(/_|:write|[{}]/u);
    }
    expect(workflowBlockedReason("zh-CN", { platform: "sedo", blockedReason: "missing sedo:marketplace:write" }))
      .toBe("没有具备写入权限的有效 Sedo 连接。");
    expect(workflowBlockedReason("en-US", { platform: "cloudflare", blockedReason: "official_api_absent" }))
      .toBe("Cloudflare has no official API for changing nameservers.");
  });

  it("never shows an unrecognized reason as is", () => {
    for (const blockedReason of ["quota_exhausted_v9", "missing active connection or something else"]) {
      expect(workflowBlockedReason("zh-CN", { platform: "sedo", blockedReason }))
        .toBe("此步骤无法自动执行，当前版本无法识别具体原因。");
    }
  });
});

describe("workflowManualInstruction", () => {
  const instruction = (
    locale: (typeof locales)[number],
    taskKind: OpenManualTaskRecord["taskKind"],
    platform: OpenManualTaskRecord["platform"],
    connectionId: string | null,
  ) => workflowManualInstruction(locale, { taskKind, platform, connectionId, entityId: "aie.cc" });

  it("distinguishes the same situations as the Host, in both languages", () => {
    for (const locale of locales) {
      const texts = [
        instruction(locale, "dns_verification_txt", "cloudflare", CONNECTION_ID),
        instruction(locale, "dns_verification_txt", "afternic", null),
        instruction(locale, "nameserver_switch", "cloudflare", null),
        instruction(locale, "nameserver_switch", "cloudflare", CONNECTION_ID),
        instruction(locale, "nameserver_switch", "godaddy", CONNECTION_ID),
        instruction(locale, "registrar_action", "godaddy", CONNECTION_ID),
      ];
      expect(new Set(texts).size).toBe(texts.length);
      for (const text of texts) {
        expect(text).toContain("aie.cc");
        expect(text).not.toMatch(/[{}]/u);
      }
    }
    expect(instruction("en-US", "nameserver_switch", "cloudflare", CONNECTION_ID)).toContain("no official API");
    expect(instruction("en-US", "nameserver_switch", "godaddy", CONNECTION_ID)).toContain("GoDaddy connection is not allowed");
  });

  it("does not present the DNS target as the registrar when no registrar is connected", () => {
    for (const locale of locales) {
      expect(instruction(locale, "nameserver_switch", "cloudflare", null)).not.toContain("Cloudflare");
    }
  });
});
