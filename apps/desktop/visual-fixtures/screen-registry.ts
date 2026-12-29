import type { ReactNode } from "react";

/**
 * `host` screens have a production Host port today and will later be composed by `src/app.tsx`;
 * `mock` screens exist only here until their capability is implemented. Neither label grants
 * authority: everything in this host renders typed mock data.
 */
export type ScreenBacking = "host" | "mock";
export type ScreenStatus = "planned" | "designed";

export type DesignWindowPlatform = "macos" | "windows" | "linux";

export interface ScreenRenderContext {
  readonly variant: string;
  readonly platform: DesignWindowPlatform;
  readonly navigate: (screenId: string) => void;
}

export interface DesignScreen {
  readonly id: string;
  readonly group: string;
  readonly title: string;
  /** The brand UI kit source this screen is designed from. */
  readonly kitSource: string;
  readonly backing: ScreenBacking;
  readonly status: ScreenStatus;
  /** "app" screens fill the stage edge to edge inside the window chrome; "page" screens are padded. */
  readonly layout?: "app" | "page";
  readonly variants?: readonly { readonly id: string; readonly label: string }[];
  readonly render?: (context: ScreenRenderContext) => ReactNode;
}

export const screenGroups = ["基础", "门禁", "资产", "执行", "设置"] as const;

export function plannedScreens(): readonly DesignScreen[] {
  return [
    { id: "signin", group: "门禁", title: "浏览器登录", kitSource: "SignIn.jsx", backing: "host", status: "planned" },
    { id: "runtime-status", group: "门禁", title: "运行态 · 锁定与过渡", kitSource: "../../README.md", backing: "host", status: "planned" },
    { id: "onboarding", group: "门禁", title: "接入向导", kitSource: "Onboarding.jsx", backing: "host", status: "planned" },
    { id: "asset-library", group: "资产", title: "域名管理", kitSource: "AssetLibrary.jsx", backing: "host", status: "planned" },
    { id: "domain-detail", group: "资产", title: "域名详情", kitSource: "DomainDetail.jsx", backing: "host", status: "planned" },
    { id: "renew-desk", group: "资产", title: "续费", kitSource: "RenewDesk.jsx", backing: "host", status: "planned" },
    { id: "sales-desk", group: "资产", title: "销售管理", kitSource: "SalesDesk.jsx", backing: "host", status: "planned" },
    { id: "platforms", group: "资产", title: "平台管理", kitSource: "SettingsPanel.jsx", backing: "host", status: "planned" },
    { id: "dns-verify", group: "执行", title: "DNS 验证", kitSource: "DnsVerify.jsx", backing: "host", status: "planned" },
    { id: "batch-preview", group: "执行", title: "批量任务 · 差异预览", kitSource: "BatchPreview.jsx", backing: "host", status: "planned" },
    { id: "conflict-center", group: "执行", title: "冲突中心", kitSource: "ConflictCenter.jsx", backing: "host", status: "planned" },
    { id: "task-inbox", group: "执行", title: "人工任务", kitSource: "TaskInbox.jsx", backing: "host", status: "planned" },
    { id: "history-log", group: "执行", title: "操作历史", kitSource: "HistoryLog.jsx", backing: "host", status: "planned" },
    { id: "settings", group: "设置", title: "设置 · 设备与运行态", kitSource: "SettingsPanel.jsx", backing: "host", status: "planned" },
  ];
}
