import { launchPlatformKindSchema, launchPlatformNames, type LaunchPlatformKind } from "@gooddealer/client-core";
import { getCapabilityCopy, getPresentationCopy, type Locale } from "@gooddealer/i18n";

import { repriceDomain, selectedDomains, switchDnsDomain } from "./showcase-workspace";

/** The published views, each reached by operating the production interface as a person would. */
export const showcaseScenes = ["library", "selection", "detail", "renewals", "sales", "reprice", "dns", "history", "connect", "batch", "batch-plan", "batch-progress", "batch-dns", "devices", "backup"] as const;
export type ShowcaseScene = (typeof showcaseScenes)[number];

export const isShowcaseScene = (value: string | null): value is ShowcaseScene =>
  (showcaseScenes as readonly (string | null)[]).includes(value);

/** The platform whose connection window the `connect` scene opens. */
export const parseShowcasePlatform = (value: string | null): LaunchPlatformKind => launchPlatformKindSchema.parse(value ?? "spaceship");

/** Waits for a control to appear; a renamed or removed control fails the capture instead of photographing the wrong view. */
async function find<T extends Element>(description: string, read: () => T | undefined | null): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const element = read();
    if (element != null) return element;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`showcase control not found: ${description}`);
}

const button = (label: string) => find(label, () =>
  [...document.querySelectorAll("button")].find((candidate) => !candidate.disabled && candidate.textContent?.trim() === label));

const row = (domain: string) => find(domain, () =>
  [...document.querySelectorAll<HTMLElement>("tbody tr")].find((candidate) => candidate.textContent?.includes(domain)));

/** A narrow window collapses the rail to icons, which keep the label as their accessible name. */
async function openRoute(label: string) {
  (await find(label, () => [...document.querySelectorAll<HTMLElement>(".gd-navrail button")].find((candidate) =>
    candidate.getAttribute("aria-label") === label || candidate.querySelector(".gd-navrail-label")?.textContent === label))).click();
}

async function openPriceDialog(copy: ReturnType<typeof getPresentationCopy<"domainDetail">>) {
  (await button(copy.repriceAllAction)).click();
  fillIn(await find("price field", () => document.querySelector<HTMLInputElement>(".gd-dialog input[inputmode=decimal]")), "4200");
  (await button(copy.repricePreview)).click();
  await button(copy.repriceApprove);
}

/** React listens to the native event, so a field is changed the way typing or choosing changes it. */
function fillIn(field: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

const selectedBoxes = () => document.querySelectorAll("tbody input[type=checkbox]:checked").length;

async function selectDomains() {
  for (const domain of selectedDomains) {
    const asset = await row(domain);
    (await find(`checkbox of ${domain}`, () => asset.querySelector<HTMLInputElement>("input[type=checkbox]"))).click();
    await find(`${domain} selected`, () => selectedBoxes() > 0 ? asset : null);
  }
  await find("every selected row", () => selectedBoxes() === selectedDomains.length ? document.body : null);
}

const checkbox = (label: string) => find(label, () =>
  [...document.querySelectorAll<HTMLLabelElement>(".wf-workbench-form label")].find((candidate) => candidate.textContent?.trim() === label)?.querySelector<HTMLInputElement>("input[type=checkbox]"));

/** One plan that lists the selected domains on two marketplaces at one price. */
async function fillListingPlan(locale: Locale) {
  const copy = getPresentationCopy(locale, "batchOperation");
  await selectDomains();
  (await button(`${getPresentationCopy(locale, "assetLibrary").createBatchPlan} · ${selectedDomains.length}`)).click();
  fillIn(await find(copy.workflowIntentLabel, () => document.querySelector<HTMLSelectElement>(".wf-workbench-form select")), "publish_listings");
  const sellerHub = await checkbox(launchPlatformNames.spaceship);
  if (!sellerHub.checked) sellerHub.click();
  fillIn(await find("price field", () => document.querySelector<HTMLInputElement>(".wf-workbench-row input[inputmode=decimal]")), "2900");
  return copy;
}

export async function openShowcaseScene(scene: ShowcaseScene, locale: Locale, platform: LaunchPlatformKind = "spaceship"): Promise<void> {
  const copy = getPresentationCopy(locale, "domainDetail");
  const shell = getPresentationCopy(locale, "shell");
  switch (scene) {
    case "library":
      await row(repriceDomain);
      return;
    case "selection":
      await selectDomains();
      return;
    case "detail":
      (await row(repriceDomain)).click();
      await button(copy.repriceAllAction);
      return;
    case "renewals": {
      const label = getPresentationCopy(locale, "renewalDesk").renew;
      (await find(label, () => [...document.querySelectorAll<HTMLElement>(".asset-library button")].find((candidate) => candidate.textContent?.trim().startsWith(label)))).click();
      await find("expiring domain", () => document.querySelector(".renewal-desk tbody tr"));
      return;
    }
    case "sales":
      await openRoute(shell.sales);
      await find("listed domain", () => document.querySelector(".sales-desk tbody tr, .sales tbody tr"));
      return;
    case "reprice":
      (await row(repriceDomain)).click();
      await openPriceDialog(copy);
      return;
    case "dns":
      (await row(switchDnsDomain)).click();
      (await button(copy.switchDnsAction)).click();
      (await button(copy.switchDnsPreviewButton)).click();
      await find("DNS plan", () => document.querySelector(".switch-dns-diff"));
      return;
    case "history":
      await openRoute(shell.history);
      await find("recorded change", () => document.querySelector(".history-diff"));
      return;
    case "connect": {
      const name = launchPlatformNames[platform];
      await openRoute(shell.platforms);
      const card = await find(name, () => [...document.querySelectorAll<HTMLElement>(".platform-channel")].find((candidate) =>
        candidate.querySelector(".platform-channel-name")?.textContent === name));
      (await find(`connect ${name}`, () => card.querySelector<HTMLButtonElement>(".platform-channel-head-actions button:not(:disabled)"))).click();
      await find("connection window", () => document.querySelector(".conn-prep"));
      return;
    }
    case "batch":
      await fillListingPlan(locale);
      return;
    case "batch-plan":
    case "batch-progress": {
      const batch = await fillListingPlan(locale);
      (await button(batch.workflowPreviewButton)).click();
      await find("plan steps", () => document.querySelector(".wf-workbench-step"));
      if (scene === "batch-plan") return;
      (await button(batch.workflowApproveButton)).click();
      await find("plan progress", () => document.querySelector(".wf-drawer-step"));
      return;
    }
    case "batch-dns":
      await selectDomains();
      (await button(`${getPresentationCopy(locale, "assetLibrary").batchSwitchDns} · ${selectedDomains.length}`)).click();
      await checkbox(copy.switchDnsMigrateToggle);
      return;
    case "devices": {
      const settings = getPresentationCopy(locale, "settings");
      await openRoute(shell.settings);
      (await find(settings.devicesAndRuntime, () => [...document.querySelectorAll<HTMLElement>(".settings button")].find((candidate) => candidate.textContent?.trim() === settings.devicesAndRuntime))).click();
      await find("bound computers", () => document.querySelector(".settings-handoff .gd-btn:nth-of-type(2)"));
      return;
    }
    case "backup":
      await button(getCapabilityCopy(locale, "recovery").portableCreate);
      return;
  }
}
