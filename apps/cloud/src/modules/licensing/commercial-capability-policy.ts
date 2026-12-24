import type { AuthoritativeEntitlementSnapshot } from "@gooddealer/protocol/account";
import {
  DESKTOP_COMMERCIAL_CAPABILITIES,
  desktopCommercialCapabilitiesSchema,
  desktopCommercialCapabilitySchema,
  type DesktopCommercialCapability,
} from "@gooddealer/protocol/devices";

/** Commercial bundle identifier stored on Licensing snapshots separately from platform rollouts. */
export const COMMERCIAL_PRO_BUNDLE_ENTITLEMENT = "bundle:pro-providers" as const;

const PLAN_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/u;

export interface CommercialCapabilityPolicy {
  readonly planCapabilities: Readonly<Record<string, readonly DesktopCommercialCapability[]>>;
  readonly disabledCapabilities: readonly DesktopCommercialCapability[];
}

export interface CommercialCapabilityPolicyInput {
  readonly planCapabilities: Readonly<Record<string, readonly string[]>>;
  readonly disabledCapabilities?: readonly string[];
}

/**
 * Validates and freezes a controlled plan-to-capability directory plus operational kill-switches.
 * Both raw entries and post-kill-switch capability sets must satisfy dependency invariants.
 */
export function createCommercialCapabilityPolicy(
  input: CommercialCapabilityPolicyInput,
): CommercialCapabilityPolicy {
  if (!isPlainRecord(input) || !isPlainRecord(input.planCapabilities)) {
    throw new TypeError("commercial capability policy input must be a plain object");
  }
  const disabledCapabilities = validateCapabilityCollection(
    input.disabledCapabilities ?? [],
    "disabledCapabilities",
    false,
  );
  const disabledSet = new Set<DesktopCommercialCapability>(disabledCapabilities);

  const planEntries = Object.entries(input.planCapabilities);
  if (planEntries.length === 0) {
    throw new TypeError("commercial capability policy must define at least one plan");
  }
  const normalizedPlans: Record<string, readonly DesktopCommercialCapability[]> = {};
  for (const [plan, rawCapabilities] of planEntries) {
    if (!PLAN_IDENTIFIER_PATTERN.test(plan)) {
      throw new TypeError(`commercial capability policy plan is invalid: ${plan}`);
    }
    const configured = validateCapabilityCollection(
      rawCapabilities,
      `planCapabilities[${plan}]`,
      true,
    );
    const effective = desktopCommercialCapabilitiesSchema.parse(
      configured.filter((capability) => !disabledSet.has(capability)),
    );
    normalizedPlans[plan] = Object.freeze(effective);
  }
  return Object.freeze({
    planCapabilities: Object.freeze(normalizedPlans),
    disabledCapabilities: Object.freeze(disabledCapabilities),
  });
}

/**
 * Resolves the named Provider capabilities for an active Licensing snapshot.
 * With a controlled policy, resolves from `snapshot.plan` minus `disabledCapabilities` (fail-closed
 * to `[]` for unconfigured plans). Without a policy, requires exact `featureEntitlements` matches.
 */
export function resolveCommercialCapabilities(
  snapshot: Pick<AuthoritativeEntitlementSnapshot, "plan" | "featureEntitlements">,
  policy?: CommercialCapabilityPolicy,
): readonly DesktopCommercialCapability[] {
  if (policy === undefined) {
    return desktopCommercialCapabilitiesSchema.parse(
      DESKTOP_COMMERCIAL_CAPABILITIES.filter((capability) =>
        snapshot.featureEntitlements.includes(capability),
      ),
    );
  }
  if (Object.prototype.hasOwnProperty.call(policy.planCapabilities, snapshot.plan)) {
    return policy.planCapabilities[snapshot.plan] ?? [];
  }
  return [];
}

function validateCapabilityCollection(
  values: unknown,
  label: string,
  requireDependencyPair: boolean,
): DesktopCommercialCapability[] {
  if (!Array.isArray(values) || values.length > DESKTOP_COMMERCIAL_CAPABILITIES.length) {
    throw new TypeError(`${label} is invalid`);
  }
  const parsed = values.map((entry, index) => {
    const candidate = desktopCommercialCapabilitySchema.safeParse(entry);
    if (!candidate.success) {
      throw new TypeError(`${label}[${index}] is not a known desktop commercial capability`);
    }
    if (index > 0 && String(values[index - 1]) >= candidate.data) {
      throw new TypeError(`${label} must be strictly ascending`);
    }
    return candidate.data;
  });
  return requireDependencyPair ? desktopCommercialCapabilitiesSchema.parse(parsed) : parsed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
