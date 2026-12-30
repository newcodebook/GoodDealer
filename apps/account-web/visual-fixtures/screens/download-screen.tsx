import type { Locale } from "@gooddealer/i18n/account-console";

import { AccountDownload } from "../../src/features/download/account-download";
import { FixtureShell } from "./fixture-shell";

export const downloadVariants = [
  { id: "pre-release", label: "预发布（默认）" },
  { id: "preview-macos", label: "预览 · macOS" },
  { id: "preview-windows", label: "预览 · Windows" },
] as const;

export function DownloadScreen({ variant, locale, navigate }: { readonly variant: string; readonly locale: Locale; readonly navigate: (screenId: string) => void }) {
  const mode = variant.startsWith("preview") ? "preview" : "pre-release";
  const detectedOs = variant === "preview-windows" ? "windows" : "macos";
  return (
    <FixtureShell locale={locale} routeId="download" onNavigateScreen={navigate}>
      <AccountDownload locale={locale} mode={mode} detectedOs={detectedOs} />
    </FixtureShell>
  );
}
