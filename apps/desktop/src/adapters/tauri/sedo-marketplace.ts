import { invoke } from "@tauri-apps/api/core";
import {
  parseSedoListingWriteApproval,
  parseSedoListingWritePreview,
  parseSedoListingWriteStatus,
  parseSedoMarketplaceStatus,
  sedoListingWriteApproveRequestSchema,
  sedoListingWritePreviewRequestSchema,
  sedoListingWriteStatusRequestSchema,
  sedoMarketplaceIntentSchema,
  type SedoListingWritePort,
  type SedoMarketplacePort,
} from "@gooddealer/client-core";

export function createSedoMarketplacePort(): SedoMarketplacePort {
  return {
    async status() {
      return parseSedoMarketplaceStatus(await invoke("sedo_marketplace_status"));
    },
    async submit(intent) {
      const parsed = sedoMarketplaceIntentSchema.safeParse(intent);
      if (!parsed.success) throw new TypeError("invalid Sedo seller portfolio intent");
      const wire = new TextEncoder().encode(JSON.stringify(parsed.data));
      await invoke("sedo_marketplace_submit", wire);
    },
  };
}

export function createSedoListingWritePort(): SedoListingWritePort {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  return {
    async preview(intent) {
      const request = sedoListingWritePreviewRequestSchema.parse(intent);
      const preview = parseSedoListingWritePreview(await invoke("sedo_listing_write_preview", bytes(request)));
      const expected = new Map(request.items.map(item => [item.domain, item]));
      if (
        preview.connectionId !== request.connectionId
        || preview.action !== request.action
        || preview.items.length !== expected.size
        || preview.items.some(item => !expected.has(item.domain))
      ) {
        throw new TypeError("Sedo write preview does not match request");
      }
      return preview;
    },
    async approve(intent) {
      return parseSedoListingWriteApproval(await invoke("sedo_listing_write_approve",
        bytes(sedoListingWriteApproveRequestSchema.parse(intent))));
    },
    async status(intent) {
      const request = sedoListingWriteStatusRequestSchema.parse(intent);
      const status = parseSedoListingWriteStatus(await invoke("sedo_listing_write_status", bytes(request)));
      if (request.planId !== null && status.plan?.planId !== request.planId) {
        throw new TypeError("Sedo write status does not match request");
      }
      return status;
    },
  };
}
