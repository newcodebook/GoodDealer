import { zhCNAdminBoundary } from "./admin-boundary-zh-cn";
import { zhCNAdminConsole } from "./admin-console-zh-cn";

export const zhCNAdmin = {
  ...zhCNAdminBoundary,
  ...zhCNAdminConsole,
} as const;
