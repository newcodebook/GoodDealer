import {
  createSameOriginAdminClient,
  type AdminBoundaryClient,
  type AdminFetch,
} from "../api/same-origin-admin-client";

export type AdminProbeState = "idle" | "running" | "accepted" | "failed";

export interface AdminAppState {
  readonly phase: "loading" | "denied" | "unavailable" | "invalid" | "verified";
  readonly surface: "admin" | null;
  readonly checking: boolean;
  readonly probeState: AdminProbeState;
}

/**
 * Host-independent controller for the production Admin Web staff boundary.
 * Uses a monotonic generation fence so an older async reply can never overwrite newer state.
 */
export class AdminController {
  readonly #client: AdminBoundaryClient;
  readonly #listeners = new Set<() => void>();
  #state: AdminAppState = {
    phase: "loading",
    surface: null,
    checking: false,
    probeState: "idle",
  };
  #generation = 0;

  constructor(fetchImpl: AdminFetch) {
    this.#client = createSameOriginAdminClient(fetchImpl);
  }

  readonly getState = (): AdminAppState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  async start(): Promise<void> {
    await this.refresh();
  }

  async refresh(): Promise<void> {
    this.#generation += 1;
    const generation = this.#generation;
    this.#update({ checking: true, probeState: "idle" });
    const result = await this.#client.readIdentity();
    if (generation !== this.#generation) return;
    if (result.ok) {
      this.#update({ phase: "verified", surface: result.data.surface, checking: false });
      return;
    }
    this.#update({ phase: result.kind, surface: null, checking: false });
  }

  async validateBoundary(): Promise<void> {
    if (this.#state.phase !== "verified" || this.#state.checking || this.#state.probeState === "running") return;
    const generation = this.#generation;
    this.#update({ probeState: "running" });
    const result = await this.#client.validateBoundary();
    if (generation !== this.#generation) return;
    if (result.ok) {
      this.#update({ probeState: "accepted" });
      return;
    }
    if (result.kind === "denied") {
      this.#generation += 1;
      this.#update({ phase: "denied", surface: null, probeState: "failed" });
      return;
    }
    this.#update({ probeState: "failed" });
  }

  #update(patch: Partial<AdminAppState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}
