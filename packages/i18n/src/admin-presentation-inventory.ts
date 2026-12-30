import type { AdminPresentation } from "./admin-copy-types";
import type { PresentationCopyInventoryEntry } from "./presentation-inventory";

/**
 * Reconciliation manifest for Admin Web copy against `brand/ui_kits/admin-web`.
 * Scrubs kit items that contradict current architecture: Cloud-side platform connectors,
 * `web_execution`, customer impersonation, shareable Provider checkout links, mobile/Sunset
 * fleet states, SIEM delivery, and unqualified email broadcasts.
 */
export const adminPresentationCopyInventory = {
  adminShell: { source: "AdminShell.jsx", typedBoundary: "AdminShellProps", localeKeyCount: 52, exactBrandCopyKeys: 16 },
  adminAccess: { source: "AdminShell.jsx", typedBoundary: "AdminBoundaryState", localeKeyCount: 31, exactBrandCopyKeys: 0 },
  adminDashboard: { source: "AdminDashboard.jsx", typedBoundary: "AdminDashboardProps", localeKeyCount: 51, exactBrandCopyKeys: 18 },
  adminCustomers: { source: "Customers.jsx", typedBoundary: "AdminCustomerView", localeKeyCount: 62, exactBrandCopyKeys: 31 },
  adminLicenses: { source: "Licenses.jsx", typedBoundary: "AdminLicenseView", localeKeyCount: 47, exactBrandCopyKeys: 17 },
  adminFleet: { source: "Fleet.jsx", typedBoundary: "AdminFleetDeviceView", localeKeyCount: 47, exactBrandCopyKeys: 17 },
  adminRevenue: { source: "Revenue.jsx", typedBoundary: "AdminRevenueView", localeKeyCount: 51, exactBrandCopyKeys: 17 },
  adminInfra: { source: "SyncInfra.jsx", typedBoundary: "AdminInfraView", localeKeyCount: 30, exactBrandCopyKeys: 11 },
  adminSupport: { source: "Support.jsx", typedBoundary: "AdminTicketView", localeKeyCount: 44, exactBrandCopyKeys: 23 },
  adminAudit: { source: "Audit.jsx", typedBoundary: "AdminAuditRecordView", localeKeyCount: 44, exactBrandCopyKeys: 7 },
  adminConfig: { source: "Config.jsx", typedBoundary: "AdminConfigView", localeKeyCount: 36, exactBrandCopyKeys: 10 },
  adminAnnouncements: { source: "Announcements.jsx", typedBoundary: "AdminAnnouncementView", localeKeyCount: 42, exactBrandCopyKeys: 16 },
} as const satisfies Record<AdminPresentation, PresentationCopyInventoryEntry>;

export const reconciledAdminPresentationCount = 12 as const;
export const reconciledAdminLocaleKeyCount = 537 as const;
export const reconciledAdminExactBrandCopyKeyCount = 183 as const;
