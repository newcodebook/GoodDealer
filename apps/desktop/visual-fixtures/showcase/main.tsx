import "@gooddealer/ui/tokens.css";
import { supportedLocales, type Locale } from "@gooddealer/i18n";
import { createRoot } from "react-dom/client";

import { WorkspaceView } from "../../src/app/workspace-view";
import { PortableBackupPage } from "../../src/features/recovery/portable-backup-page";
import "../design-host.css";
import { isShowcaseScene, openShowcaseScene, parseShowcasePlatform } from "./showcase-scenes";
import { createShowcaseWorkspace } from "./showcase-workspace";

// showcase.html?locale=en-US&scene=reprice renders one public product view (scene=connect also takes a platform); `data-showcase` on the
// document element tells the capture script when it is ready, or that it could not be reached.
const parameters = new URLSearchParams(window.location.search);
const locale: Locale = supportedLocales.find((candidate) => candidate === parameters.get("locale")) ?? "en-US";
const requested = parameters.get("scene");
const scene = isShowcaseScene(requested) ? requested : "library";

async function show() {
  const root = document.getElementById("root");
  if (root === null) throw new Error("showcase root element is missing");
  document.documentElement.lang = locale;
  const { presentation, ports } = createShowcaseWorkspace(locale);
  const windowFrame = { platform: "macos", framed: true } as const;
  // Production replaces the workspace with the backup page while that page is open.
  createRoot(root).render(scene === "backup" ? (
    <PortableBackupPage locale={locale} windowFrame={windowFrame} canCreate onBack={() => undefined} />
  ) : (
    <WorkspaceView
      locale={locale}
      presentation={presentation}
      ports={ports}
      windowFrame={windowFrame}
      onPublication={() => undefined}
      onRefresh={() => undefined}
      onLocaleChange={() => undefined}
    />
  ));
  await openShowcaseScene(scene, locale, parseShowcasePlatform(parameters.get("platform")));
  await document.fonts.ready;
}

void show().then(
  () => { document.documentElement.dataset.showcase = "ready"; },
  (error: unknown) => { document.documentElement.dataset.showcase = `failed: ${String(error)}`; },
);
