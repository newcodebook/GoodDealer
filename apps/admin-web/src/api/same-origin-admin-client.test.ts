import { describe, expect, it, vi } from "vitest";

import { createSameOriginAdminClient } from "./same-origin-admin-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createSameOriginAdminClient", () => {
  it("reads the admin boundary identity with same-origin fail-closed fetch options", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ surface: "admin" }));
    const client = createSameOriginAdminClient(fetchMock);
    const result = await client.readIdentity();
    expect(result).toEqual({ ok: true, data: { surface: "admin" } });
    expect(fetchMock).toHaveBeenCalledWith("/admin/v1/boundary/identity", {
      method: "GET",
      credentials: "same-origin",
      redirect: "error",
      headers: { accept: "application/json" },
    });
  });

  it("sends a strict empty JSON object on boundary validation", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ accepted: true }));
    const client = createSameOriginAdminClient(fetchMock);
    const result = await client.validateBoundary();
    expect(result).toEqual({ ok: true, data: { accepted: true } });
    expect(fetchMock).toHaveBeenCalledWith("/admin/v1/boundary/validate", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: "{}",
    });
  });

  it("fails closed on uniform 404 denial, non-200 status, redirected responses, and network/redirect throws", async () => {
    expect(await createSameOriginAdminClient(async () => new Response("", { status: 404 })).readIdentity()).toEqual({
      ok: false,
      kind: "denied",
      httpStatus: 404,
    });
    for (const status of [204, 401, 403, 500]) {
      expect(await createSameOriginAdminClient(async () => new Response(null, { status })).readIdentity()).toEqual({
        ok: false,
        kind: "unavailable",
        httpStatus: status,
      });
    }
    const redirected = {
      redirected: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ surface: "admin" }),
    } as Response;
    expect(await createSameOriginAdminClient(async () => redirected).readIdentity()).toEqual({
      ok: false,
      kind: "unavailable",
      httpStatus: null,
    });
    expect(await createSameOriginAdminClient(async () => { throw new TypeError("redirect blocked"); }).validateBoundary()).toEqual({
      ok: false,
      kind: "unavailable",
      httpStatus: null,
    });
    expect(await createSameOriginAdminClient(async () => { throw new TypeError("network down"); }).readIdentity()).toEqual({
      ok: false,
      kind: "unavailable",
      httpStatus: null,
    });
  });

  it("requires application/json content-type and accepts charset parameters", async () => {
    const html = new Response("<html></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    expect(await createSameOriginAdminClient(async () => html).readIdentity()).toEqual({
      ok: false,
      kind: "invalid",
      httpStatus: 200,
    });
    const missingContentType = {
      redirected: false,
      status: 200,
      headers: new Headers(),
      json: async () => ({ surface: "admin" }),
    } as Response;
    expect(await createSameOriginAdminClient(async () => missingContentType).readIdentity()).toEqual({
      ok: false,
      kind: "invalid",
      httpStatus: 200,
    });
    const jsonWithCharset = new Response(JSON.stringify({ surface: "admin" }), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    expect(await createSameOriginAdminClient(async () => jsonWithCharset).readIdentity()).toEqual({
      ok: true,
      data: { surface: "admin" },
    });
  });

  it("rejects malformed JSON, extra properties, and wrong surface payloads", async () => {
    const nonJson = new Response("not-json", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    expect(await createSameOriginAdminClient(async () => nonJson).readIdentity()).toEqual({
      ok: false,
      kind: "invalid",
      httpStatus: 200,
    });
    expect(await createSameOriginAdminClient(async () => jsonResponse({ surface: "admin", extra: true })).readIdentity()).toEqual({
      ok: false,
      kind: "invalid",
      httpStatus: 200,
    });
    expect(await createSameOriginAdminClient(async () => jsonResponse({ surface: "account" })).readIdentity()).toEqual({
      ok: false,
      kind: "invalid",
      httpStatus: 200,
    });
    expect(await createSameOriginAdminClient(async () => jsonResponse({ accepted: true, count: 1 })).validateBoundary()).toEqual({
      ok: false,
      kind: "invalid",
      httpStatus: 200,
    });
  });
});
