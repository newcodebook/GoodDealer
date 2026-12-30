import { zhCNAccountBoundary } from "./account-boundary-zh-cn";
import { zhCNAccountConsole } from "./account-console-zh-cn";

export const zhCNAccount = {
  ...zhCNAccountBoundary,
  ...zhCNAccountConsole,
} as const;
