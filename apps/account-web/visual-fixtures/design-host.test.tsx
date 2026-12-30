import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AccountCloudData } from "../src/features/cloud-data/account-cloud-data";
import { AccountDevices } from "../src/features/devices/account-devices";
import { AccountDownload } from "../src/features/download/account-download";
import { AccountSecurity } from "../src/features/security/account-security";
import { AccountSettings, safeTimeZone } from "../src/features/settings/account-settings";
import { DesignHost, parseDesignHash } from "./design-host";
import { designScreens } from "./design-screens";

describe("Account Web design host", () => {
  it("lists every kit screen once and labels mock data", () => {
    const ids = designScreens().map((screen) => screen.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["access", "shell", "license", "devices", "billing", "security", "cloud-data", "settings", "download"]) {
      expect(ids).toContain(id);
    }
    expect(renderToStaticMarkup(<DesignHost initialScreenId="access" />)).toContain("MOCK DATA · NOT PRODUCTION");
  });

  it("marks every kit screen as designed and renders every variant in both locales", () => {
    for (const screen of designScreens()) {
      expect(screen.status, screen.id).toBe("designed");
      if (screen.render === undefined) continue;
      for (const variant of screen.variants ?? [{ id: "default", label: "default" }]) {
        const markup = renderToStaticMarkup(<>{screen.render({ variant: variant.id, locale: "zh-CN", navigate: () => undefined })}</>);
        expect(markup.length, `${screen.id}/${variant.id}`).toBeGreaterThan(0);
        expect(renderToStaticMarkup(<>{screen.render({ variant: variant.id, locale: "en-US", navigate: () => undefined })}</>)).not.toContain("undefined");
      }
    }
  });

  it("never offers checkout while a provider slot is held", () => {
    const license = designScreens().find((screen) => screen.id === "license");
    const render = (variant: string) => renderToStaticMarkup(<>{license?.render?.({ variant, locale: "zh-CN", navigate: () => undefined })}</>);
    expect(render("none")).toContain("选择 年付");
    for (const variant of ["active", "checkout-pending", "cancelling", "ending", "read-only"]) {
      expect(render(variant), variant).not.toContain("选择 年付");
    }
    expect(render("ten-year")).not.toContain(">取消续订</button>");
    expect(render("active")).toContain(">取消续订</button>");
  });

  it("renders the sign-in page without any prefilled secret", () => {
    const markup = renderToStaticMarkup(<DesignHost initialScreenId="access" />);
    expect(markup).toContain('type="password"');
    expect(markup).toContain('autoComplete="current-password"');
    expect(markup).not.toMatch(/type="password"[^>]*value="[^"]+"/u);
  });

  it("decodes valid hashes and returns empty array for malformed percent-encoding", () => {
    expect(parseDesignHash("#settings/muted-notices")).toEqual(["settings", "muted-notices"]);
    expect(parseDesignHash("#%E0%A4%A")).toEqual([]);
  });

  it("keeps unbacked account features pure, validated, and accessible", () => {
    const cloudData = renderToStaticMarkup(
      <AccountCloudData locale="zh-CN" timeZone="UTC" currentRevision={12} domains={[]} evidence={[]} />,
    );
    expect(cloudData).toContain('value="__all__"');
    expect(cloudData).toContain('aria-label="筛选域名或标签…"');
    expect(cloudData).toContain('aria-label="组合"');

    const download = renderToStaticMarkup(
      <AccountDownload locale="en-US" mode="preview" detectedOs="macos" />,
    );
    expect(download).not.toContain("1.0.0-sample");
    expect(download).not.toContain("e3b0c44298fc1c149afbf4c8996fb924");
    expect(download).not.toContain("9f86d081884c7d659a2feaa0c55ad015");
    expect(download).not.toContain("48.2 MB");
    expect(download).not.toContain("41.6 MB");
    expect(download).toMatch(/<button[^>]*disabled=""[^>]*>.*Download for macOS/u);
    expect(download).toContain('aria-live="polite"');

    const fullDigest = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const downloadPreview = renderToStaticMarkup(
      <AccountDownload
        locale="en-US"
        mode="preview"
        detectedOs="macos"
        artifacts={[{ id: "macos", sha256: fullDigest, sizeLabel: "50.0 MB" }]}
      />,
    );
    expect(downloadPreview).toContain(`<span>${fullDigest}</span>`);
    expect(downloadPreview).not.toContain(`${fullDigest}…`);

    expect(safeTimeZone("Invalid/Time_Zone")).toBe("UTC");
    expect(safeTimeZone("Europe/Paris")).toBe("Europe/Paris");
    const settings = renderToStaticMarkup(
      <AccountSettings
        locale="en-US"
        onLocaleChange={() => undefined}
        timeZone="Invalid/Time_Zone"
        onTimeZoneChange={() => undefined}
        email="owner@example.invalid"
        memberSince="2025-03-11T00:00:00.000Z"
        notifications={{ security: true, billing: false }}
        onToggleNotification={() => undefined}
        onRequestExport={() => undefined}
        onRequestDeleteAccount={() => undefined}
      />,
    );
    expect(settings).toContain('aria-label="Language / Locale"');
    expect(settings).toContain('aria-label="Time zone"');
    expect(settings).toContain('aria-label="Security alerts"');
    expect(settings).toContain('aria-label="Billing notices"');
    expect(settings).toContain('aria-live="polite"');

    const devices = renderToStaticMarkup(
      <AccountDevices
        locale="en-US"
        timeZone="UTC"
        devices={[{
          deviceId: "dev_2",
          displayName: "Travel Laptop",
          platform: "macOS",
          state: "standby",
          leaseEpoch: null,
          boundAt: "2026-06-02T10:00:00.000Z",
          lastSeenAt: "2026-10-30T23:30:00.000Z",
        }]}
        deviceLimit={2}
        busy={false}
        onRemove={() => undefined}
        onOpenDownload={() => undefined}
      />,
    );
    expect(devices).toContain('aria-label="Remove Travel Laptop"');
    expect(devices).toContain('aria-live="polite"');

    const security = renderToStaticMarkup(
      <AccountSecurity
        locale="en-US"
        timeZone="UTC"
        securityEpoch={4}
        sessions={[
          {
            sessionId: "sess_current",
            clientKind: "account_web",
            label: "Current Browser",
            current: true,
            createdAt: "2026-11-01T00:00:00.000Z",
            lastActiveAt: "2026-12-01T00:00:00.000Z",
          },
          {
            sessionId: "sess_other",
            clientKind: "desktop",
            label: "Old Laptop",
            current: false,
            createdAt: "2026-10-01T00:00:00.000Z",
            lastActiveAt: "2026-11-15T00:00:00.000Z",
          },
        ]}
        busy={false}
        onRevokeSession={() => undefined}
        onRevokeAllOthers={() => undefined}
        onChangePassword={() => undefined}
      />,
    );
    expect(security).toContain('aria-label="Revoke Old Laptop"');
    expect(security).toContain('aria-live="polite"');

    const securitySource = readFileSync(
      resolve(import.meta.dirname, "../src/features/security/account-security.tsx"),
      "utf8",
    );
    const currentPwBlock = securitySource.match(/id="sec-current-pw"[\s\S]*?\/>/u)?.[0] ?? "";
    expect(currentPwBlock).toContain('name="current-password"');
    expect(currentPwBlock).not.toContain("minLength");
  });
});
