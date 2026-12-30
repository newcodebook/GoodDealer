import type { Locale } from "@gooddealer/i18n/admin-console";
import type { ReactNode } from "react";

/**
 * `boundary` screens mirror Cloud's two registered fail-closed admin boundary endpoints.
 * `mock` screens exist exclusively in this design host until their staff endpoints and scopes exist.
 * Neither label grants authority: everything in this host renders typed mock data.
 */
export type ScreenBacking = "boundary" | "mock";
export type ScreenStatus = "planned" | "designed";

export interface ScreenRenderContext {
  readonly variant: string;
  readonly locale: Locale;
  readonly navigate: (screenId: string) => void;
  readonly maintenance: boolean;
  readonly onMaintenanceChange: (next: boolean) => void;
}

export interface DesignScreen {
  readonly id: string;
  readonly group: string;
  readonly title: string;
  readonly kitSource: string;
  readonly backing: ScreenBacking;
  readonly status: ScreenStatus;
  readonly variants?: readonly { readonly id: string; readonly label: string }[];
  readonly render?: (context: ScreenRenderContext) => ReactNode;
}

export const screenGroups = ["门禁与边界", "运营", "系统", "支持"] as const;

export function plannedScreens(): readonly DesignScreen[] {
  return [
    { id: "access", group: "门禁与边界", title: "工作人员门禁", kitSource: "AdminAccess.jsx", backing: "boundary", status: "planned" },
    { id: "shell", group: "门禁与边界", title: "控制台壳层与边界", kitSource: "AdminShell.jsx", backing: "boundary", status: "planned" },
    { id: "dashboard", group: "运营", title: "运营总览", kitSource: "Dashboard.jsx", backing: "mock", status: "planned" },
    { id: "customers", group: "运营", title: "客户目录", kitSource: "Customers.jsx", backing: "mock", status: "planned" },
    { id: "licenses", group: "运营", title: "许可与槽位", kitSource: "Licenses.jsx", backing: "mock", status: "planned" },
    { id: "revenue", group: "运营", title: "账单与收入", kitSource: "Revenue.jsx", backing: "mock", status: "planned" },
    { id: "fleet", group: "系统", title: "桌面设备集群", kitSource: "Fleet.jsx", backing: "mock", status: "planned" },
    { id: "infra", group: "系统", title: "控制面健康", kitSource: "Infrastructure.jsx", backing: "mock", status: "planned" },
    { id: "audit", group: "系统", title: "签名审计链", kitSource: "AuditLog.jsx", backing: "mock", status: "planned" },
    { id: "support", group: "支持", title: "工单队列", kitSource: "Support.jsx", backing: "mock", status: "planned" },
    { id: "announcements", group: "支持", title: "运营公告", kitSource: "Announcements.jsx", backing: "mock", status: "planned" },
    { id: "config", group: "支持", title: "开关与维护", kitSource: "SystemConfig.jsx", backing: "mock", status: "planned" },
  ];
}
