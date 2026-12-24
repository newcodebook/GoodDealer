import { describe, expect, it } from "vitest";

import { parseDnsHealthRead, projectDnsHealthViewModel, type DnsHealthRead } from "./dns-health";

const freshness = {
  source: "active_local",
  readOnlyReason: null,
  serverRevision: 4,
  lastReplicationActivityAt: null,
  lastSuccessfulProviderObservationAt: "2026-08-28T00:00:00Z",
  canEdit: true,
} as const;

const observation = {
  providerKind: "cloudflare",
  observedAt: "2026-08-28T00:00:00Z",
  availability: "available",
  evidenceStatus: "confirmed",
  zoneLabel: "observed.test",
  zoneStatus: "active",
  authoritativeNameservers: ["ada.ns.cloudflare.com"],
  dnssecStatus: "unknown",
  recordCounts: { a: 1, aaaa: 0, cname: 0, txt: 1, other: 0 },
} as const;

function read(overrides: Record<string, unknown> = {}): unknown {
  return {
    schemaVersion: 1,
    kind: "dns_health",
    readGeneration: 7,
    freshness,
    totalRows: 2,
    assetCount: 3,
    observedCount: 1,
    warningCount: 0,
    delegationIssueCount: 0,
    window: {
      startIndex: 0,
      size: 50,
      rows: [
        {
          entityId: "observed.test",
          bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: { providerKind: "cloudflare", connectionLabel: "Cloudflare", zoneLabel: "observed.test", validationStatus: "verified" },
          observation,
        },
        { entityId: "plain.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: null },
      ],
    },
    ...overrides,
  };
}

describe("DNS health Host read", () => {
  it("attributes a Porkbun read to its live Porkbun binding and never shows it as current", () => {
    const porkbun = { ...observation, providerKind: "porkbun", zoneStatus: "unknown", authoritativeNameservers: [], evidenceStatus: "conflicted" };
    const binding = { providerKind: "porkbun", connectionLabel: "Porkbun", zoneLabel: "observed.test", validationStatus: "unverified" };
    const row = {
      entityId: "observed.test",
      bindable: false,
      zoneCandidates: [{ providerKind: "porkbun", connectionLabel: "Porkbun", action: "confirm", requiresConfirmation: true }],
      delegation: null,
      delegationStatus: "unknown",
      zoneBinding: binding,
      observation: porkbun,
    };
    const view = projectDnsHealthViewModel([parseDnsHealthRead(read({
      totalRows: 1, assetCount: 1, observedCount: 1, warningCount: 1, window: { startIndex: 0, size: 50, rows: [row] },
    }))], 50);
    expect(view.rows[0]).toMatchObject({ providerDisplayName: "Porkbun", recordCount: 2, zoneNameservers: [], propagationStatus: "warning" });
    // Without its own live Porkbun binding a Porkbun observation is inconsistent, and never bindable.
    for (const bad of [
      { ...row, zoneBinding: null },
      { ...row, zoneBinding: { ...binding, validationStatus: "detached" } },
      { ...row, zoneBinding: { ...binding, providerKind: "cloudflare" } },
      { ...row, bindable: true, delegation: null, delegationStatus: "unknown" },
    ]) {
      expect(() => parseDnsHealthRead(read({
        totalRows: 1, assetCount: 1, observedCount: 1, warningCount: 1, window: { startIndex: 0, size: 50, rows: [bad] },
      }))).toThrow();
    }
    expect(() => parseDnsHealthRead(read({ window: { startIndex: 0, size: 50, rows: [
      { ...row, observation: { ...porkbun, providerKind: "godaddy" } },
    ] } }))).toThrow();
  });

  it("projects observed facts without ownership, delegation or record verdicts", () => {
    const view = projectDnsHealthViewModel([parseDnsHealthRead(read())], 50);
    expect(view.ownershipAvailability).toBe("unavailable");
    // Metrics are the Host's workspace-wide counts, not a count of this page's rows.
    expect(view.metrics).toMatchObject({ observed: 1, unobserved: 2, verified: 0, nameserverIssues: 0, recordIssues: 0 });
    expect(view.page).toEqual({ startIndex: 0, size: 50, totalItems: 2 });
    const [observed, plain] = view.rows;
    expect(observed).toMatchObject({
      ownershipStatus: "unavailable",
      delegationStatus: "unknown",
      // Zone nameservers are the platform's assignment, never reported as registrar delegation.
      delegatedNameservers: [],
      zoneNameservers: ["ada.ns.cloudflare.com"],
      dnssecStatus: "unknown",
      recordHealth: "observed",
      recordCount: 2,
      providerDisplayName: "Cloudflare",
      providerResolved: true,
      propagationStatus: "current",
      availableActions: [],
    });
    expect(plain).toMatchObject({ recordHealth: "unobserved", recordCount: null, propagationStatus: "unobserved", providerDisplayName: "—" });
  });

  it("shows the Host's delegation verdict only where its own evidence supports it", () => {
    const parse = (row: Record<string, unknown>, issues = 0) => parseDnsHealthRead(read({
      totalRows: 1, delegationIssueCount: issues, window: { startIndex: 0, size: 50, rows: [row] },
    }));
    const base = { entityId: "observed.test", bindable: false, zoneCandidates: [], zoneBinding: null, observation };
    const delegation = (nameservers: string[]) => ({ nameservers, observedAt: "2026-08-28T00:00:00Z" });
    const healthy = projectDnsHealthViewModel([parse({ ...base, delegation: delegation(["ada.ns.cloudflare.com"]), delegationStatus: "healthy" })], 50);
    expect(healthy.rows[0]).toMatchObject({ delegationStatus: "healthy", delegatedNameservers: ["ada.ns.cloudflare.com"] });
    expect(healthy.metrics.nameserverIssues).toBe(0);
    const mismatch = projectDnsHealthViewModel([parse({ ...base, delegation: delegation(["ns1.porkbun.com"]), delegationStatus: "mismatch" }, 1)], 50);
    expect(mismatch.rows[0]?.delegationStatus).toBe("mismatch");
    // The page metric and state follow the Host's workspace-wide delegation issue count.
    expect(mismatch.metrics.nameserverIssues).toBe(1);
    expect(mismatch.state).toBe("warning");
    expect(projectDnsHealthViewModel([parse({ ...base, delegation: delegation([]), delegationStatus: "unresolved" }, 1)], 50).rows[0]?.delegationStatus).toBe("unresolved");
    expect(projectDnsHealthViewModel([parse({ ...base, observation: null, delegation: delegation(["ns1.porkbun.com"]), delegationStatus: "unknown" })], 50).rows[0]).toMatchObject({ delegationStatus: "unknown", delegatedNameservers: ["ns1.porkbun.com"] });
    for (const bad of [
      { ...base, delegation: delegation(["ada.ns.cloudflare.com"]), delegationStatus: "mismatch" },
      { ...base, delegation: delegation(["ns1.porkbun.com"]), delegationStatus: "healthy" },
      { ...base, delegation: null, delegationStatus: "healthy" },
      { ...base, observation: null, delegation: delegation(["ns1.porkbun.com"]), delegationStatus: "mismatch" },
      { ...base, delegation: delegation(["ns2.example.net", "ns1.example.net"]), delegationStatus: "mismatch" },
      { ...base, delegation: delegation(["ns1.example.net", "ns1.example.net"]), delegationStatus: "mismatch" },
      { ...base, delegation: delegation(["NS1.example.net"]), delegationStatus: "mismatch" },
      { ...base, delegation: { ...delegation(["ns1.example.net"]), connectionId: "x" }, delegationStatus: "mismatch" },
    ]) {
      expect(() => parse(bad, 1), JSON.stringify(bad)).toThrow();
    }
  });

  it("offers binding exactly when the Host reports the row bindable", () => {
    const project = (row: Record<string, unknown>) => projectDnsHealthViewModel([parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows: [row] } }))], 50).rows[0]!.availableActions;
    const detached = { providerKind: "cloudflare", connectionLabel: "Cloudflare", zoneLabel: "observed.test", validationStatus: "detached" };
    const bindCandidate = [{ providerKind: "cloudflare", connectionLabel: "Cloudflare", action: "bind", requiresConfirmation: false }];
    expect(project({ entityId: "observed.test", zoneBinding: null, observation, bindable: true, zoneCandidates: bindCandidate, delegation: null, delegationStatus: "unknown" })).toEqual(["bind_zone"]);
    expect(project({ entityId: "observed.test", zoneBinding: detached, observation, bindable: true, zoneCandidates: bindCandidate, delegation: null, delegationStatus: "unknown" })).toEqual(["bind_zone"]);
    // Confirmed evidence is not enough: a revoked credential, a changed credential generation, a
    // paused Zone or an archived asset are known only to the Host, which then reports false.
    expect(project({ entityId: "observed.test", zoneBinding: null, observation, bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown" })).toEqual([]);
    expect(project({ entityId: "plain.test", zoneBinding: null, observation: null, bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown" })).toEqual([]);
  });

  it("rejects a bindable row over a live binding or without its own Zone observed", () => {
    const parse = (row: Record<string, unknown>) => parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows: [row] } }));
    const bound = { providerKind: "cloudflare", connectionLabel: "Cloudflare", zoneLabel: "observed.test", validationStatus: "verified" };
    const bindCandidate = [{ providerKind: "cloudflare", connectionLabel: "Cloudflare", action: "bind", requiresConfirmation: false }];
    expect(() => parse({ entityId: "observed.test", zoneBinding: bound, observation, bindable: true, zoneCandidates: bindCandidate, delegation: null, delegationStatus: "unknown" })).toThrow();
    expect(() => parse({ entityId: "observed.test", zoneBinding: null, observation: { ...observation, zoneLabel: "other.test" }, bindable: true, zoneCandidates: bindCandidate, delegation: null, delegationStatus: "unknown" })).toThrow();
    expect(() => parse({ entityId: "plain.test", zoneBinding: null, observation: null, bindable: true, zoneCandidates: bindCandidate, delegation: null, delegationStatus: "unknown" })).toThrow();
    expect(() => parse({ entityId: "observed.test", zoneBinding: null, observation, bindable: true, zoneCandidates: [], delegation: null, delegationStatus: "unknown" })).toThrow();
    expect(() => parse({ entityId: "plain.test", zoneBinding: null, observation: null })).toThrow();
  });

  it("validates ADR-0033 confirmation and succession candidates and rejects inconsistent candidate states", () => {
    const parseRow = (row: Record<string, unknown>, issues = 0) => parseDnsHealthRead(read({
      totalRows: 1,
      delegationIssueCount: issues,
      window: { startIndex: 0, size: 50, rows: [row] },
    }));
    const successionView = projectDnsHealthViewModel([parseRow({
      entityId: "observed.test",
      bindable: false,
      zoneBinding: { providerKind: "cloudflare", connectionLabel: "Cloudflare main", zoneLabel: "observed.test", validationStatus: "conflicted" },
      observation,
      delegation: { nameservers: ["curitiba.ns.porkbun.com"], observedAt: "2026-08-28T00:00:00Z" },
      delegationStatus: "mismatch",
      zoneCandidates: [{ providerKind: "porkbun", connectionLabel: "Work Porkbun", action: "succeed", requiresConfirmation: true }],
    }, 1)], 50);
    expect(successionView.rows[0]).toMatchObject({
      zoneBindingStatus: "conflicted",
      zoneCandidates: [{ providerKind: "porkbun", connectionLabel: "Work Porkbun", action: "succeed", requiresConfirmation: true }],
    });

    const porkbunLiveToCloudflare = parseRow({
      entityId: "observed.test",
      bindable: false,
      zoneBinding: { providerKind: "porkbun", connectionLabel: "Work Porkbun", zoneLabel: "observed.test", validationStatus: "unverified" },
      observation: { ...observation, providerKind: "porkbun", zoneStatus: "unknown", authoritativeNameservers: [] },
      delegation: { nameservers: ["ada.ns.cloudflare.com"], observedAt: "2026-08-28T00:00:00Z" },
      delegationStatus: "unknown",
      zoneCandidates: [
        { providerKind: "porkbun", connectionLabel: "Work Porkbun", action: "confirm", requiresConfirmation: true },
        { providerKind: "cloudflare", connectionLabel: "Cloudflare main", action: "succeed", requiresConfirmation: true },
      ],
    });
    expect(porkbunLiveToCloudflare.window.rows[0]?.zoneCandidates).toHaveLength(2);

    const pbConfirm = { providerKind: "porkbun", connectionLabel: "Work Porkbun", action: "confirm", requiresConfirmation: true };
    const cfBind = { providerKind: "cloudflare", connectionLabel: "Cloudflare", action: "bind", requiresConfirmation: false };
    for (const bad of [
      // Duplicate providerKind
      { entityId: "plain.test", bindable: false, delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: null, zoneCandidates: [pbConfirm, pbConfirm] },
      // Confirm/succeed must require confirmation
      { entityId: "plain.test", bindable: false, delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: null, zoneCandidates: [{ ...pbConfirm, requiresConfirmation: false }] },
      { entityId: "plain.test", bindable: false, delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: null, zoneCandidates: [{ providerKind: "porkbun", connectionLabel: "Work Porkbun", action: "succeed", requiresConfirmation: false }] },
      // Bind must not come from Porkbun or claim bindable:false or require confirmation
      { entityId: "observed.test", bindable: false, delegation: null, delegationStatus: "unknown", zoneBinding: null, observation, zoneCandidates: [{ providerKind: "porkbun", connectionLabel: "Work Porkbun", action: "bind", requiresConfirmation: false }] },
      { entityId: "observed.test", bindable: false, delegation: null, delegationStatus: "unknown", zoneBinding: null, observation, zoneCandidates: [cfBind] },
      { entityId: "observed.test", bindable: true, delegation: null, delegationStatus: "unknown", zoneBinding: null, observation, zoneCandidates: [{ ...cfBind, requiresConfirmation: true }] },
      // Cloudflare candidate cannot contradict Cloudflare observation's delegation
      { entityId: "observed.test", bindable: false, delegation: { nameservers: ["ns1.porkbun.com"], observedAt: "2026-08-28T00:00:00Z" }, delegationStatus: "mismatch", zoneBinding: null, observation, zoneCandidates: [{ providerKind: "cloudflare", connectionLabel: "Cloudflare", action: "succeed", requiresConfirmation: true }] },
    ]) {
      expect(() => parseRow(bad, 1), JSON.stringify(bad)).toThrow();
    }
  });

  it("treats stale or unavailable evidence as needing attention, never as current", () => {
    const rows = [{ entityId: "observed.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: { ...observation, evidenceStatus: "stale" } }];
    const view = projectDnsHealthViewModel([parseDnsHealthRead(read({ totalRows: 1, warningCount: 1, window: { startIndex: 0, size: 50, rows } }))], 50);
    // The page state follows the Host's workspace-wide warning count.
    expect(view.state).toBe("warning");
    expect(projectDnsHealthViewModel([parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows } }))], 50).state).toBe("normal");
    expect(view.rows[0]?.propagationStatus).toBe("warning");
  });

  it("flags a confirmed but pending or unknown Zone, because delegation has not been observed", () => {
    for (const zoneStatus of ["pending", "unknown"] as const) {
      const rows = [{ entityId: "observed.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: { ...observation, zoneStatus } }];
      const view = projectDnsHealthViewModel([parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows } }))], 50);
      expect(view.rows[0]?.propagationStatus).toBe("warning");
    }
  });

  it("shows a Zone bound on another launch platform without borrowing a Cloudflare observation", () => {
    const rows = [{
      entityId: "observed.test",
      bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: { providerKind: "spaceship", connectionLabel: "Spaceship main", zoneLabel: "observed.test", validationStatus: "verified" },
      observation,
    }];
    const view = projectDnsHealthViewModel([parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows } }))], 50);
    expect(view.rows[0]).toMatchObject({
      providerDisplayName: "Spaceship main",
      providerResolved: true,
      propagationStatus: "unobserved",
      recordHealth: "unobserved",
      recordCount: null,
      delegatedNameservers: [],
      zoneNameservers: [],
      dnssecStatus: null,
      lastCheckedAt: null,
    });
    // A detached binding no longer claims the Zone, so the Cloudflare observation stands on its own.
    const detached = [{ ...rows[0], zoneBinding: { ...rows[0]!.zoneBinding, validationStatus: "detached" } }];
    const unbound = projectDnsHealthViewModel([parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows: detached } }))], 50);
    expect(unbound.rows[0]).toMatchObject({ providerDisplayName: "Cloudflare", providerResolved: false, zoneBindingStatus: "detached", propagationStatus: "current" });
  });

  it("rejects a Zone bound on a platform outside ADR-0027", () => {
    for (const providerKind of ["registrar_dns", "custom", "route53"]) {
      const rows = [{ entityId: "plain.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: { providerKind, connectionLabel: "Other", zoneLabel: "plain.test", validationStatus: "verified" }, observation: null }];
      expect(() => parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows } }))).toThrow();
    }
    const observed = [{ entityId: "plain.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: { ...observation, providerKind: "spaceship" } }];
    expect(() => parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows: observed } }))).toThrow();
  });

  it("rejects unknown fields, unordered rows and smuggled Provider identifiers", () => {
    expect(() => parseDnsHealthRead({ ...(read() as object), extra: true })).toThrow();
    const base = read() as { window: { rows: unknown[] } };
    expect(() => parseDnsHealthRead(read({ window: { startIndex: 0, size: 50, rows: [...base.window.rows].reverse() } }))).toThrow();
    const smuggled = [{ entityId: "plain.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: { ...observation, zoneId: "0".repeat(32) } }];
    expect(() => parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows: smuggled } }))).toThrow();
    const control = [{ entityId: "plain.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: { providerKind: "cloudflare", connectionLabel: "Cloud\u0007flare", zoneLabel: "plain.test", validationStatus: "verified" }, observation: null }];
    expect(() => parseDnsHealthRead(read({ totalRows: 1, window: { startIndex: 0, size: 50, rows: control } }))).toThrow();
    expect(() => parseDnsHealthRead(read({ totalRows: 1 }))).toThrow();
  });

  it("rejects counts beyond the workspace", () => {
    for (const counts of [{ assetCount: 1 }, { observedCount: 4 }, { warningCount: 2 }, { delegationIssueCount: 4 }]) {
      expect(() => parseDnsHealthRead(read(counts)), JSON.stringify(counts)).toThrow();
    }
  });

  it("projects one whole page and refuses short pages, gaps or mixed Host generations", () => {
    const first = parseDnsHealthRead(read({ totalRows: 3 }));
    const second = parseDnsHealthRead(read({
      readGeneration: 8,
      totalRows: 3,
      window: { startIndex: 2, size: 50, rows: [{ entityId: "zeta.test", bindable: false, zoneCandidates: [], delegation: null, delegationStatus: "unknown", zoneBinding: null, observation: null }] },
    })) as DnsHealthRead;
    expect(() => projectDnsHealthViewModel([first, second], 3)).toThrow();
    expect(() => projectDnsHealthViewModel([first], 3)).toThrow();
    expect(() => projectDnsHealthViewModel([], 3)).toThrow();
    expect(() => projectDnsHealthViewModel([first, { ...second, observedCount: 0 }], 3)).toThrow();
    expect(projectDnsHealthViewModel([first, { ...second, readGeneration: 7 }], 3).rows).toHaveLength(3);
    // The last page alone may be short; its metrics still describe the whole workspace.
    const last = projectDnsHealthViewModel([{ ...second, readGeneration: 7 }], 2);
    expect(last.rows.map((row) => row.domain)).toEqual(["zeta.test"]);
    expect(last.page).toEqual({ startIndex: 2, size: 2, totalItems: 3 });
    expect(last.metrics).toMatchObject({ observed: 1, unobserved: 2 });
  });
});
