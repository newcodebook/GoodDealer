// @vitest-environment happy-dom
import { marketplaceCapabilityDescriptors, type WorkflowsPort } from "@gooddealer/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowWorkbench } from "./workflow-workbench";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const STEP_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const OP_ID = "44444444-4444-4444-8444-444444444444";
const CONN_ID = "55555555-5555-4555-8555-555555555555";
const HASH = "d".repeat(64);
const NOW = "2026-12-12T05:00:00Z";

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("WorkflowWorkbench", () => {
  it("loads descriptors, enforces whole dollars for Afternic before preview, then previews and approves V2 workflow", async () => {
    const workflows: WorkflowsPort = {
      readCapabilities: vi.fn(async () => ({
        schemaVersion: 2 as const,
        marketplaces: [...marketplaceCapabilityDescriptors],
        dnsProviders: [
          {
            platform: "cloudflare" as const,
            supportsZoneProvision: true,
            supportsRecordImport: true,
            supportsVerificationTxtWrite: true,
            supportsDnssecManage: true,
            authoritativeNameserverPatternHint: "*.ns.cloudflare.com",
          },
        ],
        registrarNameservers: [],
      })),
      previewPlan: vi.fn(async () => ({
        planId: PLAN_ID,
        operationKind: "reprice_listings",
        intentKind: "reprice_listings" as const,
        primaryPlatform: "afternic" as const,
        workflowRiskLevel: "medium" as const,
        riskLevel: "standard" as const,
        planHash: HASH,
        title: "Reprice biteyou.com",
        expiresAt: NOW,
        requiredCapabilities: ["afternic:marketplace:write"],
        steps: [
          {
            stepId: STEP_ID,
            itemId: ITEM_ID,
            dependsOnStepId: null,
            ordinal: 0,
            entityId: "biteyou.com",
            connectionId: CONN_ID,
            credentialGeneration: 1,
            platform: "afternic" as const,
            capability: "afternic:marketplace:write",
            actionKind: "reprice_listing" as const,
            stepKind: "marketplace_listing_reprice" as const,
            mode: "automatic" as const,
            blockedReason: null,
            manualInstructionSummary: null,
            oldNameservers: [],
            newNameservers: [],
            migratedRecordCount: 0,
            unmigratedRecordCount: 0,
            sourceObservationMissing: false,
            unmigratedRecordTypes: [],
            unmigratedRecordWarning: null,
          },
        ],
      })),
      approvePlan: vi.fn(async () => ({
        planId: PLAN_ID,
        operationId: OP_ID,
        approvedOperationId: OP_ID,
        phase: "running" as const,
        manualTasksOpened: 0,
      })),
      readStatus: vi.fn(async () => ({
        schemaVersion: 2 as const,
        plans: [],
        openManualTasks: [],
        readGeneration: 8,
      })),
      cancelPlan: vi.fn(),
      recheckManualTask: vi.fn(),
    };
    const onChanged = vi.fn();

    await act(async () => {
      root.render(
        <WorkflowWorkbench
          locale="en-US"
          writable
          workflows={workflows}
          prefill={{
            intentKind: "reprice_listings",
            domainsText: "biteyou.com",
            platform: "afternic",
            priceInput: "1999.50",
            seq: 1,
          }}
          onChanged={onChanged}
        />,
      );
    });
    await settle();

    const previewBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Preview plan"),
    )!;
    await act(async () => {
      previewBtn.click();
    });
    await settle();
    expect(workflows.previewPlan).not.toHaveBeenCalled();
    expect(container.textContent).toContain("whole dollars");

    const priceInput = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(priceInput, "2000");
      priceInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();

    await act(async () => {
      previewBtn.click();
    });
    await settle();
    expect(workflows.previewPlan).toHaveBeenCalledTimes(1);

    const approveBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Approve & run workflow"),
    )!;
    await act(async () => {
      approveBtn.click();
    });
    await settle();
    expect(workflows.approvePlan).toHaveBeenCalledWith({
      planId: PLAN_ID,
      expectedPlanHash: HASH,
      highRiskAcknowledged: false,
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it.each([
    ["en-US", "Preview plan", ["Switch DNS provider · 1 domain", "Porkbun has no official API for changing nameservers", "Source records left behind: 1 (MX)", "No active Atom connection has permission for this change"]],
    ["zh-CN", "预览执行计划", ["批量切换 DNS 服务商 · 1 个域名", "Porkbun 没有修改 Nameserver 的官方 API", "未迁移的源记录：1 条（MX）", "没有可用的 Atom 连接具备此变更所需的权限"]],
  ] as const)("explains the plan in %s instead of showing the Host's codes and sentences", async (locale, button, expected) => {
    const step = {
      dependsOnStepId: null, entityId: "aie.cc", connectionId: CONN_ID, credentialGeneration: 1, platform: "cloudflare", capability: "cloudflare:dns:write",
      actionKind: null, stepKind: "dns_zone_provision", mode: "automatic", blockedReason: null, manualInstructionSummary: null, oldNameservers: [],
      newNameservers: [], migratedRecordCount: 0, unmigratedRecordCount: 0, sourceObservationMissing: false, unmigratedRecordTypes: [], unmigratedRecordWarning: null,
    } as const;
    const id = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
    const workflows: WorkflowsPort = {
      readCapabilities: vi.fn(async () => ({ schemaVersion: 2 as const, marketplaces: [...marketplaceCapabilityDescriptors], dnsProviders: [], registrarNameservers: [] })),
      previewPlan: vi.fn(async () => ({
        planId: PLAN_ID, operationKind: "switch_dns_provider", intentKind: "switch_dns_provider" as const, primaryPlatform: "cloudflare" as const,
        workflowRiskLevel: "medium" as const, riskLevel: "standard" as const, planHash: HASH, title: "switch_dns_provider (1 domains)", expiresAt: NOW,
        requiredCapabilities: ["cloudflare:dns:write"],
        steps: [
          { ...step, stepId: id(1), itemId: id(1), ordinal: 0, unmigratedRecordCount: 1, unmigratedRecordTypes: ["MX"],
            unmigratedRecordWarning: "1 source record(s) (MX) will not be migrated automatically and must be reconfigured after NS cutover." },
          { ...step, stepId: id(2), itemId: id(2), ordinal: 1, platform: "porkbun" as const, stepKind: "manual_task" as const, mode: "manual_fallback" as const,
            blockedReason: "official_api_absent", manualInstructionSummary: "porkbun Registrar does not expose an official API" },
          { ...step, stepId: id(3), itemId: id(3), ordinal: 2, platform: "atom" as const, stepKind: "marketplace_listing_create" as const, mode: "blocked" as const,
            blockedReason: "missing active connection or atom:marketplace:write scope" },
        ],
      })),
      approvePlan: vi.fn(),
      readStatus: vi.fn(async () => ({ schemaVersion: 2 as const, plans: [], openManualTasks: [], readGeneration: 8 })),
      cancelPlan: vi.fn(),
      recheckManualTask: vi.fn(),
    };
    await act(async () => {
      root.render(<WorkflowWorkbench locale={locale} writable workflows={workflows} prefill={{ intentKind: "delist_listings", domainsText: "aie.cc", platform: "afternic", priceInput: "", seq: 1 }} onChanged={vi.fn()} />);
    });
    await settle();
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.includes(button))!.click());
    await settle();
    const text = container.querySelector(".wf-workbench-preview")?.textContent ?? "";
    for (const part of expected) expect(text).toContain(part);
    expect(text).not.toMatch(/switch_dns_provider|official_api_absent|source record\(s\)|:marketplace:write/u);
  });

  it("localizes term labels in zh-CN, intersects currencies, and forwards descriptor-driven Afternic and Sedo terms", async () => {
    const workflows: WorkflowsPort = {
      readCapabilities: vi.fn(async () => ({
        schemaVersion: 2 as const,
        marketplaces: [...marketplaceCapabilityDescriptors],
        dnsProviders: [],
        registrarNameservers: [],
      })),
      previewPlan: vi.fn(async () => ({
        planId: PLAN_ID,
        operationKind: "update_listing_terms",
        intentKind: "update_listing_terms" as const,
        primaryPlatform: "afternic" as const,
        workflowRiskLevel: "medium" as const,
        riskLevel: "standard" as const,
        planHash: HASH,
        title: "Update terms",
        expiresAt: NOW,
        requiredCapabilities: ["afternic:marketplace:write"],
        steps: [],
      })),
      approvePlan: vi.fn(),
      readStatus: vi.fn(async () => ({
        schemaVersion: 2 as const,
        plans: [],
        openManualTasks: [],
        readGeneration: 8,
      })),
      cancelPlan: vi.fn(),
      recheckManualTask: vi.fn(),
    };

    const setInputValue = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    await act(async () => {
      root.render(
        <WorkflowWorkbench
          locale="zh-CN"
          writable
          workflows={workflows}
          initialDomains={["biteyou.com"]}
          initialIntentKind="update_listing_terms"
          initialSeq={1}
          onChanged={vi.fn()}
        />,
      );
    });
    await settle();

    // Verify zh-CN renders localized term labels without hardcoded English strings.
    expect(container.textContent).toContain("最低报价");
    expect(container.textContent).toContain("底价 (Floor)");
    expect(container.textContent).toContain("隐藏一口价");
    expect(container.textContent).toContain("启用分期购买 (Lease to Own)");
    expect(container.textContent).not.toContain("Min offer");
    expect(container.textContent).not.toContain("Floor price");

    const selects = [...container.querySelectorAll<HTMLSelectElement>("select")];
    const currencySelect = selects[1]!;
    expect([...currencySelect.options].map((opt) => opt.value)).toEqual(["USD"]);

    // Toggle Afternic off and Sedo on -> currencies expand to USD/EUR/GBP and Sedo fields appear.
    const findCheckboxByLabel = (fragment: string) =>
      [...container.querySelectorAll<HTMLLabelElement>("label")].find((label) =>
        label.textContent?.includes(fragment),
      )?.querySelector<HTMLInputElement>('input[type="checkbox"]');

    await act(async () => {
      findCheckboxByLabel("Afternic")!.click();
      findCheckboxByLabel("Sedo")!.click();
    });
    await settle();

    expect([...currencySelect.options].map((opt) => opt.value)).toEqual(["USD", "EUR", "GBP"]);
    expect(container.textContent).toContain("挂牌在售 (For Sale)");
    expect(container.textContent).toContain("Sedo 固定一口价");
    expect(container.textContent).toContain("Sedo 域名语言");

    await act(async () => {
      currencySelect.value = "EUR";
      currencySelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(currencySelect.value).toBe("EUR");

    // Re-add Afternic -> currency intersection narrows to ["USD"] and auto-resets EUR -> USD.
    await act(async () => {
      findCheckboxByLabel("Afternic")!.click();
    });
    await settle();
    expect([...currencySelect.options].map((opt) => opt.value)).toEqual(["USD"]);
    expect(currencySelect.value).toBe("USD");

    // Test Sedo-only update_listing_terms submission with fixedPrice/domainLanguage/forSale.
    await act(async () => {
      findCheckboxByLabel("Afternic")!.click();
      currencySelect.value = "EUR";
      currencySelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();

    const priceInputs = [...container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')];
    const buyNowEl = priceInputs[0]!;
    const minOfferEl = priceInputs[1]!;
    const langEl = [...container.querySelectorAll<HTMLInputElement>("input")].find(
      (el) => el.maxLength === 2,
    )!;
    await act(async () => {
      setInputValue(buyNowEl, "2500.50");
      setInputValue(minOfferEl, "500");
      setInputValue(langEl, "de");
    });
    await settle();

    const previewBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("预览执行计划"),
    )!;
    await act(async () => {
      previewBtn.click();
    });
    await settle();

    expect(workflows.previewPlan).toHaveBeenLastCalledWith({
      intent: {
        intentKind: "update_listing_terms",
        targets: [
          {
            entityId: "biteyou.com",
            targetPlatforms: ["sedo"],
            terms: expect.objectContaining({
              currency: "EUR",
              buyNowCents: 250_050,
              minOfferCents: 50_000,
              forSale: true,
              extensions: { sedo: { fixedPrice: true, domainLanguage: "de" } },
            }),
          },
        ],
      },
    });

    // Now test Afternic-only hidePrice + leaseToOwn + leaseMaxMonths forwarding.
    await act(async () => {
      findCheckboxByLabel("Sedo")!.click();
      findCheckboxByLabel("Afternic")!.click();
    });
    await settle();
    await act(async () => {
      findCheckboxByLabel("隐藏一口价")!.click();
      findCheckboxByLabel("启用分期购买")!.click();
    });
    await settle();
    const monthsInput = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const afBuyNowEl = container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')[0]!;
    const afMinOfferEl = container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')[1]!;
    await act(async () => {
      setInputValue(afBuyNowEl, "2400");
      setInputValue(afMinOfferEl, "500");
      setInputValue(monthsInput, "24");
    });
    await settle();
    await act(async () => {
      previewBtn.click();
    });
    await settle();

    expect(workflows.previewPlan).toHaveBeenLastCalledWith({
      intent: {
        intentKind: "update_listing_terms",
        targets: [
          {
            entityId: "biteyou.com",
            targetPlatforms: ["afternic"],
            terms: expect.objectContaining({
              currency: "USD",
              buyNowCents: 240_000,
              hidden: true,
              leaseToOwn: true,
              leaseMaxMonths: 24,
            }),
          },
        ],
      },
    });
  });

  it("restricts reactivate_ownership_review to review-capable platforms and ignores stale prices on delist_listings", async () => {
    const workflows: WorkflowsPort = {
      readCapabilities: vi.fn(async () => ({
        schemaVersion: 2 as const,
        marketplaces: [...marketplaceCapabilityDescriptors],
        dnsProviders: [],
        registrarNameservers: [],
      })),
      previewPlan: vi.fn(async () => ({
        planId: PLAN_ID,
        operationKind: "delist_listings",
        intentKind: "delist_listings" as const,
        primaryPlatform: "afternic" as const,
        workflowRiskLevel: "high" as const,
        riskLevel: "high" as const,
        planHash: HASH,
        title: "Delist biteyou.com",
        expiresAt: NOW,
        requiredCapabilities: ["afternic:marketplace:write"],
        steps: [],
      })),
      approvePlan: vi.fn(),
      readStatus: vi.fn(async () => ({
        schemaVersion: 2 as const,
        plans: [],
        openManualTasks: [],
        readGeneration: 8,
      })),
      cancelPlan: vi.fn(),
      recheckManualTask: vi.fn(),
    };

    await act(async () => {
      root.render(
        <WorkflowWorkbench
          locale="zh-CN"
          writable
          workflows={workflows}
          prefill={{
            intentKind: "reprice_listings",
            platform: "afternic",
            domainsText: "biteyou.com",
            priceInput: "99.50",
            seq: 1,
          }}
          onChanged={vi.fn()}
        />,
      );
    });
    await settle();

    // Select Spaceship alongside Afternic, then switch to reactivate_ownership_review.
    const spaceshipCheckbox = [...container.querySelectorAll("label")].find((el) =>
      el.textContent?.includes("Spaceship"),
    )?.querySelector("input");
    expect(spaceshipCheckbox).toBeDefined();
    await act(async () => {
      spaceshipCheckbox!.click();
    });
    await settle();

    const selectEl = container.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      selectEl.value = "reactivate_ownership_review";
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();

    expect(
      [...container.querySelectorAll("label")].some((el) => el.textContent?.includes("Spaceship")),
    ).toBe(false);

    const previewBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("预览执行计划"),
    )!;
    await act(async () => {
      previewBtn.click();
    });
    await settle();

    expect(workflows.previewPlan).toHaveBeenLastCalledWith({
      intent: {
        intentKind: "reactivate_ownership_review",
        entityIds: ["biteyou.com"],
        targetPlatforms: ["afternic"],
      },
    });

    // Switching to delist_listings must ignore leftover fractional price ("99.50") in hidden buyNowInput.
    await act(async () => {
      selectEl.value = "delist_listings";
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    await act(async () => {
      previewBtn.click();
    });
    await settle();

    expect(workflows.previewPlan).toHaveBeenLastCalledWith({
      intent: {
        intentKind: "delist_listings",
        targets: [
          {
            entityId: "biteyou.com",
            targetPlatforms: ["afternic", "spaceship"],
            terms: expect.objectContaining({
              buyNowCents: null,
              floorPriceCents: null,
              minOfferCents: null,
              forSale: false,
            }),
          },
        ],
      },
    });
  });

  it("previews a translated title and never shows a raw Host title or blocked reason", async () => {
    const step = {
      dependsOnStepId: null, connectionId: null, credentialGeneration: null, platform: "afternic" as const,
      capability: "afternic:marketplace:write", actionKind: null, stepKind: "marketplace_listing_reprice" as const,
      mode: "blocked" as const, manualInstructionSummary: null, oldNameservers: [], newNameservers: [],
      migratedRecordCount: 0, unmigratedRecordCount: 0, sourceObservationMissing: false, unmigratedRecordTypes: [], unmigratedRecordWarning: null,
    };
    const workflows: WorkflowsPort = {
      readCapabilities: vi.fn(async () => ({
        schemaVersion: 2 as const,
        marketplaces: [...marketplaceCapabilityDescriptors],
        dnsProviders: [],
        registrarNameservers: [],
      })),
      previewPlan: vi.fn(async () => ({
        planId: PLAN_ID,
        operationKind: "reprice_listings",
        intentKind: "reprice_listings" as const,
        primaryPlatform: "afternic" as const,
        workflowRiskLevel: "low" as const,
        riskLevel: "standard" as const,
        planHash: HASH,
        title: "reprice_listings (2 items)",
        expiresAt: NOW,
        requiredCapabilities: [],
        steps: [
          { ...step, stepId: STEP_ID, itemId: ITEM_ID, ordinal: 0, entityId: "biteyou.com", blockedReason: "missing active connection or afternic:marketplace:write scope" },
          { ...step, stepId: OP_ID, itemId: CONN_ID, ordinal: 1, entityId: "aie.cc", blockedReason: "quota_exhausted_v9" },
        ],
      })),
      approvePlan: vi.fn(),
      readStatus: vi.fn(async () => ({ schemaVersion: 2 as const, plans: [], openManualTasks: [], readGeneration: 8 })),
      cancelPlan: vi.fn(),
      recheckManualTask: vi.fn(),
    };

    await act(async () => {
      root.render(
        <WorkflowWorkbench
          locale="zh-CN"
          writable
          workflows={workflows}
          prefill={{ intentKind: "reprice_listings", domainsText: "biteyou.com\naie.cc", platform: "afternic", priceInput: "2000", seq: 1 }}
          onChanged={vi.fn()}
        />,
      );
    });
    await settle();
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.includes("预览执行计划"))!.click();
    });
    await settle();

    const text = container.querySelector(".wf-workbench-preview")?.textContent ?? "";
    expect(text).toContain("多平台联动改价 · 2 个域名");
    expect(text).toContain("2 个步骤");
    expect(text).not.toContain("reprice_listings");
    expect(text).toContain("没有可用的 Afternic 连接具备此变更所需的权限");
    expect(text).not.toContain("afternic:marketplace:write");
    expect(text).toContain("此步骤无法自动执行，当前版本无法识别具体原因");
    expect(text).not.toContain("quota_exhausted_v9");
  });
});
