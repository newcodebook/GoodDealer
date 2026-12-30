import { ADMIN_PROTOCOL_VERSION } from "@gooddealer/protocol/admin";

export {
  createSameOriginAdminClient,
  type AdminBoundaryClient,
  type AdminBoundaryOutcome,
  type AdminFetch,
} from "./api/same-origin-admin-client";

export const adminWebBoundary = { protocolVersion: ADMIN_PROTOCOL_VERSION } as const;
