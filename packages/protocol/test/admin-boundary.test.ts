import { describe, expect, it } from "vitest";

import {
  ADMIN_PROTOCOL_VERSION,
  adminBoundaryIdentityResponseSchema,
  boundaryAcceptedResponseSchema,
  boundaryEmptyRequestSchema,
} from "../src/admin";

describe("admin boundary protocol contracts", () => {
  it("pins the admin protocol version and accepts exact boundary payloads", () => {
    expect(ADMIN_PROTOCOL_VERSION).toBe(1);
    expect(boundaryEmptyRequestSchema.safeParse({}).success).toBe(true);
    expect(adminBoundaryIdentityResponseSchema.safeParse({ surface: "admin" }).success).toBe(true);
    expect(boundaryAcceptedResponseSchema.safeParse({ accepted: true }).success).toBe(true);
  });

  it("rejects extra fields, wrong literals, and non-object payloads", () => {
    expect(boundaryEmptyRequestSchema.safeParse({ count: 1 }).success).toBe(false);
    expect(boundaryEmptyRequestSchema.safeParse(null).success).toBe(false);
    expect(adminBoundaryIdentityResponseSchema.safeParse({ surface: "public" }).success).toBe(false);
    expect(adminBoundaryIdentityResponseSchema.safeParse({ surface: "admin", extra: true }).success).toBe(false);
    expect(adminBoundaryIdentityResponseSchema.safeParse("admin").success).toBe(false);
    expect(boundaryAcceptedResponseSchema.safeParse({ accepted: false }).success).toBe(false);
    expect(boundaryAcceptedResponseSchema.safeParse({ accepted: true, reason: "ok" }).success).toBe(false);
    expect(boundaryAcceptedResponseSchema.safeParse(undefined).success).toBe(false);
  });
});
