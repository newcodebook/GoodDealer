import type { LocalizedCopy } from "../copy-types";
import { enUSAdminBoundary } from "./admin-boundary-en-us";
import { enUSAdminConsole } from "./admin-console-en-us";
import type { zhCNAdmin } from "./admin-zh-cn";

export const enUSAdmin = {
  ...enUSAdminBoundary,
  ...enUSAdminConsole,
} as const satisfies LocalizedCopy<typeof zhCNAdmin>;
