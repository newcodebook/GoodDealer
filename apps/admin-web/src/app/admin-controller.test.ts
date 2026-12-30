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
        return new Response(JSON.stringify({ surface: "admin" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ accepted: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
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

    first.resolve(new Response(JSON.stringify({ surface: "admin" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    await p1;
    expect(controller.getState()).toMatchObject({ phase: "denied", surface: null, checking: false });
  });

  it("ignores validateBoundary while a refresh is already checking", async () => {
    const refreshReply = deferred<Response>();
    const paths: string[] = [];
    const controller = new AdminController((path) => {
      paths.push(path);
      if (paths.length === 1) {
        return Promise.resolve(new Response(JSON.stringify({ surface: "admin" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }));
      }
      return refreshReply.promise;
    });

    await controller.start();
    const pendingRefresh = controller.refresh();
    expect(controller.getState().checking).toBe(true);

    await controller.validateBoundary();
    expect(paths.filter((path) => path.endsWith("/validate"))).toHaveLength(0);
    expect(controller.getState().probeState).toBe("idle");

    refreshReply.resolve(new Response(JSON.stringify({ surface: "admin" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    await pendingRefresh;
  });

  it("drops stale accepted and denied probe replies when refresh supersedes validateBoundary", async () => {
    for (const staleReply of [
      new Response(JSON.stringify({ accepted: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
      new Response("", { status: 404 }),
    ]) {
      const probeReply = deferred<Response>();
      const refreshReply = deferred<Response>();
      let stage = 0;
      const controller = new AdminController((path) => {
        stage += 1;
        if (stage === 1) {
          return Promise.resolve(new Response(JSON.stringify({ surface: "admin" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }));
        }
        if (path.endsWith("/validate")) return probeReply.promise;
        return refreshReply.promise;
      });

      await controller.start();
      const pendingProbe = controller.validateBoundary();
      const pendingRefresh = controller.refresh();
      refreshReply.resolve(new Response(JSON.stringify({ surface: "admin" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
      await pendingRefresh;
      expect(controller.getState()).toMatchObject({ phase: "verified", surface: "admin", checking: false, probeState: "idle" });

      probeReply.resolve(staleReply);
      await pendingProbe;
      expect(controller.getState()).toMatchObject({ phase: "verified", surface: "admin", checking: false, probeState: "idle" });
    }
  });

  it("collapses back to denied if the validation probe receives 404", async () => {
    let stage = 0;
    const controller = new AdminController(async () => {
      stage += 1;
      if (stage === 1) {
        return new Response(JSON.stringify({ surface: "admin" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("", { status: 404 });
    });
    await controller.start();
    await controller.validateBoundary();
    expect(controller.getState()).toMatchObject({ phase: "denied", surface: null, probeState: "failed" });
  });
});
