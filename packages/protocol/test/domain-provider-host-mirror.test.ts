import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  domainProviderCapabilityCatalog,
  domainProviderCapabilityManifest,
  launchPlatformKindSchema,
} from "@gooddealer/protocol/domain-providers";

/**
 * The per-platform Services in `secure-host-core` mirror this package's Provider inventory
 * (catalog, platforms, each Service's implemented list and checked facts). Rust cannot import the
 * protocol, so these tests read the Rust sources and hold the mirror to the protocol.
 */
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const services = `${repository}crates/secure-host-core/src/provider_services/`;
const admission = `${repository}crates/local-storage/src/provider_admission.rs`;
const launchPlatforms = `${repository}crates/local-storage/src/active_workspace/launch_platforms.rs`;

/** Rust source without its test module, where an independent oracle may spell values out. */
function source(path: string): string {
  return readFileSync(path, "utf8").replace(/#\[cfg\(test\)\]\s*mod tests \{[\s\S]*$/u, "");
}

const snake = (variant: string) => variant.replace(/([a-z0-9])([A-Z])/gu, "$1_$2").toLowerCase();

function serviceCatalog() {
  const text = source(`${services}mod.rs`);
  return [...text.matchAll(/\(\s*C::(\w+),\s*"([^"]+)",\s*(\w+),\s*(\w+),?\s*\)/gu)].map((match) => ({
    variant: match[1]!,
    id: match[2]!,
    role: match[3]!.toLowerCase(),
    effect: match[4]!.toLowerCase(),
  }));
}

/** `ProviderPlatform` variants paired with `LAUNCH_PLATFORMS` in the shared local-storage contract. */
function servicePlatforms() {
  const text = source(admission);
  const body = /pub const fn kind\(self\) -> &'static str \{([\s\S]*?)\n {4}\}/u.exec(text)?.[1]?.trim() ?? "";
  expect(text).toContain("#[repr(usize)]\npub enum ProviderPlatform {");
  expect(body).toBe("LAUNCH_PLATFORMS[self as usize]");
  const variantsBody = /pub enum ProviderPlatform \{([^}]*)\}/u.exec(text)?.[1] ?? "";
  const variants = [...variantsBody.matchAll(/(\w+),/gu)].map((match) => match[1]!);
  const kindsBody =
    /pub\(crate\) const LAUNCH_PLATFORMS: \[&str; \d+\] = \[([\s\S]*?)\];/u.exec(source(launchPlatforms))?.[1] ?? "";
  const kinds = [...kindsBody.matchAll(/"([^"]+)"/gu)].map((match) => match[1]!);
  expect(variants.length).toBe(kinds.length);
  return variants.map((variant, index) => {
    const kind = kinds[index]!;
    const expectedKind = variant === "TwentyTwoCn" ? "22cn" : variant.toLowerCase();
    expect(expectedKind).toBe(kind);
    return { variant, kind };
  });
}

function serviceManifest(variant: string) {
  const text = source(`${services}${snake(variant)}.rs`);
  const implementedBody = /const IMPLEMENTED: &'static \[ProviderCapability\] =\s*&\[([^\]]*)\];/u.exec(text)?.[1];
  const defaultReason = /const DEFAULT_REASON: Reason = Reason::(\w+);/u.exec(text)?.[1] ?? "PlatformFactsPending";
  const checkedBody = /const CHECKED_FACTS: &'static \[\(ProviderCapability, Reason\)\] =\s*&\[([\s\S]*?)\n {4}\];/u.exec(text)?.[1] ?? "";
  return {
    implementedBody,
    defaultReason,
    checkedEntries: checkedBody.split("ProviderCapability::").length - 1,
    checked: [...checkedBody.matchAll(/\(\s*ProviderCapability::(\w+),\s*Reason::(\w+),?\s*\)/gu)].map((match) => ({
      variant: match[1]!,
      reason: snake(match[2]!),
    })),
  };
}

describe("Host Provider Services mirror the protocol inventory", () => {
  it("catalog: same ids, roles and effects, in order, without connection.manage", () => {
    expect(serviceCatalog().map(({ variant: _variant, ...rest }) => rest)).toEqual(
      domainProviderCapabilityCatalog
        .filter((capability) => capability.role !== null)
        .map((capability) => ({ id: capability.id, role: capability.role, effect: capability.effect })),
    );
  });

  it("platforms: one Service per launch platform, in the protocol's order", () => {
    const text = source(`${services}mod.rs`);
    const variants = /pub enum ProviderPlatform \{([^}]*)\}/u.exec(source(admission))?.[1] ?? "";
    const platforms = servicePlatforms();
    expect(platforms.map((platform) => platform.kind)).toEqual(launchPlatformKindSchema.options);
    expect([...variants.matchAll(/(\w+),/gu)].map((match) => match[1])).toEqual(platforms.map((platform) => platform.variant));
    const flat = text.replace(/\s+/gu, " ");
    for (const { variant } of platforms) {
      const module = snake(variant);
      expect(source(`${services}${module}.rs`)).toContain(`pub(super) struct ${variant}Service;`);
      expect(flat).toContain(`mod ${module};`);
      expect(flat).toContain(`ProviderPlatform::${variant} => ${module}::${variant}Service::manifest(capability)`);
    }
  });

  it("each Service mirrors every implemented entry and unavailable reason", () => {
    const byVariant = new Map(serviceCatalog().map((entry) => [entry.variant, entry.id]));
    for (const { variant, kind } of servicePlatforms()) {
      const manifest = serviceManifest(variant);
      expect(manifest.implementedBody, kind).toBeDefined();
      expect(manifest.defaultReason, kind).toBeDefined();
      const implemented = [...(manifest.implementedBody ?? "").matchAll(/ProviderCapability::(\w+)/gu)]
        .map((match) => byVariant.get(match[1]!));
      expect(implemented.length, kind).toBe((manifest.implementedBody ?? "").split(",").filter((item) => item.trim() !== "").length);
      expect(implemented.sort(), kind).toEqual(domainProviderCapabilityManifest
        .filter((entry) => entry.platform === kind && entry.reason === "qualification_pending")
        .map((entry) => entry.capabilityId)
        .sort());

      // An entry the pattern cannot read must fail here, not fall back to the default reason.
      expect(manifest.checked.length, kind).toBe(manifest.checkedEntries);
      const checked = new Map(manifest.checked.map((entry) => [byVariant.get(entry.variant), entry.reason]));
      expect(checked.size, kind).toBe(manifest.checked.length);
      for (const entry of domainProviderCapabilityManifest.filter((candidate) => candidate.platform === kind)) {
        const expected = implemented.includes(entry.capabilityId)
          ? "qualification_pending"
          : checked.get(entry.capabilityId) ?? snake(manifest.defaultReason!);
        expect({ execution: entry.execution, reason: entry.reason }, `${kind} ${entry.capabilityId}`).toEqual({
          execution: "not_executable",
          reason: expected,
        });
      }
    }
  });
});
