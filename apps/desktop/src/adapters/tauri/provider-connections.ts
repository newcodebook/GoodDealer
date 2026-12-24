import { invoke } from "@tauri-apps/api/core";
import {
  normalizeProviderRuntimeErrorCode,
  parseProviderConnectionMutationResponse,
  parseProviderConnectionRefreshResponse,
  parseProviderConnectionStatusResponse,
  parseProviderDomainObserveResponse,
  providerConnectionConnectRequestSchema,
  providerConnectionRefreshRequestSchema,
  providerConnectionRevokeRequestSchema,
  providerConnectionRotateRequestSchema,
  providerDomainObserveRequestSchema,
  type ProviderConnectionsPort,
  type ProviderRuntimeErrorCode,
} from "@gooddealer/client-core";

/** Closed Host error raised by V2 Provider or Workflow IPC commands. */
export class ProviderCommandError extends Error {
  readonly code: ProviderRuntimeErrorCode;

  constructor(code: ProviderRuntimeErrorCode) {
    super(code);
    this.name = "ProviderCommandError";
    this.code = code;
  }
}

export function encodeV2WireJson(payload: object): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(payload));
}

export function rethrowV2CommandError(error: unknown): never {
  const code = normalizeProviderRuntimeErrorCode(error);
  if (code !== null) {
    throw new ProviderCommandError(code);
  }
  throw error instanceof TypeError ? error : new TypeError("provider command rejected");
}

/** Creates the narrow Tauri V2 adapter for unified Provider connection lifecycle and single-domain observation. */
export function createProviderConnectionsPort(): ProviderConnectionsPort {
  return {
    async status() {
      try {
        return parseProviderConnectionStatusResponse(await invoke<unknown>("provider_connection_status"));
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async connect(request) {
      const parsed = providerConnectionConnectRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid provider connect request");
      }
      try {
        const wire = await invoke<unknown>("provider_connection_connect", encodeV2WireJson(parsed.data));
        return parseProviderConnectionMutationResponse(wire).connection;
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async rotate(request) {
      const parsed = providerConnectionRotateRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid provider rotate request");
      }
      try {
        const wire = await invoke<unknown>("provider_connection_rotate", encodeV2WireJson(parsed.data));
        return parseProviderConnectionMutationResponse(wire).connection;
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async refresh(request = {}) {
      const parsed = providerConnectionRefreshRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid provider refresh request");
      }
      try {
        const wire = await invoke<unknown>("provider_connection_refresh", encodeV2WireJson(parsed.data));
        return parseProviderConnectionRefreshResponse(wire).refreshedCount;
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async revoke(request) {
      const parsed = providerConnectionRevokeRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid provider revoke request");
      }
      try {
        const wire = await invoke<unknown>("provider_connection_revoke", encodeV2WireJson(parsed.data));
        return parseProviderConnectionMutationResponse(wire).connection;
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },

    async observeDomain(request) {
      const parsed = providerDomainObserveRequestSchema.safeParse({
        schemaVersion: 2,
        ...request,
      });
      if (!parsed.success) {
        throw new TypeError("invalid domain observe request");
      }
      try {
        const wire = await invoke<unknown>("provider_domain_observe", encodeV2WireJson(parsed.data));
        return parseProviderDomainObserveResponse(wire).observed;
      } catch (error) {
        return rethrowV2CommandError(error);
      }
    },
  };
}
