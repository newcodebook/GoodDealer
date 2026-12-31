import type { OpenManualTaskRecord, WorkflowPlanPreviewStep } from "@gooddealer/client-core";
import type { Locale } from "@gooddealer/i18n";
import { describe, expect, it } from "vitest";

import { manualTaskInstruction, skippedRecordsText, workflowBlockedReason, workflowDomainCount, workflowPlanTitle, workflowStepInstruction } from "./workflow-text";

const locales: readonly Locale[] = ["en-US", "zh-CN"];
const HOST_SENTENCE = "Host sentence written in English only.";

type Step = Parameters<typeof workflowBlockedReason>[1];
const manual = (blockedReason: string | null, platform: Step["platform"] = "porkbun"): Step =>
  ({ entityId: "aie.cc", platform, mode: "manual_fallback", blockedReason, manualInstructionSummary: HOST_SENTENCE });

/** Every reason the Host planner writes on a manual step (capability_resolver.rs). */
const manualReasons = [
  "official_api_absent",
  "missing_registrar_write_scope",
  "external_registrar",
  "dns_provider_txt_write_unsupported",
  "missing_dns_write_permission",
  "external_dns_no_binding",
];

/** Text for a person: no code, no unfilled placeholder and none of the Host's own words. */
function expectReadable(text: string | null, locale: Locale) {
  expect(text).not.toBeNull();
  expect(text).not.toMatch(/[a-z]_[a-z]|[{}]|:write/u);
  expect(text).not.toContain(HOST_SENTENCE);
  if (locale === "zh-CN") expect(text).toMatch(/\p{Script=Han}/u);
  else expect(text).not.toMatch(/\p{Script=Han}/u);
}

describe("workflow text", () => {
  it.each(locales)("explains every manual reason and what to do about it in %s", (locale) => {
    for (const reason of manualReasons) {
      expectReadable(workflowBlockedReason(locale, manual(reason)), locale);
      const instruction = workflowStepInstruction(locale, manual(reason));
      expectReadable(instruction, locale);
      expect(instruction).toContain("aie.cc");
    }
  });

  it.each(locales)("explains a step no connection can run in %s", (locale) => {
    for (const reason of ["missing active connection or atom:marketplace:write scope", "missing atom:marketplace:write"]) {
      const text = workflowBlockedReason(locale, { ...manual(reason, "atom"), mode: "blocked", manualInstructionSummary: null });
      expectReadable(text, locale);
      expect(text).toContain("Atom");
    }
  });

  it("says nothing for an automatic step and never shows an unknown reason as sent", () => {
    const automatic: Step = { ...manual(null), mode: "automatic", manualInstructionSummary: null };
    expect(workflowBlockedReason("en-US", automatic)).toBeNull();
    expect(workflowStepInstruction("en-US", automatic)).toBeNull();
    for (const locale of locales) {
      for (const mode of ["manual_fallback", "blocked"] as const) {
        const text = workflowBlockedReason(locale, { ...manual("added_by_a_newer_host"), mode });
        expectReadable(text, locale);
        // An unknown reason must not claim that a connection is missing.
        expect(text).not.toContain("Porkbun");
      }
    }
    expect(workflowStepInstruction("en-US", manual("added_by_a_newer_host"))).toBe(HOST_SENTENCE);
  });

  it.each(locales)("tells where to do every kind of open task in %s", (locale) => {
    const kinds: readonly OpenManualTaskRecord["taskKind"][] = ["dns_verification_txt", "nameserver_switch", "registrar_action"];
    for (const taskKind of kinds) {
      for (const connectionId of ["66666666-6666-4666-8666-666666666666", null]) {
        const text = manualTaskInstruction(locale, { entityId: "aie.cc", platform: "cloudflare", connectionId, taskKind });
        expectReadable(text, locale);
        expect(text).toContain("aie.cc");
      }
    }
  });

  it("does not send the person to a platform that does not hold the domain", () => {
    // Without a registrar connection the Host names the target DNS platform on the task.
    const task = { entityId: "aie.cc", platform: "cloudflare", taskKind: "nameserver_switch" } as const;
    expect(manualTaskInstruction("en-US", { ...task, connectionId: null })).not.toContain("Cloudflare");
    expect(manualTaskInstruction("en-US", { ...task, connectionId: "66666666-6666-4666-8666-666666666666" })).toContain("At Cloudflare");
  });

  it("names the skipped record types, and only when records are skipped", () => {
    const step = (unmigratedRecordCount: number, unmigratedRecordTypes: WorkflowPlanPreviewStep["unmigratedRecordTypes"]) => ({ unmigratedRecordCount, unmigratedRecordTypes });
    expect(skippedRecordsText("en-US", step(0, []))).toBeNull();
    expect(skippedRecordsText("en-US", step(3, ["MX", "TXT_VERIFICATION"]))).toContain("3 (MX, TXT (verification))");
    expect(skippedRecordsText("zh-CN", step(3, ["MX", "TXT_VERIFICATION"]))).toContain("3 条（MX, TXT（验证））");
  });

  it.each(locales)("names every workflow plan by its intent and domain count in %s", (locale) => {
    for (const operationKind of ["publish_listings", "reprice_listings", "update_listing_terms", "delist_listings", "reactivate_ownership_review", "switch_dns_provider"]) {
      const title = `${operationKind} (4 items)`;
      const text = workflowPlanTitle(locale, { operationKind, domainCount: 2, title });
      expectReadable(text, locale);
      expect(text).toContain("2");
      expect(workflowPlanTitle(locale, { operationKind, domainCount: 1, title })).not.toContain("domains");
    }
  });

  it("counts domains rather than steps and keeps the stored title of an operation it cannot name", () => {
    expect(workflowDomainCount([{ entityId: "aie.cc" }, { entityId: "aie.cc" }, { entityId: "b.cc" }])).toBe(2);
    expect(workflowPlanTitle("zh-CN", { operationKind: "constructor", domainCount: 1, title: "Stored title" })).toBe("Stored title");
  });
});
