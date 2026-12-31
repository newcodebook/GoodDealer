import { z } from "zod";

import { canonicalMoneyViewSchema, lifecycleStatusSchema } from "../portfolio/view-models";

/** Most conflicts one read carries, and most tags one asset holds; both match the Host. */
const conflictLimit = 1_000;
const conflictTagLimit = 128;
const identifierSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);
const unsafeDisplayCharacter = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const safeDisplayTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !unsafeDisplayCharacter.test(value), "display text contains control characters");
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveSafeIntegerSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const valueHashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const canonicalUtcTimestampSchema = z.iso.datetime({ offset: false, precision: 0 });

/** Only `active_local` can grant a resolution; the other two sources are read-only. */
export const conflictQuerySourceSchema = z.enum([
  "active_local",
  "local_continuation",
  "standby_cloud",
]);
export const conflictRiskSchema = z.enum(["normal", "high", "safety_priority"]);
export const conflictGroupSchema = z.enum(["price", "dns", "sales_status"]);
export const conflictStatusSchema = z.enum([
  "pending",
  "review_stale",
  "resolved_local",
  "resolved_remote",
]);
export const conflictCandidateKindSchema = z.enum(["field_conflict", "delete_conflict"]);
export const conflictResolutionChoiceSchema = z.enum([
  "keep_local",
  "accept_remote",
]);

const unavailableResolutionSchema = z
  .object({ state: z.literal("unavailable") })
  .strict();
const availableResolutionSchema = z
  .object({
    state: z.literal("available"),
    candidateId: identifierSchema,
    expectedRevision: positiveSafeIntegerSchema,
    expectedCandidateVersion: positiveSafeIntegerSchema,
    expectedCurrentValueHash: valueHashSchema,
    choices: z.array(conflictResolutionChoiceSchema).min(1).max(2),
  })
  .strict()
  .superRefine((admission, context) => {
    if (new Set(admission.choices).size !== admission.choices.length) {
      context.addIssue({ code: "custom", path: ["choices"], message: "resolution choices must be unique" });
    }
  });

/** What a decision binds to: the same facts in the Host read and in the view built from it. */
const conflictDecisionShape = {
  candidateId: identifierSchema,
  entityDisplay: safeDisplayTextSchema,
  group: conflictGroupSchema,
  risk: conflictRiskSchema,
  comparisonServerRevision: revisionSchema,
  currentValueHash: valueHashSchema,
  status: conflictStatusSchema,
  resolutionAdmission: z.discriminatedUnion("state", [
    unavailableResolutionSchema,
    availableResolutionSchema,
  ]),
};
const conflictDecisionSchema = z.object({ ...conflictDecisionShape, candidateKind: conflictCandidateKindSchema });
type ConflictDecision = z.infer<typeof conflictDecisionSchema>;

function checkConflictDecision(item: ConflictDecision, context: z.RefinementCtx): void {
  const admission = item.resolutionAdmission;
  if (admission.state === "available") {
    if (item.status !== "pending") {
      context.addIssue({ code: "custom", path: ["resolutionAdmission"], message: "only pending conflicts can be resolved" });
    }
    if (item.candidateKind === "delete_conflict" &&
        (admission.choices.length !== 1 || admission.choices[0] !== "accept_remote")) {
      context.addIssue({ code: "custom", path: ["resolutionAdmission", "choices"], message: "delete conflicts allow accept_remote only" });
    }
    if (
      admission.candidateId !== item.candidateId ||
      admission.expectedRevision !== item.comparisonServerRevision ||
      admission.expectedCandidateVersion < 1 ||
      admission.expectedCurrentValueHash !== item.currentValueHash
    ) {
      context.addIssue({ code: "custom", path: ["resolutionAdmission"], message: "resolution admission must bind the compared value" });
    }
  }
}

/** The Host clips and cleans value text; like the Host, this counts Unicode scalar values. */
const conflictTextSchema = (maximum: number) => z.string().refine(
  (value) => Array.from(value).length <= maximum && !unsafeDisplayCharacter.test(value),
  "conflict text is unsafe or too long",
);
const conflictNoteSchema = conflictTextSchema(512).nullable();
const conflictPortfolioIdSchema = conflictTextSchema(160).nullable();
const conflictTagsSchema = z.array(conflictTextSchema(64)).max(conflictTagLimit).readonly();
const conflictMoneySchema = canonicalMoneyViewSchema.nullable();
const fieldConflictShape = { ...conflictDecisionShape, candidateKind: z.literal("field_conflict") };

/** Each field admits only the values it can store; the Renderer adds labels and formats. */
export const conflictReadItemSchema = z
  .discriminatedUnion("fieldPath", [
    z.object({ ...fieldConflictShape, fieldPath: z.literal("note"), localValue: conflictNoteSchema, remoteValue: conflictNoteSchema }).strict(),
    z.object({ ...fieldConflictShape, fieldPath: z.literal("portfolioId"), localValue: conflictPortfolioIdSchema, remoteValue: conflictPortfolioIdSchema }).strict(),
    z.object({ ...fieldConflictShape, fieldPath: z.literal("tags"), localValue: conflictTagsSchema, remoteValue: conflictTagsSchema }).strict(),
    z.object({ ...fieldConflictShape, fieldPath: z.literal("targetPrice"), localValue: conflictMoneySchema, remoteValue: conflictMoneySchema }).strict(),
    z.object({
      ...conflictDecisionShape,
      candidateKind: z.literal("delete_conflict"),
      fieldPath: z.literal("lifecycleStatus"),
      localValue: lifecycleStatusSchema,
      remoteValue: z.object({ deletedAt: canonicalUtcTimestampSchema.nullable() }).strict(),
    }).strict(),
  ])
  .superRefine(checkConflictDecision);

export const conflictItemSchema = z
  .object({
    ...conflictDecisionShape,
    candidateKind: conflictCandidateKindSchema.default("field_conflict"),
    fieldDisplay: safeDisplayTextSchema,
    note: safeDisplayTextSchema,
    baseValue: safeDisplayTextSchema,
    localValue: safeDisplayTextSchema,
    remoteValue: safeDisplayTextSchema,
  })
  .strict()
  .superRefine(checkConflictDecision);

const conflictCenterShape = {
  kind: z.literal("conflict_center"),
  readGeneration: revisionSchema,
  candidateSetVersion: revisionSchema,
  freshness: z
    .object({
      source: conflictQuerySourceSchema,
      serverRevision: revisionSchema,
      observedAt: canonicalUtcTimestampSchema,
    })
    .strict(),
};
const conflictCenterDecisionSchema = z.object({ ...conflictCenterShape, conflicts: z.array(conflictDecisionSchema).readonly() });

function checkConflictCenter(view: z.infer<typeof conflictCenterDecisionSchema>, context: z.RefinementCtx): void {
  const ids = view.conflicts.map(({ candidateId }) => candidateId);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", path: ["conflicts"], message: "conflict candidate ids must be unique" });
  }
  if (
    view.candidateSetVersion === 0 &&
    view.conflicts.some((item) =>
      item.status === "pending" && item.resolutionAdmission.state === "available"
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ["candidateSetVersion"],
      message: "an actionable conflict set requires a positive version",
    });
  }
  view.conflicts.forEach((item, index) => {
    if (item.comparisonServerRevision > view.freshness.serverRevision) {
      context.addIssue({ code: "custom", path: ["conflicts", index, "comparisonServerRevision"], message: "comparison cannot be from a future revision" });
    }
    if (item.status === "pending" && item.comparisonServerRevision !== view.freshness.serverRevision) {
      context.addIssue({ code: "custom", path: ["conflicts", index, "status"], message: "a stale comparison requires renewed review" });
    }
    if (view.freshness.source !== "active_local" && item.resolutionAdmission.state === "available") {
      context.addIssue({ code: "custom", path: ["conflicts", index, "resolutionAdmission"], message: "non-Active projections cannot grant resolution authority" });
    }
  });
}

/** The Host's conflict read: typed field values, without labels or formatted text. */
export const conflictCenterReadSchema = z
  .object({
    schemaVersion: z.literal(2),
    ...conflictCenterShape,
    conflicts: z.array(conflictReadItemSchema).max(conflictLimit),
  })
  .strict()
  .superRefine(checkConflictCenter);

/** The conflict center as shown: one localized label and formatted text per value. */
export const conflictCenterViewModelSchema = z
  .object({
    schemaVersion: z.literal(1),
    ...conflictCenterShape,
    conflicts: z.array(conflictItemSchema).max(conflictLimit),
  })
  .strict()
  .superRefine(checkConflictCenter);

export const conflictResolutionIntentSchema = z
  .object({
    schemaVersion: z.literal(1),
    expectedReadGeneration: revisionSchema,
    candidateSetVersion: positiveSafeIntegerSchema,
    candidateId: identifierSchema,
    expectedRevision: positiveSafeIntegerSchema,
    expectedCandidateVersion: positiveSafeIntegerSchema,
    expectedCurrentValueHash: valueHashSchema,
    choice: conflictResolutionChoiceSchema,
  })
  .strict();

export const conflictResolutionReceiptSchema = z
  .object({
    schemaVersion: z.literal(1),
    readGeneration: revisionSchema,
    enqueuedForSync: z.boolean(),
  })
  .strict();

export type ConflictQuerySource = z.infer<typeof conflictQuerySourceSchema>;
export type ConflictRisk = z.infer<typeof conflictRiskSchema>;
export type ConflictGroup = z.infer<typeof conflictGroupSchema>;
export type ConflictStatus = z.infer<typeof conflictStatusSchema>;
export type ConflictResolutionChoice = z.infer<typeof conflictResolutionChoiceSchema>;
export type ConflictReadItem = z.infer<typeof conflictReadItemSchema>;
export type ConflictCenterRead = z.infer<typeof conflictCenterReadSchema>;
export type ConflictItem = z.infer<typeof conflictItemSchema>;
export type ConflictCenterViewModel = z.infer<typeof conflictCenterViewModelSchema>;
export type ConflictResolutionIntent = z.infer<typeof conflictResolutionIntentSchema>;
export type ConflictResolutionReceipt = z.infer<typeof conflictResolutionReceiptSchema>;

export interface ConflictQueryBoundary {
  getConflictCenter(): Promise<unknown>;
}

export interface ConflictQueryPort {
  getConflictCenter(): Promise<ConflictCenterRead>;
}

export interface ConflictResolvePort {
  resolveConflict(intent: ConflictResolutionIntent): Promise<ConflictResolutionReceipt>;
}

export function parseConflictCenterRead(input: unknown): ConflictCenterRead {
  const parsed = conflictCenterReadSchema.safeParse(copyConflictWire(input));
  if (!parsed.success) throw new TypeError("invalid conflict center projection");
  return parsed.data;
}

export function parseConflictCenterViewModel(input: unknown): ConflictCenterViewModel {
  const parsed = conflictCenterViewModelSchema.safeParse(copyConflictWire(input));
  if (!parsed.success) throw new TypeError("invalid conflict center projection");
  return parsed.data;
}

export function parseConflictResolutionReceipt(input: unknown): ConflictResolutionReceipt {
  const parsed = conflictResolutionReceiptSchema.safeParse(copyConflictWire(input));
  if (!parsed.success) throw new TypeError("invalid conflict resolution receipt");
  return parsed.data;
}

/**
 * Copied values allowed per read. A conflict has at most 32 besides its tags, so every read within
 * the schema's own limits fits and only an oversized one is refused before validation.
 */
const conflictNodeLimit = (conflictLimit + 1) * (32 + 2 * conflictTagLimit);

function copyConflictWire(input: unknown, depth = 0, budget = { nodes: 0 }): unknown {
  budget.nodes += 1;
  if (depth > 8 || budget.nodes > conflictNodeLimit) throw new TypeError("invalid conflict center projection");
  if (input === null || typeof input !== "object") return input;
  if (Object.getPrototypeOf(input) !== Object.prototype && !Array.isArray(input)) {
    throw new TypeError("invalid conflict center projection");
  }
  if (Object.getOwnPropertySymbols(input).length !== 0) throw new TypeError("invalid conflict center projection");
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Array.isArray(input)) {
    if (Object.keys(descriptors).some((key) => key !== "length" && !/^(0|[1-9][0-9]*)$/u.test(key))) {
      throw new TypeError("invalid conflict center projection");
    }
    const copied: unknown[] = [];
    for (let index = 0; index < input.length; index += 1) {
      const descriptor = descriptors[String(index)];
      if (descriptor === undefined || !("value" in descriptor)) throw new TypeError("invalid conflict center projection");
      copied.push(copyConflictWire(descriptor.value, depth + 1, budget));
    }
    return copied;
  }
  const copied: Record<string, unknown> = {};
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!("value" in descriptor)) throw new TypeError("invalid conflict center projection");
    copied[key] = copyConflictWire(descriptor.value, depth + 1, budget);
  }
  return copied;
}

export class ValidatingConflictQueryPort implements ConflictQueryPort {
  readonly #boundary: ConflictQueryBoundary;

  constructor(boundary: ConflictQueryBoundary) {
    this.#boundary = boundary;
  }

  async getConflictCenter(): Promise<ConflictCenterRead> {
    return parseConflictCenterRead(await this.#boundary.getConflictCenter());
  }
}

/** Binds a decision to the Host read it was made on, never to the text shown for it. */
export function createConflictResolutionIntent(
  view: ConflictCenterRead,
  candidateId: string,
  choice: ConflictResolutionChoice,
): ConflictResolutionIntent | null {
  if (view.freshness.source !== "active_local") return null;
  if (!positiveSafeIntegerSchema.safeParse(view.candidateSetVersion).success) return null;
  const item = view.conflicts.find((candidate) => candidate.candidateId === candidateId);
  if (item?.status !== "pending" || item.resolutionAdmission.state !== "available") return null;
  if (
    !positiveSafeIntegerSchema.safeParse(item.resolutionAdmission.expectedRevision).success ||
    !positiveSafeIntegerSchema.safeParse(item.resolutionAdmission.expectedCandidateVersion).success
  ) return null;
  if (!item.resolutionAdmission.choices.includes(choice)) return null;
  return conflictResolutionIntentSchema.parse({
    schemaVersion: 1,
    expectedReadGeneration: view.readGeneration,
    candidateSetVersion: view.candidateSetVersion,
    candidateId: item.resolutionAdmission.candidateId,
    expectedRevision: item.resolutionAdmission.expectedRevision,
    expectedCandidateVersion: item.resolutionAdmission.expectedCandidateVersion,
    expectedCurrentValueHash: item.resolutionAdmission.expectedCurrentValueHash,
    choice,
  });
}
