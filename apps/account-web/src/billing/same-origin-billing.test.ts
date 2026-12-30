import { BILLING_STATUS_READ_OPERATION_ID, type CloudOperationId } from "@gooddealer/cloud-client";
import { describe, expect, it } from "vitest";

import {
  createSameOriginApprovalNavigator,
  createSameOriginBillingTransport,
  HttpFailure,
  isDeterministicCheckoutRejection,
} from "./same-origin-billing";

describe("createSameOriginBillingTransport", () => {
  it("reads status from the fixed same-origin route with the session cookie", async () => {
    const calls: { path: string; init: RequestInit }[] = [];
    const transport = createSameOriginBillingTransport(async (path, init) => {
      calls.push({ path, init });
      return new Response(JSON.stringify({ ok: 1 }), { headers: { "content-type": "application/json" } });
    });
    await expect(transport.send(BILLING_STATUS_READ_OPERATION_ID, {})).resolves.toEqual({ ok: 1 });
    expect(calls).toEqual([{
      path: "/v1/account/billing/status",
      init: { method: "GET", credentials: "same-origin", redirect: "error", headers: { accept: "application/json" } },
    }]);
  });

  it("refuses operations Account Web does not route", async () => {
    const transport = createSameOriginBillingTransport(async () => new Response(null));
    await expect(transport.send("devices.list" as CloudOperationId, {})).rejects.toThrow(/unavailable/u);
  });

  it("surfaces non-2xx replies as HttpFailure without parsing non-JSON or malformed JSON bodies", async () => {
    const htmlTransport = createSameOriginBillingTransport(async () => new Response("<html>", { status: 502 }));
    const htmlFailure = await htmlTransport.send(BILLING_STATUS_READ_OPERATION_ID, {}).catch((error: unknown) => error);
    expect(htmlFailure).toBeInstanceOf(HttpFailure);
    expect(htmlFailure).toMatchObject({ status: 502, payload: null });

    const badJsonTransport = createSameOriginBillingTransport(async () => new Response("{bad", {
      status: 503,
      headers: { "content-type": "Application/JSON; charset=utf-8" },
    }));
    const badJsonFailure = await badJsonTransport.send(BILLING_STATUS_READ_OPERATION_ID, {}).catch((error: unknown) => error);
    expect(badJsonFailure).toBeInstanceOf(HttpFailure);
    expect(badJsonFailure).toMatchObject({ status: 503, payload: null });
  });

  it("accepts mixed-case JSON media types with parameters and rejects redirected, non-JSON, or malformed 2xx replies", async () => {
    const okTransport = createSameOriginBillingTransport(async () => new Response(JSON.stringify({ ok: 2 }), {
      status: 200,
      headers: { "content-type": "Application/JSON; charset=utf-8" },
    }));
    await expect(okTransport.send(BILLING_STATUS_READ_OPERATION_ID, {})).resolves.toEqual({ ok: 2 });

    const redirected = () => {
      const response = new Response(JSON.stringify({ ok: 1 }), { headers: { "content-type": "application/json" } });
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    };
    const html = () => new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } });
    const badJson = () => new Response("{bad", { status: 200, headers: { "content-type": "application/json" } });

    for (const makeResponse of [redirected, html, badJson]) {
      const transport = createSameOriginBillingTransport(async () => makeResponse());
      await expect(transport.send(BILLING_STATUS_READ_OPERATION_ID, {})).rejects.toThrow(TypeError);
    }
  });
});

describe("isDeterministicCheckoutRejection", () => {
  it("accepts only the exact non-retryable checkout rejection", () => {
    expect(isDeterministicCheckoutRejection({ code: "COMMERCIAL_CHECKOUT_REJECTED", retryable: false })).toBe(true);
    expect(isDeterministicCheckoutRejection({ code: "COMMERCIAL_CHECKOUT_REJECTED", retryable: true })).toBe(false);
    expect(isDeterministicCheckoutRejection({ code: "RATE_LIMITED", retryable: false })).toBe(false);
    expect(isDeterministicCheckoutRejection(null)).toBe(false);
  });
});

describe("createSameOriginApprovalNavigator", () => {
  const origin = "https://account.gooddealer.test";

  it("navigates to the same-origin approval endpoint", () => {
    const assigned: string[] = [];
    createSameOriginApprovalNavigator({ origin, assign: (url) => { assigned.push(url); } }).navigate("/billing/approval/abc");
    expect(assigned).toEqual([`${origin}/billing/approval/abc`]);
  });

  it.each(["https://checkout.stripe.com/pay/x", "//evil.example/billing/approval/x", "/billing/success"])("refuses %s", (path) => {
    const assigned: string[] = [];
    expect(() => createSameOriginApprovalNavigator({ origin, assign: (url) => { assigned.push(url); } }).navigate(path)).toThrow(TypeError);
    expect(assigned).toEqual([]);
  });
});
