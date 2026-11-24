import { z } from "zod";
import { canonicalUtcTimestamp } from "@gooddealer/protocol/wire";
import { connectionLabelSchema } from "../connections/connection-label";
import { canonicalDomainNameSchema, copyPlainData } from "../portfolio/index";

const reference = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const itemState = z.enum(["awaiting_approval", "queued", "outcome_unknown", "removed", "failed_final"]);
const planState = z.enum(["awaiting_approval", "expired", "executing", "completed", "partially_failed"]);

export const sellerHubDelistPreviewRequestSchema = z.object({
  schemaVersion: z.literal(1), connectionId: reference,
  domains: z.array(canonicalDomainNameSchema).min(1).max(500),
}).strict().refine(({ domains }) => new Set(domains).size === domains.length);
export const sellerHubDelistApproveSchema = z.object({ schemaVersion: z.literal(1), planId: reference, planHash: hash }).strict();
export const sellerHubDelistStatusRequestSchema = z.object({ schemaVersion: z.literal(1), planId: reference.nullable() }).strict();

const item = z.object({
  domain: canonicalDomainNameSchema,
  state: itemState,
  reason: z.enum(["read_failed", "postcondition_pending", "precondition_changed", "connection_changed", "provider_state_blocked"]).nullable(),
  retryAt: canonicalUtcTimestamp.nullable(),
}).strict();
export const sellerHubDelistPreviewSchema = z.object({
  schemaVersion: z.literal(1), connectionId: reference, planId: reference, planHash: hash,
  expiresAt: canonicalUtcTimestamp, domains: z.array(canonicalDomainNameSchema).min(1).max(500),
}).strict();
export const sellerHubDelistPlanSchema = z.object({
  planId: reference, planHash: hash, connectionId: reference, expiresAt: canonicalUtcTimestamp,
  state: planState, items: z.array(item).min(1).max(500),
}).strict()
  .refine(({ items }) => new Set(items.map(row => row.domain)).size === items.length)
  .refine(({ state, items }) => state === "completed"
    ? items.every(item => item.state === "removed")
    : state === "partially_failed" || items.every(item => item.state !== "removed"));
const summary = z.object({ planId: reference, connectionLabel: connectionLabelSchema, createdAt: canonicalUtcTimestamp }).strict();
export const sellerHubDelistStatusSchema = z.object({
  schemaVersion: z.literal(1), executionAvailable: z.boolean(), recent: z.array(summary).max(20), plan: sellerHubDelistPlanSchema.nullable(),
}).strict();
export const sellerHubDelistApprovalSchema = z.object({ schemaVersion: z.literal(1), operationId: reference }).strict();

export type SellerHubDelistPreviewRequest = z.infer<typeof sellerHubDelistPreviewRequestSchema>;
export type SellerHubDelistPreview = z.infer<typeof sellerHubDelistPreviewSchema>;
export type SellerHubDelistPlan = z.infer<typeof sellerHubDelistPlanSchema>;
export type SellerHubDelistStatus = z.infer<typeof sellerHubDelistStatusSchema>;
export interface SellerHubDelistPort {
  preview(request: SellerHubDelistPreviewRequest): Promise<SellerHubDelistPreview>;
  approve(request: z.infer<typeof sellerHubDelistApproveSchema>): Promise<z.infer<typeof sellerHubDelistApprovalSchema>>;
  status(request: z.infer<typeof sellerHubDelistStatusRequestSchema>): Promise<SellerHubDelistStatus>;
}
export const parseSellerHubDelistPreview = (value: unknown) => sellerHubDelistPreviewSchema.parse(copyPlainData(value));
export const parseSellerHubDelistApproval = (value: unknown) => sellerHubDelistApprovalSchema.parse(copyPlainData(value));
export const parseSellerHubDelistStatus = (value: unknown) => sellerHubDelistStatusSchema.parse(copyPlainData(value));
