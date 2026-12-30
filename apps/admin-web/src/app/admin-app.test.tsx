import { getAdminBoundaryCopy } from "@gooddealer/i18n/admin";
import { ADMIN_PROTOCOL_VERSION } from "@gooddealer/protocol/admin";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AdminApp } from "./admin-app";
import { AdminController } from "./admin-controller";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderApp(controller: AdminController, locale: "en-US" | "zh-CN" = "en-US") {
  return renderToStaticMarkup(
    <AdminApp controller={controller} locale={locale} onLocaleChange={() => undefined} environment="staging" />,
  );
}

describe("AdminApp", () => {
  const enShell = getAdminBoundaryCopy("en-US", "adminShell");
  const zhShell = getAdminBoundaryCopy("zh-CN", "adminShell");
  const enAccess = getAdminBoundaryCopy("en-US", "adminAccess");

  it("renders the pending loading screen before the initial boundary check finishes", () => {
    const controller = new AdminController(async () => new Response("", { status: 404 }));
    const html = renderApp(controller);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain(enShell.statusBoundaryPending);
  });

  it("renders the fail-closed AdminAccess view for denied, unavailable, and invalid states", async () => {
    const denied = new AdminController(async () => new Response("", { status: 404 }));
    await denied.start();
    expect(renderApp(denied)).toContain(enAccess.deniedTitle);

    const unavailable = new AdminController(async () => new Response("", { status: 503 }));
    await unavailable.start();
    expect(renderApp(unavailable)).toContain(enAccess.unavailableTitle);

    const invalid = new AdminController(async () => new Response("<html></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }));
    await invalid.start();
    expect(renderApp(invalid)).toContain(enAccess.invalidTitle);
  });

  it("renders localized StatusBar labels when verified and disables the probe button while checking", async () => {
    const refreshReply = deferred<Response>();
    let calls = 0;
    const controller = new AdminController(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(new Response(JSON.stringify({ surface: "admin" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }));
      }
      return refreshReply.promise;
    });
    await controller.start();

    const enHtml = renderApp(controller, "en-US");
    expect(enHtml).toContain(enShell.statusSurfaceLabel.replace("{surface}", "admin"));
    expect(enHtml).toContain(enShell.statusProtocolVersion.replace("{version}", String(ADMIN_PROTOCOL_VERSION)));

    const zhHtml = renderApp(controller, "zh-CN");
    expect(zhHtml).toContain(zhShell.statusSurfaceLabel.replace("{surface}", "admin"));
    expect(zhHtml).toContain(zhShell.statusProtocolVersion.replace("{version}", String(ADMIN_PROTOCOL_VERSION)));

    const pendingRefresh = controller.refresh();
    const checkingHtml = renderApp(controller, "en-US");
    expect(checkingHtml).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${enAccess.probeAction}</button>`, "u"));

    refreshReply.resolve(new Response(JSON.stringify({ surface: "admin" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    await pendingRefresh;
  });
});
