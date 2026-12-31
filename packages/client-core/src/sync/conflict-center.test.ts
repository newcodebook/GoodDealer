import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  ValidatingConflictQueryPort,
  conflictCenterReadSchema,
  conflictCenterViewModelSchema,
  conflictResolutionIntentSchema,
  createConflictResolutionIntent,
  parseConflictCenterRead,
  type ConflictCenterRead,
  type ConflictResolvePort,
} from "./conflict-center";

const HASH = "a".repeat(64);

function conflict(overrides: Record<string, unknown> = {}) {
  return {
    candidateId: "candidate-price-1",
    candidateKind: "field_conflict",
    entityDisplay: "example.com",
    fieldPath: "targetPrice",
    group: "price",
    risk: "normal",
    localValue: { currency: "USD", amount: "1200" },
    remoteValue: { currency: "USD", amount: "1100" },
    comparisonServerRevision: 8,
    currentValueHash: HASH,
    status: "pending",
    resolutionAdmission: {
      state: "available",
      candidateId: "candidate-price-1",
      expectedRevision: 8,
      expectedCandidateVersion: 1,
      expectedCurrentValueHash: HASH,
      choices: ["keep_local", "accept_remote"],
    },
    ...overrides,
  };
}

/** Another field's conflict; a deletion is the only kind that offers one choice. */
function fieldConflict(fieldPath: string, localValue: unknown, remoteValue: unknown, overrides: Record<string, unknown> = {}) {
  const deletion = fieldPath === "lifecycleStatus";
  return conflict({
    fieldPath, localValue, remoteValue,
    candidateKind: deletion ? "delete_conflict" : "field_conflict",
    ...(deletion ? { resolutionAdmission: { ...conflict().resolutionAdmission, choices: ["accept_remote"] } } : {}),
    ...overrides,
  });
}

function view(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    kind: "conflict_center",
    readGeneration: 3,
    candidateSetVersion: 4,
    freshness: {
      source: "active_local",
      serverRevision: 8,
      observedAt: "2026-08-17T05:00:00Z",
    },
    conflicts: [conflict()],
    ...overrides,
  };
}

describe("ConflictCenter contract", () => {
  it("parses a strict versioned projection and produces an exact CAS intent", () => {
    const parsed = parseConflictCenterRead(view());
    expect(createConflictResolutionIntent(parsed, "candidate-price-1", "keep_local")).toEqual({
      schemaVersion: 1,
      expectedReadGeneration: 3,
      candidateSetVersion: 4,
      candidateId: "candidate-price-1",
      expectedRevision: 8,
      expectedCandidateVersion: 1,
      expectedCurrentValueHash: HASH,
      choice: "keep_local",
    });
    expectTypeOf<keyof ConflictResolvePort>().toEqualTypeOf<"resolveConflict">();
  });

  it("allows only accept_remote for remote-delete candidates", () => {
    const deletion = (choices: readonly string[]) => conflictCenterReadSchema.safeParse(view({
      conflicts: [fieldConflict("lifecycleStatus", "active", { deletedAt: "2026-08-17T04:00:00Z" }, {
        resolutionAdmission: { ...conflict().resolutionAdmission, choices },
      })],
    })).success;
    expect(deletion(["accept_remote"])).toBe(true);
    expect(deletion(["keep_local"])).toBe(false);
    expect(deletion(["keep_local", "accept_remote"])).toBe(false);
  });

  it.each([
    ["note", "local note", null],
    ["portfolioId", null, "core"],
    ["tags", ["brandable", "short"], []],
    ["targetPrice", { currency: "USD", amount: "1200.5" }, null],
    ["lifecycleStatus", "expired", { deletedAt: null }],
  ])("admits the values the %s field stores", (fieldPath, localValue, remoteValue) => {
    expect(parseConflictCenterRead(view({ conflicts: [fieldConflict(fieldPath, localValue, remoteValue)] })).conflicts[0])
      .toMatchObject({ fieldPath, localValue, remoteValue });
  });

  it.each([
    ["an unknown field", fieldConflict("nameservers", "a", "b")],
    ["another field's value", fieldConflict("note", ["a"], null)],
    ["stored JSON in place of a price", fieldConflict("targetPrice", "{\"currency\":\"USD\",\"amount\":\"1\"}", null)],
    ["an extra price property", fieldConflict("targetPrice", { currency: "USD", amount: "1", token: "x" }, null)],
    ["a non-canonical amount", fieldConflict("targetPrice", { currency: "USD", amount: "1,200" }, null)],
    ["a missing tag list", fieldConflict("tags", null, [])],
    ["too many tags", fieldConflict("tags", Array.from({ length: 129 }, (_, index) => `t${index}`), [])],
    ["an over-long note", fieldConflict("note", "x".repeat(513), null)],
    ["an unknown lifecycle status", fieldConflict("lifecycleStatus", "deleted", { deletedAt: null })],
    ["an extra deletion property", fieldConflict("lifecycleStatus", "active", { deletedAt: null, deviceId: "d" })],
    ["a deletion offered as a field edit", fieldConflict("lifecycleStatus", "active", { deletedAt: null }, { candidateKind: "field_conflict" })],
    ["a field edit offered as a deletion", fieldConflict("note", "a", "b", { candidateKind: "delete_conflict" })],
    ["Host display copy", conflict({ note: "Manual review required" })],
  ])("rejects %s", (_label, item) => {
    expect(conflictCenterReadSchema.safeParse(view({ conflicts: [item] })).success).toBe(false);
  });

  it("counts note characters as the Host does and accepts a full read of the largest conflicts", () => {
    const tags = Array.from({ length: 128 }, (_, index) => `t${index}`);
    const conflicts = Array.from({ length: 1_000 }, (_, index) => {
      const candidateId = `c${index}`;
      const resolutionAdmission = { ...conflict().resolutionAdmission, candidateId };
      return index === 0
        ? fieldConflict("note", "😀".repeat(512), null, { candidateId, resolutionAdmission })
        : fieldConflict("tags", tags, tags, { candidateId, resolutionAdmission });
    });
    expect(parseConflictCenterRead(view({ conflicts })).conflicts).toHaveLength(1_000);
    expect(() => parseConflictCenterRead(view({ conflicts: [...conflicts, conflict({ candidateId: "one-more" })] })))
      .toThrow("invalid conflict center projection");
  });

  it("holds the shown view to the same decision rules", () => {
    const { fieldPath: _fieldPath, localValue: _local, remoteValue: _remote, ...facts } = conflict();
    const shown = { ...facts, fieldDisplay: "Target price", note: "Needs manual review", baseValue: "Not recorded", localValue: "$1,200.00", remoteValue: "$1,100.00" };
    const shownView = (item: Record<string, unknown>) => conflictCenterViewModelSchema.safeParse(view({ schemaVersion: 1, conflicts: [item] })).success;
    expect(shownView(shown)).toBe(true);
    expect(shownView({ ...shown, comparisonServerRevision: 7 })).toBe(false);
    expect(shownView({ ...shown, candidateKind: "delete_conflict" })).toBe(false);
    expect(shownView({ ...shown, localValue: "safe\u202Eevil" })).toBe(false);
    expect(shownView({ ...shown, fieldPath: "targetPrice" })).toBe(false);
  });

  it.each(["local_continuation", "standby_cloud"])("reads a %s projection without any way to resolve it", (source) => {
    const freshness = { source, serverRevision: 8, observedAt: "2026-08-17T05:00:00Z" };
    const readOnly = view({ freshness, conflicts: [conflict({ resolutionAdmission: { state: "unavailable" } })] });
    const parsed = parseConflictCenterRead(readOnly);
    expect(parsed.freshness.source).toBe(source);
    expect(createConflictResolutionIntent(parsed, "candidate-price-1", "keep_local")).toBeNull();
    // An admission on a read-only source is a contradiction, not a choice to hide.
    expect(() => parseConflictCenterRead(view({ freshness }))).toThrow("invalid conflict center projection");
  });

  it("accepts cross-revision open candidates only as stale, unavailable reviews", () => {
    const parsed = parseConflictCenterRead({
      ...view({
        candidateSetVersion: 9,
        freshness: { source: "active_local", serverRevision: 9, observedAt: "2026-08-17T05:00:00Z" },
      }),
      conflicts: [
        conflict({
          candidateId: "candidate-price-old",
          comparisonServerRevision: 8,
          resolutionAdmission: { state: "unavailable" },
          status: "review_stale",
        }),
        conflict({
          candidateId: "candidate-price-current",
          comparisonServerRevision: 9,
          resolutionAdmission: {
            state: "available",
            candidateId: "candidate-price-current",
            expectedRevision: 9,
            expectedCandidateVersion: 1,
            expectedCurrentValueHash: HASH,
            choices: ["keep_local", "accept_remote"],
          },
        }),
      ],
    });

    expect(parsed.conflicts[0]?.status).toBe("review_stale");
    expect(parsed.conflicts[0]?.resolutionAdmission.state).toBe("unavailable");
    expect(createConflictResolutionIntent(parsed, "candidate-price-old", "keep_local")).toBeNull();
    expect(createConflictResolutionIntent(parsed, "candidate-price-current", "keep_local")).not.toBeNull();
  });

  it("requires an explicit candidate version at every resolution boundary", async () => {
    const admissionWithoutCandidateVersion = {
      state: "available",
      candidateId: "candidate-price-1",
      expectedRevision: 8,
      expectedCurrentValueHash: HASH,
      choices: ["keep_local", "accept_remote"],
    };
    const hostileView = view({
      conflicts: [conflict({ resolutionAdmission: admissionWithoutCandidateVersion })],
    });
    expect(conflictCenterReadSchema.safeParse(hostileView).success).toBe(false);

    const port = new ValidatingConflictQueryPort({
      getConflictCenter: vi.fn(async () => hostileView),
    });
    await expect(port.getConflictCenter()).rejects.toThrow("invalid conflict center projection");

    expect(conflictResolutionIntentSchema.safeParse({
      schemaVersion: 1,
      expectedReadGeneration: 3,
      candidateSetVersion: 4,
      candidateId: "candidate-price-1",
      expectedRevision: 8,
      expectedCurrentValueHash: HASH,
      choice: "keep_local",
    }).success).toBe(false);

    const parsed = parseConflictCenterRead(view());
    const forged = {
      ...parsed,
      conflicts: [{
        ...parsed.conflicts[0],
        resolutionAdmission: admissionWithoutCandidateVersion,
      }],
    } as unknown as ConflictCenterRead;
    expect(createConflictResolutionIntent(forged, "candidate-price-1", "keep_local")).toBeNull();

    expect(parsed.conflicts[0]?.resolutionAdmission).toMatchObject({
      state: "available",
      expectedCandidateVersion: 1,
    });
    expect(createConflictResolutionIntent(parsed, "candidate-price-1", "keep_local"))
      .toMatchObject({ expectedCandidateVersion: 1 });
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects actionable candidate-set version %s from Host views and intents",
    async (candidateSetVersion) => {
      const hostileView = view({ candidateSetVersion });
      expect(conflictCenterReadSchema.safeParse(hostileView).success).toBe(false);

      const port = new ValidatingConflictQueryPort({
        getConflictCenter: vi.fn(async () => hostileView),
      });
      await expect(port.getConflictCenter()).rejects.toThrow("invalid conflict center projection");

      expect(conflictResolutionIntentSchema.safeParse({
        schemaVersion: 1,
        expectedReadGeneration: 3,
        candidateSetVersion,
        candidateId: "candidate-price-1",
        expectedRevision: 8,
        expectedCandidateVersion: 1,
        expectedCurrentValueHash: HASH,
        choice: "keep_local",
      }).success).toBe(false);

      const forged = {
        ...parseConflictCenterRead(view()),
        candidateSetVersion,
      } as ConflictCenterRead;
      expect(createConflictResolutionIntent(forged, "candidate-price-1", "keep_local")).toBeNull();
    },
  );

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects actionable expected revision %s from Host views and constructors",
    async (expectedRevision) => {
      const hostileConflict = conflict({
        comparisonServerRevision: expectedRevision,
        resolutionAdmission: {
          state: "available",
          candidateId: "candidate-price-1",
          expectedRevision,
          expectedCandidateVersion: 1,
          expectedCurrentValueHash: HASH,
          choices: ["keep_local", "accept_remote"],
        },
      });
      const hostileView = view({
        freshness: {
          source: "active_local",
          serverRevision: expectedRevision,
          observedAt: "2026-08-17T05:00:00Z",
        },
        conflicts: [hostileConflict],
      });
      const port = new ValidatingConflictQueryPort({
        getConflictCenter: vi.fn(async () => hostileView),
      });
      await expect(port.getConflictCenter()).rejects.toThrow("invalid conflict center projection");

      expect(conflictResolutionIntentSchema.safeParse({
        schemaVersion: 1,
        expectedReadGeneration: 3,
        candidateSetVersion: 4,
        candidateId: "candidate-price-1",
        expectedRevision,
        expectedCandidateVersion: 1,
        expectedCurrentValueHash: HASH,
        choice: "keep_local",
      }).success).toBe(false);

      const base = parseConflictCenterRead(view());
      const current = base.conflicts[0];
      expect(current).toBeDefined();
      const forged = {
        ...base,
        conflicts: [{
          ...current,
          comparisonServerRevision: expectedRevision,
          resolutionAdmission: {
            ...current?.resolutionAdmission,
            state: "available",
            expectedRevision,
          },
        }],
      } as ConflictCenterRead;
      expect(createConflictResolutionIntent(forged, "candidate-price-1", "keep_local")).toBeNull();
    },
  );

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects actionable candidate version %s from Host views and constructors",
    async (expectedCandidateVersion) => {
      const hostileConflict = conflict({
        resolutionAdmission: {
          state: "available",
          candidateId: "candidate-price-1",
          expectedRevision: 8,
          expectedCandidateVersion,
          expectedCurrentValueHash: HASH,
          choices: ["keep_local", "accept_remote"],
        },
      });
      const hostileView = view({ conflicts: [hostileConflict] });
      const port = new ValidatingConflictQueryPort({
        getConflictCenter: vi.fn(async () => hostileView),
      });
      await expect(port.getConflictCenter()).rejects.toThrow("invalid conflict center projection");

      expect(conflictResolutionIntentSchema.safeParse({
        schemaVersion: 1,
        expectedReadGeneration: 3,
        candidateSetVersion: 4,
        candidateId: "candidate-price-1",
        expectedRevision: 8,
        expectedCandidateVersion,
        expectedCurrentValueHash: HASH,
        choice: "keep_local",
      }).success).toBe(false);

      const base = parseConflictCenterRead(view());
      const current = base.conflicts[0];
      expect(current).toBeDefined();
      const forged = {
        ...base,
        conflicts: [{
          ...current,
          resolutionAdmission: {
            ...current?.resolutionAdmission,
            state: "available",
            expectedCandidateVersion,
          },
        }],
      } as ConflictCenterRead;
      expect(createConflictResolutionIntent(forged, "candidate-price-1", "keep_local")).toBeNull();
    },
  );

  it("allows revision-zero empty and non-actionable views without creating authority", () => {
    const empty = parseConflictCenterRead(view({
      candidateSetVersion: 0,
      freshness: {
        source: "active_local",
        serverRevision: 0,
        observedAt: "2026-08-17T05:00:00Z",
      },
      conflicts: [],
    }));
    expect(empty.candidateSetVersion).toBe(0);
    expect(createConflictResolutionIntent(empty, "candidate-price-1", "keep_local")).toBeNull();

    const reviewed = parseConflictCenterRead(view({
      candidateSetVersion: 0,
      freshness: {
        source: "active_local",
        serverRevision: 0,
        observedAt: "2026-08-17T05:00:00Z",
      },
      conflicts: [conflict({
        comparisonServerRevision: 0,
        status: "resolved_local",
        resolutionAdmission: { state: "unavailable" },
      })],
    }));
    expect(createConflictResolutionIntent(reviewed, "candidate-price-1", "keep_local")).toBeNull();
  });

  it("keeps candidate-set CAS exact across refreshed views", () => {
    const first = parseConflictCenterRead(view({ candidateSetVersion: 4 }));
    const refreshed = parseConflictCenterRead(view({ candidateSetVersion: 5 }));
    expect(createConflictResolutionIntent(first, "candidate-price-1", "keep_local"))
      .toMatchObject({ candidateSetVersion: 4 });
    expect(createConflictResolutionIntent(refreshed, "candidate-price-1", "keep_local"))
      .toMatchObject({ candidateSetVersion: 5 });
  });

  it("accepts maximum safe positive actionable CAS values exactly", () => {
    const maximum = parseConflictCenterRead(view({
      candidateSetVersion: Number.MAX_SAFE_INTEGER,
      freshness: {
        source: "active_local",
        serverRevision: Number.MAX_SAFE_INTEGER,
        observedAt: "2026-08-17T05:00:00Z",
      },
      conflicts: [conflict({
        comparisonServerRevision: Number.MAX_SAFE_INTEGER,
        resolutionAdmission: {
          state: "available",
          candidateId: "candidate-price-1",
          expectedRevision: Number.MAX_SAFE_INTEGER,
          expectedCandidateVersion: Number.MAX_SAFE_INTEGER,
          expectedCurrentValueHash: HASH,
          choices: ["keep_local", "accept_remote"],
        },
      })],
    }));
    expect(createConflictResolutionIntent(maximum, "candidate-price-1", "keep_local"))
      .toMatchObject({
        candidateSetVersion: Number.MAX_SAFE_INTEGER,
        expectedRevision: Number.MAX_SAFE_INTEGER,
        expectedCandidateVersion: Number.MAX_SAFE_INTEGER,
      });
  });

  it("rejects accessors without invoking hostile code", () => {
    let invoked = false;
    const hostile = Object.defineProperty({}, "schemaVersion", {
      enumerable: true,
      get() { invoked = true; return 1; },
    });
    expect(() => parseConflictCenterRead(hostile)).toThrow("invalid conflict center projection");
    expect(invoked).toBe(false);
  });

  it.each([
    ["unknown root field", { ...view(), surprise: true }],
    ["unknown schema version", { ...view(), schemaVersion: 999 }],
    ["duplicate candidate id", { ...view(), conflicts: [conflict(), conflict()] }],
    ["stale pending review", { ...view(), freshness: { source: "active_local", serverRevision: 9, observedAt: "2026-08-17T05:00:00Z" } }],
    ["mismatched CAS", { ...view(), conflicts: [conflict({ resolutionAdmission: { state: "available", candidateId: "other", expectedRevision: 8, expectedCandidateVersion: 1, expectedCurrentValueHash: HASH, choices: ["keep_local"] } })] }],
    ["continuation action authority", { ...view(), freshness: { source: "local_continuation", serverRevision: 8, observedAt: "2026-08-17T05:00:00Z" } }],
    ["unknown source", { ...view(), freshness: { source: "standby", serverRevision: 8, observedAt: "2026-08-17T05:00:00Z" } }],
    ["unknown risk", { ...view(), conflicts: [conflict({ risk: "unknown" })] }],
  ])("fails closed for %s", (_label, input) => {
    expect(conflictCenterReadSchema.safeParse(input).success).toBe(false);
  });

  it.each([
    "<img src=x onerror=alert(1)>",
    "safe\u202Eevil",
    "safe\u0000evil",
  ])("rejects unsafe stored display text %j", (payload) => {
    expect(conflictCenterReadSchema.safeParse({
      ...view(),
      conflicts: [fieldConflict("note", payload, null)],
    }).success).toBe(payload.startsWith("<img"));
  });

  it("allows text-looking markup only as bounded text and never interprets it as authority", () => {
    const parsed = parseConflictCenterRead({
      ...view(),
      conflicts: [fieldConflict("note", "<img src=x onerror=alert(1)>", null)],
    });
    expect(parsed.conflicts[0]?.localValue).toBe("<img src=x onerror=alert(1)>");
  });

  it("refuses unavailable manual actions", () => {
    const unavailable = parseConflictCenterRead({
      ...view(),
      conflicts: [conflict({ resolutionAdmission: { state: "unavailable" } })],
    });
    expect(createConflictResolutionIntent(unavailable, "candidate-price-1", "keep_local")).toBeNull();
  });

  it("validates unknown boundary output without retaining untrusted content in errors", async () => {
    const boundary = { getConflictCenter: vi.fn(async () => ({ secretCanary: "do-not-leak" })) };
    const port = new ValidatingConflictQueryPort(boundary);
    await expect(port.getConflictCenter()).rejects.toThrow("invalid conflict center projection");
    await expect(port.getConflictCenter()).rejects.not.toThrow("do-not-leak");
  });

  it("keeps the valid model type exact", () => {
    expectTypeOf(parseConflictCenterRead(view())).toEqualTypeOf<ConflictCenterRead>();
  });
});
