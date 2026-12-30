import { describe, expect, it } from "vitest";

import { AdminController } from "./admin-controller";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe("AdminController", () => {
  it("transitions from loading to verified and executes the boundary validation probe", async () => {
    const controller = new AdminController(async (path) => {
      if (path.endsWith("/identity")) {
        return new Response(JSON.stringify({ surface: "admin" }), { status: 200 });
      }
      return new Response(JSON.stringify({ accepted: true }), { status: 200 });
    });
    expect(controller.getState().phase).toBe("loading");
    await controller.start();
    expect(controller.getState()).toMatchObject({ phase: "verified", surface: "admin", checking: false, probeState: "idle" });
    await controller.validateBoundary();
    expect(controller.getState().probeState).toBe("accepted");
  });

  it("drops stale async replies using the monotonic generation fence", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let calls = 0;
    const controller = new AdminController(() => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });

    const p1 = controller.refresh();
    const p2 = controller.refresh();
    second.resolve(new Response("", { status: 404 }));
    await p2;
    expect(controller.getState()).toMatchObject({ phase: "denied", surface: null, checking: false });

    first.resolve(new Response(JSON.stringify({ surface: "admin" }), { status: 200 }));
    await p1;
    expect(controller.getState()).toMatchObject({ phase: "denied", surface: null, checking: false });
  });

  it("collapses back to denied if the validation probe receives 404", async () => {
    let stage = 0;
    const controller = new AdminController(async () => {
      stage += 1;
      if (stage === 1) return new Response(JSON.stringify({ surface: "admin" }), { status: 200 });
      return new Response("", { status: 404 });
    });
    await controller.start();
    await controller.validateBoundary();
    expect(controller.getState()).toMatchObject({ phase: "denied", surface: null, probeState: "failed" });
  });
});
