import type { LocalizedCopy } from "../copy-types";
import { enUSAccountBoundary } from "./account-boundary-en-us";
import { enUSAccountConsole } from "./account-console-en-us";
import type { zhCNAccount } from "./account-zh-cn";

export const enUSAccount = {
  ...enUSAccountBoundary,
  ...enUSAccountConsole,
} as const satisfies LocalizedCopy<typeof zhCNAccount>;
