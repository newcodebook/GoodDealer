import { getAccountBoundaryCopy } from "@gooddealer/i18n/account";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { RecoveryStorage } from "../browser-storage";
import { AccountApp } from "./account-app";
import { AccountController, type AccountControllerHost } from "./account-controller";

const accountA = "A".repeat(43);
const startMs = Date.parse("2026-10-31T09:00:00Z");

type Reply = { readonly status: number; readonly body?: unknown } | Promise<{ readonly status: number; readonly body?: unknown }>;
type Route = (body: unknown) => Reply;

const activeMonthly = {
  schemaVersion: 1,
  state: "active",
  provider: "stripe",
  offer: "monthly",
  purchaseId: "pur_1",
  paidThrough: "2026-11-30T00:00:00Z",
  refundEligibleUntil: "2026-11-14T00:00:00Z",
} as const;

const acceptedRefund = {
  schemaVersion: 1,
  refundRequestId: "rr_1",
  purchaseId: "pur_1",
  commercialAccess: "read_only",
  requestedAmount: { minor: 980, currency: "USD" },
  state: "refund_pending",
  retryable: false,
  retryAfter: null,
} as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

function createHarness() {
  const values = new Map<string, string>();
  const storage: RecoveryStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
  const routes = new Map<string, Route>();
  const host: AccountControllerHost = {
    async fetch(path, init) {
      const route = routes.get(path);
      if (route === undefined) throw new TypeError(`unexpected request ${path}`);
      const reply = await route(typeof init.body === "string" ? JSON.parse(init.body) : null);
      return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
        status: reply.status,
        headers: reply.body === undefined ? {} : { "content-type": "application/json" },
      });
    },
    storage,
    location: {
      origin: "https://account.gooddealer.test",
      pathname: "/",
      search: "",
      assign: () => undefined,
      replace: () => undefined,
    },
    now: () => startMs,
    randomId: () => "id1",
    setTimeout: () => 1,
    clearTimeout: () => undefined,
  };
  const controller = new AccountController(host);
  return {
    controller,
    routes,
    session(authenticated: boolean) {
      routes.set("/v1/identity/session", () => authenticated
        ? { status: 200, body: { status: "authenticated", namespace: accountA } }
        : { status: 401 });
    },
    render(locale: "en-US" | "zh-CN" = "en-US") {
      return renderToStaticMarkup(
        <AccountApp controller={controller} locale={locale} onLocaleChange={() => undefined} timeZone="UTC" />,
      );
    },
  };
}

describe("AccountApp", () => {
  const en = getAccountBoundaryCopy("en-US", "accountShell");
  const enAccess = getAccountBoundaryCopy("en-US", "accountAccess");
  const enLicense = getAccountBoundaryCopy("en-US", "accountLicense");

  it("renders statusLoading instead of statusRefreshed during the initial loading phase", () => {
    const harness = createHarness();
    const html = harness.render();
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain(en.statusLoading);
    expect(html).not.toContain(en.statusRefreshed);
  });

  it("renders AccountAccess when unauthenticated", async () => {
    const harness = createHarness();
    harness.session(false);
    await harness.controller.start();
    const html = harness.render();
    expect(html).toContain(enAccess.signInTitle);
    expect(html).not.toContain(en.statusRefreshed);
  });

  it("shows statusLoading and statusUnverified without duplicating statusSurface while billing status is pending", async () => {
    const statusReply = deferred<{ readonly status: number; readonly body?: unknown }>();
    const harness = createHarness();
    harness.session(true);
    harness.routes.set("/v1/account/billing/status", () => statusReply.promise);
    const startPromise = harness.controller.start();
    await settle();

    const html = harness.render();
    expect(html).toContain(en.statusLoading);
    expect(html).toContain(en.statusUnverified);
    expect(html).not.toContain(en.statusRefreshed);
    expect(html).toContain("gd-statusdot-i--neutral");
    expect(html.split(en.statusSurface).length - 1).toBe(1);

    statusReply.resolve({ status: 503 });
    await startPromise;
    harness.controller.dispose();
  });

  it("shows statusUnavailable, statusUnverified, and the error notice when billing status fails to load", async () => {
    const harness = createHarness();
    harness.session(true);
    harness.routes.set("/v1/account/billing/status", () => ({ status: 503 }));
    await harness.controller.start();

    const html = harness.render();
    expect(html).toContain(en.statusUnavailable);
    expect(html).toContain(en.statusUnverified);
    expect(html).toContain(enLicense.noticeStatusUnavailable);
    expect(html).not.toContain(en.statusRefreshed);
    expect(html).toContain("gd-statusdot-i--neutral");
    expect(html.split(en.statusSurface).length - 1).toBe(1);
    harness.controller.dispose();
  });

  it("maps cancellation_unknown to statusLicenseActive with a standby dot rather than checkout pending", async () => {
    const harness = createHarness();
    harness.session(true);
    harness.routes.set("/v1/account/billing/status", () => ({
      status: 200,
      body: { ...activeMonthly, state: "cancellation_unknown", requestId: "cancel-1" },
    }));
    harness.routes.set("/v1/account/billing/subscription/cancel", () => ({ status: 503 }));
    await harness.controller.start();

    const html = harness.render();
    expect(html).toContain(en.statusLicenseActive);
    expect(html).not.toContain(en.statusLicensePending);
    expect(html).toContain("gd-statusdot-i--standby");
    expect(html).toContain(en.statusRefreshed);
    harness.controller.dispose();
  });

  it("maps an active billing status with refund progress to statusLicenseReadOnly with a warning dot", async () => {
    const harness = createHarness();
    harness.session(true);
    harness.routes.set("/v1/account/billing/status", () => ({ status: 200, body: activeMonthly }));
    harness.routes.set("/v1/account/billing/first-purchase-refund", () => ({ status: 200, body: acceptedRefund }));
    await harness.controller.start();
    await harness.controller.requestRefund("pur_1");

    const html = harness.render();
    expect(html).toContain(en.statusLicenseReadOnly);
    expect(html).not.toContain(en.statusLicenseActive);
    expect(html).toContain("gd-statusdot-i--warning");
    harness.controller.dispose();
  });
});
