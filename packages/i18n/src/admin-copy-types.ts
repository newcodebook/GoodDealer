/**
 * Admin Web presentations. Admin Web is a separate staff trust domain whose visual kit lives at
 * `brand/ui_kits/admin-web`, completely isolated from public Account Web and Desktop presentations.
 */
export const adminPresentations = [
  "adminShell",
  "adminAccess",
  "adminDashboard",
  "adminCustomers",
  "adminLicenses",
  "adminFleet",
  "adminRevenue",
  "adminInfra",
  "adminSupport",
  "adminAudit",
  "adminConfig",
  "adminAnnouncements",
] as const;

export type AdminPresentation = (typeof adminPresentations)[number];

export function isAdminPresentation(value: unknown): value is AdminPresentation {
  return typeof value === "string" && (adminPresentations as readonly string[]).includes(value);
}

export function parseAdminPresentation(value: unknown): AdminPresentation {
  if (!isAdminPresentation(value)) throw new TypeError("Unsupported admin presentation");
  return value;
}
