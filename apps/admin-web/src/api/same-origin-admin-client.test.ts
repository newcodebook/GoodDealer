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

  it("fails closed on uniform 404 denial, non-200 status, and network/redirect throws", async () => {
    expect(await createSameOriginAdminClient(async () => new Response("", { status: 404 })).readIdentity()).toEqual({
      ok: false,
      kind: "denied",
      httpStatus: 404,
    });
    expect(await createSameOriginAdminClient(async () => new Response("", { status: 500 })).readIdentity()).toEqual({
      ok: false,
      kind: "unavailable",
      httpStatus: 500,
    });
    expect(await createSameOriginAdminClient(async () => { throw new TypeError("redirect blocked"); }).validateBoundary()).toEqual({
      ok: false,
      kind: "unavailable",
      httpStatus: null,
    });
  });

  it("rejects malformed JSON, extra properties, and wrong surface payloads", async () => {
    const nonJson = new Response("not-json", { status: 200 });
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
