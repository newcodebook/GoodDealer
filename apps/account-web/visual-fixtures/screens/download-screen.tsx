import type { Locale } from "@gooddealer/i18n/account-console";

import {
  AccountDownload,
  type AccountDownloadArtifact,
} from "../../src/features/download/account-download";
import { FixtureShell } from "./fixture-shell";

export const downloadVariants = [
  { id: "pre-release", label: "预发布（默认）" },
  { id: "preview-macos", label: "预览 · macOS" },
  { id: "preview-windows", label: "预览 · Windows" },
] as const;

const sampleArtifacts: readonly AccountDownloadArtifact[] = [
  { id: "macos", sha256: "e3b0c44298fc1c149afbf4c8996fb924", sizeLabel: "48.2 MB" },
  { id: "windows", sha256: "9f86d081884c7d659a2feaa0c55ad015", sizeLabel: "41.6 MB" },
];

export function DownloadScreen({ variant, locale, navigate }: { readonly variant: string; readonly locale: Locale; readonly navigate: (screenId: string) => void }) {
  const mode = variant.startsWith("preview") ? "preview" : "pre-release";
  const detectedOs = variant === "preview-windows" ? "windows" : "macos";
  return (
    <FixtureShell locale={locale} routeId="download" onNavigateScreen={navigate}>
      <AccountDownload
        locale={locale}
        mode={mode}
        detectedOs={detectedOs}
        {...(mode === "preview"
          ? {
              previewVersion: "1.0.0-sample",
              artifacts: sampleArtifacts,
              onDownload: () => undefined,
            }
          : {})}
      />
    </FixtureShell>
  );
}
