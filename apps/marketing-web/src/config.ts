import rawSurface from "./release-surface.json";

export interface PreReleaseSurface {
  readonly stage: "pre-release";
  readonly publicOrigin: string;
  readonly accountOrigin: null;
  readonly checkoutOpen: false;
  readonly installersPublished: false;
  readonly sellerDisclosed: false;
}

export interface GaSurface {
  readonly stage: "ga";
  readonly publicOrigin: string;
  readonly accountOrigin: string;
  readonly checkoutOpen: true;
  readonly installersPublished: true;
  readonly sellerDisclosed: true;
}

export type ReleaseSurface = PreReleaseSurface | GaSurface;

const EXACT_SURFACE_KEYS = [
  "stage",
  "publicOrigin",
  "accountOrigin",
  "checkoutOpen",
  "installersPublished",
  "sellerDisclosed",
] as const;

function parseHttpsOrigin(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`release-surface.json ${field} must be a string`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`release-surface.json ${field} must be a valid https origin`);
  }
  if (parsed.protocol !== "https:" || parsed.origin !== value) {
    throw new Error(`release-surface.json ${field} must be an exact https origin without path, query, or trailing slash`);
  }
  return parsed.origin;
}

function parseReleaseSurface(value: unknown): ReleaseSurface {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("release-surface.json must be a plain object");
  }
  const surface = value as Record<string, unknown>;
  const keys = Object.keys(surface);
  for (const key of keys) {
    if (!(EXACT_SURFACE_KEYS as readonly string[]).includes(key)) {
      throw new Error(`release-surface.json contains unknown key: ${key}`);
    }
  }
  for (const key of EXACT_SURFACE_KEYS) {
    if (!(key in surface)) {
      throw new Error(`release-surface.json is missing required key: ${key}`);
    }
  }
  const publicOrigin = parseHttpsOrigin(surface.publicOrigin, "publicOrigin");
  if (surface.stage === "pre-release") {
    if (
      surface.accountOrigin !== null
      || surface.checkoutOpen !== false
      || surface.installersPublished !== false
      || surface.sellerDisclosed !== false
    ) {
      throw new Error("pre-release surface must keep accountOrigin null and launch flags false");
    }
    return Object.freeze({
      stage: "pre-release",
      publicOrigin,
      accountOrigin: null,
      checkoutOpen: false,
      installersPublished: false,
      sellerDisclosed: false,
    });
  }
  if (surface.stage === "ga") {
    const accountOrigin = parseHttpsOrigin(surface.accountOrigin, "accountOrigin");
    if (
      surface.checkoutOpen !== true
      || surface.installersPublished !== true
      || surface.sellerDisclosed !== true
    ) {
      throw new Error("ga surface requires an https accountOrigin and all launch flags true");
    }
    return Object.freeze({
      stage: "ga",
      publicOrigin,
      accountOrigin,
      checkoutOpen: true,
      installersPublished: true,
      sellerDisclosed: true,
    });
  }
  throw new Error(`Unsupported release surface stage: ${String(surface.stage)}`);
}

/** Single versioned contract shared with scripts/marketing-web-output-policy.mjs and astro.config.mjs. */
export const RELEASE_SURFACE: ReleaseSurface = parseReleaseSurface(rawSurface);

/** Public origin of this site; used for canonical links, hreflang, sitemap, feeds, and Open Graph tags. */
export const PUBLIC_SITE_URL = RELEASE_SURFACE.publicOrigin;

/** Separate Account Web origin; strictly `null` while `stage === "pre-release"`. */
export const ACCOUNT_WEB_URL: string | null = RELEASE_SURFACE.accountOrigin;

/** Approved public contact and security disclosure mailboxes. */
export const CONTACT_EMAIL = "hello@gooddealer.com";
export const SECURITY_EMAIL = "security@gooddealer.com";
