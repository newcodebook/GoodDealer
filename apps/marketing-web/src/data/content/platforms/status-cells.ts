import { t } from "../../localize";

/** How far a capability has come, worded and coloured the same in every platform table. */
export const testing = { t: t("In testing", "测试中"), tone: "system" } as const;
export const planned = { t: t("Planned", "计划中") } as const;
export const review = { t: t("Under review", "核实中"), tone: "warning" } as const;
export const none = { t: t("Not offered", "不提供") } as const;
