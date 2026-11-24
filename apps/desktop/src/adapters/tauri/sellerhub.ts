import { invoke } from "@tauri-apps/api/core";
import {
  parseSellerHubBinPriceApproval, parseSellerHubBinPricePlan, parseSellerHubBinPriceStatus,
  parseSellerHubStatus, sellerHubBinPriceApproveSchema, sellerHubBinPricePreviewSchema,
  sellerHubBinPriceStatusRequestSchema, sellerHubIntentSchema,
  parseSellerHubCreatePreview, parseSellerHubCreateStatus, sellerHubCreateApproveSchema,
  sellerHubCreateRequestSchema, sellerHubCreateStatusRequestSchema,
  parseSellerHubDnsOperation, parseSellerHubDnsPreview, parseSellerHubDnsStatus,
  sellerHubDnsApproveSchema, sellerHubDnsRequestSchema, type SellerHubDnsPort,
  type SellerHubBinPricePort, type SellerHubCreatePort, type SellerHubPort,
  parseSellerHubDelistApproval, parseSellerHubDelistPreview, parseSellerHubDelistStatus,
  sellerHubDelistApproveSchema, sellerHubDelistPreviewRequestSchema, sellerHubDelistStatusRequestSchema,
  type SellerHubDelistPort,
} from "@gooddealer/client-core";

export function createSellerHubPort(): SellerHubPort {
  return {
    async status() {
      return parseSellerHubStatus(await invoke("sellerhub_status"));
    },
    async submit(intent) {
      const parsed = sellerHubIntentSchema.safeParse(intent);
      if (!parsed.success) throw new TypeError("invalid SellerHub intent");
      const wire = new TextEncoder().encode(JSON.stringify(parsed.data));
      await invoke("sellerhub_submit", wire);
    },
  };
}

export function createSellerHubDelistPort(): SellerHubDelistPort {
  const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  return {
    async preview(request) {
      const input = sellerHubDelistPreviewRequestSchema.parse(request);
      const plan = parseSellerHubDelistPreview(await invoke("sellerhub_delist_preview", body(input)));
      if (plan.connectionId !== input.connectionId || plan.domains.length !== input.domains.length
        || plan.domains.some((domain, index) => domain !== [...input.domains].sort()[index])) {
        throw new TypeError("SellerHub delist preview does not match request");
      }
      return plan;
    },
    async approve(request) {
      return parseSellerHubDelistApproval(await invoke("sellerhub_delist_approve", body(sellerHubDelistApproveSchema.parse(request))));
    },
    async status(request) {
      const input = sellerHubDelistStatusRequestSchema.parse(request);
      const status = parseSellerHubDelistStatus(await invoke("sellerhub_delist_status", body(input)));
      if (input.planId !== null && status.plan?.planId !== input.planId) throw new TypeError("SellerHub delist status does not match request");
      return status;
    },
  };
}

export function createSellerHubBinPricePort(): SellerHubBinPricePort {
  const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  return {
    async preview(request) {
      const input = sellerHubBinPricePreviewSchema.parse(request);
      const plan = parseSellerHubBinPricePlan(await invoke("sellerhub_bin_price_preview", body(input)));
      const targets = new Map(input.items.map(item => [item.domain, item.priceCents]));
      if (plan.state !== "awaiting_approval" || input.connectionId !== plan.connectionId
        || plan.items.length !== targets.size || plan.items.some(item => targets.get(item.domain) !== item.priceCents))
        throw new TypeError("SellerHub preview does not match request");
      return plan;
    },
    async approve(request) {
      return parseSellerHubBinPriceApproval(await invoke("sellerhub_bin_price_approve", body(sellerHubBinPriceApproveSchema.parse(request))));
    },
    async status(request) {
      const input = sellerHubBinPriceStatusRequestSchema.parse(request);
      const status = parseSellerHubBinPriceStatus(await invoke("sellerhub_bin_price_status", body(input)));
      if (input.planId !== null && input.planId !== status.plan?.planId)
        throw new TypeError("SellerHub status does not match request");
      return status;
    },
  };
}

export function createSellerHubCreatePort(): SellerHubCreatePort {
  const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  return {
    async preview(request) {
      const input = sellerHubCreateRequestSchema.parse(request);
      const plan = parseSellerHubCreatePreview(await invoke("sellerhub_create_preview", body(input)));
      const targets = new Map(input.items.map(item => [item.domain, item.priceCents]));
      if (plan.connectionId !== input.connectionId || plan.items.length !== targets.size
        || plan.items.some(item => targets.get(item.domain) !== item.priceCents)) {
        throw new TypeError("SellerHub creation preview does not match request");
      }
      return plan;
    },
    async approve(request) {
      return parseSellerHubBinPriceApproval(await invoke("sellerhub_create_approve", body(sellerHubCreateApproveSchema.parse(request))));
    },
    async status(request) {
      const input = sellerHubCreateStatusRequestSchema.parse(request);
      const status = parseSellerHubCreateStatus(await invoke("sellerhub_create_status", body(input)));
      if ((status.plan?.preview.planId ?? null) !== input.planId) {
        throw new TypeError("SellerHub creation status does not match request");
      }
      return status;
    },
  };
}

export function createSellerHubDnsPort(): SellerHubDnsPort {
  const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  return {
    async preview(request) {
      const input = sellerHubDnsRequestSchema.parse(request);
      const result = parseSellerHubDnsPreview(await invoke("sellerhub_dns_preview", body(input)));
      if (result.parentPlanId !== input.parentPlanId || result.domain !== input.domain) {
        throw new TypeError("SellerHub DNS preview does not match request");
      }
      return result;
    },
    async approve(request) {
      const input = sellerHubDnsApproveSchema.parse(request);
      return parseSellerHubDnsOperation(await invoke("sellerhub_dns_approve", body(input)));
    },
    async status(request) {
      const input = sellerHubDnsRequestSchema.parse(request);
      const view = parseSellerHubDnsStatus(await invoke("sellerhub_dns_status", body(input)));
      if (view.progress && (view.progress.plan.parentPlanId !== input.parentPlanId || view.progress.plan.domain !== input.domain)) {
        throw new TypeError("SellerHub DNS status does not match request");
      }
      return view;
    },
  };
}
