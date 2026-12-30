import {
  ADMIN_PROTOCOL_VERSION,
  adminBoundaryIdentityResponseSchema,
  boundaryAcceptedResponseSchema,
  type AdminBoundaryIdentityResponse,
  type BoundaryAcceptedResponse,
} from "@gooddealer/protocol/admin";

export type AdminBoundaryOutcome<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly kind: "denied" | "invalid" | "unavailable"; readonly httpStatus: number | null };

export interface AdminBoundaryClient {
  readIdentity(): Promise<AdminBoundaryOutcome<AdminBoundaryIdentityResponse>>;
  validateBoundary(): Promise<AdminBoundaryOutcome<BoundaryAcceptedResponse>>;
}

export type AdminFetch = (path: string, init: RequestInit) => Promise<Response>;

const ADMIN_IDENTITY_PATH = "/admin/v1/boundary/identity";
const ADMIN_VALIDATE_PATH = "/admin/v1/boundary/validate";

function parseJsonBody(response: Response): Promise<unknown> {
  return response.json();
}

async function readBoundaryResponse<T>(
  response: Response,
  parse: (value: unknown) => { readonly success: true; readonly data: T } | { readonly success: false },
): Promise<AdminBoundaryOutcome<T>> {
  if (response.redirected) {
    return { ok: false, kind: "unavailable", httpStatus: null };
  }
  if (response.status === 404) {
    return { ok: false, kind: "denied", httpStatus: 404 };
  }
  if (response.status !== 200) {
    return { ok: false, kind: "unavailable", httpStatus: response.status };
  }
  const mediaType = (response.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return { ok: false, kind: "invalid", httpStatus: response.status };
  }
  let raw: unknown;
  try {
    raw = await parseJsonBody(response);
  } catch {
    return { ok: false, kind: "invalid", httpStatus: response.status };
  }
  const parsed = parse(raw);
  if (!parsed.success) {
    return { ok: false, kind: "invalid", httpStatus: response.status };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Same-origin client for the two registered Cloud admin boundary endpoints.
 * Any 404, non-200 status, redirect, network error, or strict schema mismatch fails closed.
 */
export function createSameOriginAdminClient(fetchImpl: AdminFetch): AdminBoundaryClient {
  return {
    async readIdentity() {
      try {
        const response = await fetchImpl(ADMIN_IDENTITY_PATH, {
          method: "GET",
          credentials: "same-origin",
          redirect: "error",
          headers: { accept: "application/json" },
        });
        return await readBoundaryResponse(response, (value) => adminBoundaryIdentityResponseSchema.safeParse(value));
      } catch {
        return { ok: false, kind: "unavailable", httpStatus: null };
      }
    },
    async validateBoundary() {
      try {
        const response = await fetchImpl(ADMIN_VALIDATE_PATH, {
          method: "POST",
          credentials: "same-origin",
          redirect: "error",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: "{}",
        });
        return await readBoundaryResponse(response, (value) => boundaryAcceptedResponseSchema.safeParse(value));
      } catch {
        return { ok: false, kind: "unavailable", httpStatus: null };
      }
    },
  };
}

export const ADMIN_BOUNDARY_PROTOCOL_VERSION = ADMIN_PROTOCOL_VERSION;
