// @vitest-environment happy-dom
import { launchPlatformNames, type LaunchPlatformKind } from "@gooddealer/client-core";
import { formatMoney, getPresentationCopy, supportedLocales, type Locale } from "@gooddealer/i18n";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WorkspaceView } from "../../src/app/workspace-view";
import { openShowcaseScene, parseShowcasePlatform, type ShowcaseScene } from "./showcase-scenes";
import { createShowcaseWorkspace, repriceDomain, selectedDomains, showcaseDomainSuffix } from "./showcase-workspace";

// The scene driver waits for each control it needs, as it does in the browser, so React schedules its
// own updates here; an enclosing `act` would hold them back until the driver had already given up.
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
});

async function show(scene: ShowcaseScene, locale: Locale, platform?: LaunchPlatformKind) {
  const { presentation, ports } = createShowcaseWorkspace(locale);
  root.render(
    <WorkspaceView locale={locale} presentation={presentation} ports={ports} windowFrame={{ platform: "macos", framed: true }}
      onPublication={() => undefined} onRefresh={() => undefined} onLocaleChange={() => undefined} />,
  );
  await openShowcaseScene(scene, locale, platform);
  return document.body.textContent ?? "";
}

describe.each(supportedLocales)("public product showcase in %s", (locale) => {
  it("names only reserved example domains", async () => {
    const { presentation } = createShowcaseWorkspace(locale);
    const { rows } = presentation.publication.portfolio.window;
    expect(rows.length).toBeGreaterThan(20);
    for (const { domain } of rows) expect(domain.endsWith(showcaseDomainSuffix), domain).toBe(true);
    for (const { entityDisplay } of presentation.publication.conflicts.conflicts) expect(entityDisplay.endsWith(showcaseDomainSuffix)).toBe(true);
    expect(await show("library", locale)).toContain(repriceDomain);
  });

  it("previews a price change per market with the current and the new price", async () => {
    const text = await show("reprice", locale);
    for (const market of ["Afternic", "Sedo", "Spaceship"]) expect(text).toContain(market);
    for (const price of ["3500", "3900", "4200"]) expect(text).toContain(formatMoney(locale, price, "USD"));
  });

  it("previews a DNS switch with the old and the new nameservers", async () => {
    const text = await show("dns", locale);
    expect(text).toContain("curitiba.ns.porkbun.com");
    expect(text).toContain("ada.ns.cloudflare.com");
    expect(text).toContain(getPresentationCopy(locale, "domainDetail").switchDnsMigratedCount.replace("{count}", "12"));
  });

  it("selects a batch of domains and offers one edit for all of them", async () => {
    await show("selection", locale);
    const checked = [...document.querySelectorAll<HTMLInputElement>("tbody input[type=checkbox]:checked")];
    expect(checked).toHaveLength(selectedDomains.length);
    for (const box of checked) expect(selectedDomains.some((domain) => box.closest("tr")?.textContent?.includes(domain))).toBe(true);
  });

  it("opens one domain with its price on each marketplace", async () => {
    const text = await show("detail", locale);
    expect(text).toContain(repriceDomain);
    for (const market of ["Afternic", "Sedo", "Spaceship"]) expect(text).toContain(market);
  });

  it("lists domains to renew, soonest first", async () => {
    await show("renewals", locale);
    const rows = [...document.querySelectorAll(".renewal-desk tbody tr")].map((row) => row.textContent ?? "");
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) expect(row).toContain(showcaseDomainSuffix);
    const dates = rows.map((row) => row.match(/2027-\d{2}-\d{2}/u)?.[0]);
    expect(dates).not.toContain(undefined);
    expect(dates).toEqual([...dates].sort());
  });

  it("lists the domains for sale", async () => {
    const text = await show("sales", locale);
    expect(text).toContain(showcaseDomainSuffix);
    for (const market of ["Afternic", "Sedo"]) expect(text).toContain(market);
  });

  it.each(["afternic", "cloudflare", "ename"] as const)("opens the connection window of %s", async (platform) => {
    await show("connect", locale, platform);
    expect(document.querySelector(".gd-dialog")?.textContent).toContain(launchPlatformNames[platform]);
  });

  it("previews one batch as a separate listing for each domain and market, with proof of ownership where asked", async () => {
    await show("batch-plan", locale);
    const steps = [...document.querySelectorAll(".wf-workbench-step")].map((step) => step.textContent ?? "");
    for (const domain of selectedDomains) {
      const own = steps.filter((step) => step.includes(domain));
      expect(own, domain).toHaveLength(3);
      for (const [index, platform] of ["Afternic", "Spaceship", "Cloudflare"].entries()) expect(own[index]).toContain(platform);
      expect(own[2]).toContain("TXT");
    }
  });

  it("follows an approved batch listing by listing", async () => {
    await show("batch-progress", locale);
    const steps = [...document.querySelectorAll(".wf-drawer-step")].map((step) => step.textContent ?? "");
    expect(steps).toHaveLength(selectedDomains.length * 3);
    const { success, running } = getPresentationCopy(locale, "batchOperation");
    expect(steps.some((step) => step.includes(success))).toBe(true);
    expect(steps.some((step) => step.includes(running))).toBe(true);
  });

  it("carries the chosen domains into the form that switches their DNS", async () => {
    await show("batch-dns", locale);
    const domains = document.querySelector("textarea")?.value ?? "";
    for (const domain of selectedDomains) expect(domains).toContain(domain);
  });

  it("lists one working computer and one standing by", async () => {
    await show("devices", locale);
    const rows = [...document.querySelectorAll(".settings-device-row")].map((row) => row.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Studio Mac");
    expect(rows[1]).toContain("Travel laptop");
    expect(document.querySelector(".settings-handoff")?.textContent).toContain("Travel laptop");
  });

  it("shows a past edit with its old and new value", async () => {
    await show("history", locale);
    const change = document.querySelector(".history-diff")?.textContent ?? "";
    expect(change).toContain("7500");
    expect(change).toContain("8200");
    expect(change).toContain(showcaseDomainSuffix);
  });
});

describe("showcase platform parameter", () => {
  it("opens Spaceship when none is named and refuses an unknown one", () => {
    expect(parseShowcasePlatform(null)).toBe("spaceship");
    expect(() => parseShowcasePlatform("unknown-registrar")).toThrow();
  });
});
