import { describe, expect, it } from "vitest";

import { createIdentityClient, readIdentityStatus } from "./identity-client";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("readIdentityStatus", () => {
  it("accepts exactly one allowed status property", async () => {
    await expect(readIdentityStatus(json({ status: "accepted" }), ["accepted"])).resolves.toBe("accepted");
  });

  it.each([
    ["an extra key", { status: "accepted", account: "x" }],
    ["an unexpected status", { status: "authenticated" }],
    ["a non-string status", { status: 1 }],
    ["an array", ["accepted"]],
    ["null", null],
  ])("rejects %s", async (_label, body) => {
    await expect(readIdentityStatus(json(body), ["accepted"])).resolves.toBeNull();
  });

  it("rejects a body that is not JSON", async () => {
    await expect(readIdentityStatus(new Response("accepted"), ["accepted"])).resolves.toBeNull();
  });
});

describe("createIdentityClient", () => {
  it("sends credentials only to the fixed same-origin path with no redirects", async () => {
    const calls: { path: string; init: RequestInit }[] = [];
    const client = createIdentityClient(async (path, init) => { calls.push({ path, init }); return json({ status: "authenticated" }); });
    await expect(client.signIn("user@example.com", "pw")).resolves.toEqual({ ok: true, status: "authenticated" });
    expect(calls).toEqual([{ path: "/v1/identity/login", init: expect.objectContaining({ method: "POST", credentials: "same-origin", redirect: "error" }) }]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: "user@example.com", password: "pw" });
  });

  it("returns refusals as an HTTP status only and throws on a malformed success", async () => {
    const refused = createIdentityClient(async () => json({ message: "account exists" }, 409));
    await expect(refused.register("user@example.com", "pw")).resolves.toEqual({ ok: false, httpStatus: 409 });
    const malformed = createIdentityClient(async () => json({ status: "accepted", extra: true }));
    await expect(malformed.register("user@example.com", "pw")).rejects.toThrow(TypeError);
  });

  it("reports an invalid session reply instead of trusting HTTP 200", async () => {
    const client = createIdentityClient(async () => json({ status: "authenticated", namespace: "short" }));
    await expect(client.readSession()).resolves.toEqual({ kind: "invalid" });
  });

  it("sends accept: application/json on session reads and accepts mixed-case JSON media types with parameters", async () => {
    const calls: { path: string; init: RequestInit }[] = [];
    const namespace = "A".repeat(43);
    const client = createIdentityClient(async (path, init) => {
      calls.push({ path, init });
      if (path === "/v1/identity/session") {
        return new Response(JSON.stringify({ status: "authenticated", namespace }), {
          status: 200,
          headers: { "content-type": "Application/JSON; charset=utf-8" },
        });
      }
      return new Response(JSON.stringify({ status: "authenticated" }), {
        status: 200,
        headers: { "content-type": "Application/JSON; charset=utf-8" },
      });
    });
    await expect(client.readSession()).resolves.toEqual({ kind: "authenticated", namespace });
    await expect(client.signIn("user@example.com", "pw")).resolves.toEqual({ ok: true, status: "authenticated" });
    expect(calls[0]).toEqual({
      path: "/v1/identity/session",
      init: { credentials: "same-origin", redirect: "error", headers: { accept: "application/json" } },
    });
    expect(calls[1]?.init.headers).toEqual({ accept: "application/json", "content-type": "application/json" });
  });

  it("fails closed on redirected, non-JSON, missing content-type, and malformed JSON replies", async () => {
    const redirected = () => {
      const response = json({ status: "authenticated" });
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    };
    const html = () => new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } });
    const missingType = () => new Response(JSON.stringify({ status: "authenticated" }), { status: 200 });
    const malformedJson = () => new Response("{not-json", { status: 200, headers: { "content-type": "application/json" } });

    for (const makeResponse of [redirected, html, missingType, malformedJson]) {
      const client = createIdentityClient(async () => makeResponse());
      await expect(client.readSession()).resolves.toEqual({ kind: "invalid" });
      await expect(client.signIn("user@example.com", "pw")).rejects.toThrow(TypeError);
    }
  });
});
