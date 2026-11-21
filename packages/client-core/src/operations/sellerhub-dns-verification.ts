import { z } from "zod";
import { canonicalUtcTimestamp } from "@gooddealer/protocol/wire";
import { connectionLabelSchema } from "../connections/connection-label";
import { canonicalDomainNameSchema, copyPlainData } from "../portfolio/index";
import { sellerHubCreateApproveSchema } from "./sellerhub-create";

const reference = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const owner = z.string().min(1).max(253).refine(name => name.split(".").every(label =>
  /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/u.test(label),
));

export const sellerHubDnsRequestSchema = z.object({
  schemaVersion: z.literal(1),
  parentPlanId: reference,
  domain: canonicalDomainNameSchema,
}).strict();
export const sellerHubDnsApproveSchema = sellerHubCreateApproveSchema;

const preview = sellerHubDnsRequestSchema.extend({
  planId: reference,
  planHash: z.string().regex(/^[0-9a-f]{64}$/u),
  dnsConnectionLabel: connectionLabelSchema,
  expiresAt: canonicalUtcTimestamp,
  owners: z.array(owner).min(1).max(10),
}).strict().refine(plan => plan.owners.every((name, index) =>
  (name === plan.domain || name.endsWith(`.${plan.domain}`))
  && (index === 0 || plan.owners[index - 1]! <= name),
));
const record = z.object({
  owner,
  state: z.enum(["preview", "queued", "running", "waiting_remote", "succeeded", "failed_final", "cancelled"]),
  reason: z.enum(["matching_dns_configuration", "delegation_mismatch", "dns_preflight_unavailable", "dispatch_outcome_unknown", "verification_option_changed", "approval_superseded", "listing_verified", "scope_changed"]).nullable(),
}).strict().refine(entry => {
  switch (entry.state) {
    case "preview":
    case "running":
      return entry.reason === null;
    case "queued":
      return entry.reason === null || entry.reason === "dns_preflight_unavailable";
    case "succeeded":
      return entry.reason === "matching_dns_configuration";
    case "failed_final":
      return entry.reason === "delegation_mismatch" || entry.reason === "verification_option_changed";
    case "cancelled":
      return entry.reason === "approval_superseded" || entry.reason === "listing_verified" || entry.reason === "scope_changed";
    case "waiting_remote":
      return entry.reason === "dispatch_outcome_unknown" || entry.reason === "delegation_mismatch";
  }
});
const progress = z.object({
  plan: preview,
  phase: z.enum(["awaiting_approval", "expired", "executing", "paused", "completed"]),
  records: z.array(record).min(1).max(10),
}).strict().refine(view => {
  const pending = view.phase === "awaiting_approval" || view.phase === "expired";
  const completed = view.records.every(entry => entry.state === "succeeded" || entry.state === "failed_final" || entry.state === "cancelled");
  return view.records.length === view.plan.owners.length && (view.phase === "completed") === completed
    && (view.phase !== "paused" || view.records.some(entry => entry.state === "running" || entry.state === "waiting_remote"))
    && view.records.every((entry, index) => entry.owner === view.plan.owners[index] && (entry.state === "preview") === pending);
});
const status = z.object({
  schemaVersion: z.literal(1),
  canPrepare: z.boolean(),
  progress: progress.nullable(),
}).strict();

export type SellerHubDnsRequest = z.infer<typeof sellerHubDnsRequestSchema>;
export type SellerHubDnsPreview = z.infer<typeof preview>;
export type SellerHubDnsStatus = z.infer<typeof status>;

export interface SellerHubDnsPort {
  preview(request: SellerHubDnsRequest): Promise<SellerHubDnsPreview>;
  approve(request: z.infer<typeof sellerHubDnsApproveSchema>): Promise<string>;
  status(request: SellerHubDnsRequest): Promise<SellerHubDnsStatus>;
}

export const parseSellerHubDnsPreview = (value: unknown) => preview.parse(copyPlainData(value));
export const parseSellerHubDnsStatus = (value: unknown) => status.parse(copyPlainData(value));
export const parseSellerHubDnsOperation = (value: unknown) => reference.parse(value);
