export const ADMIN_PROTOCOL_VERSION = 1 as const;

export {
  adminBoundaryIdentityResponseSchema,
  boundaryAcceptedResponseSchema,
  boundaryEmptyRequestSchema,
  type AdminBoundaryIdentityResponse,
  type BoundaryAcceptedResponse,
  type BoundaryEmptyRequest,
} from "../wire/transport-error";
