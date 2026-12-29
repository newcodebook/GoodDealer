import { describe, expect, it } from "vitest";
import type { QueryResult, QueryResultRow } from "pg";

import type { TenantTransaction } from "../src/db/index";
import { PostgresMutationAuthority } from "../src/modules/devices/postgres-mutation-authority";

interface RecordedQuery {
  readonly text: string;
  readonly values: readonly unknown[];
}

function queryResult<Row extends QueryResultRow>(
  rows: Row[],
  rowCount = rows.length,
): QueryResult<Row> {
  return { command: "SELECT", oid: 0, fields: [], rows, rowCount } as unknown as QueryResult<Row>;
}

function mockTransaction(options: {
  readonly workspaceId?: string;
  readonly accountRowCount?: number;
  readonly bindingStatus?: "bound" | "removed" | null;
  readonly allocationSource?: "desktop_login" | "device_switch";
  readonly allocationWorkspaceId?: string | null;
  readonly allocationWorkflowId?: string | null;
  readonly isDefaultWorkspace?: boolean;
  readonly currentLeaseDeviceId?: string | null;
  readonly historicalRowCount?: number;
} = {}): TenantTransaction & { readonly recorded: RecordedQuery[] } {
  const workspaceId = options.workspaceId ?? "workspace-default";
  const allocationSource = options.allocationSource ?? "desktop_login";
  const allocationWorkspaceId = options.allocationWorkspaceId ?? null;
  const allocationWorkflowId = options.allocationWorkflowId ?? null;
  const isDefaultWorkspace = options.isDefaultWorkspace ?? true;
  const currentLeaseDeviceId = options.currentLeaseDeviceId === undefined ? "device-1" : options.currentLeaseDeviceId;
  const historicalRowCount = options.historicalRowCount ?? 1;
  const recorded: RecordedQuery[] = [];

  return {
    scope: { accountId: "account-1", workspaceId },
    recorded,
    async query<Row extends QueryResultRow = QueryResultRow>(
      text: string,
      values: readonly unknown[] = [],
    ): Promise<QueryResult<Row>> {
      recorded.push({ text, values });
      if (text.includes("FROM device_account_states")) {
        const count = options.accountRowCount ?? 1;
        return queryResult(count === 1 ? ([{}] as Row[]) : [], count);
      }
      if (text.includes("FROM device_bindings")) {
        const rows = options.bindingStatus === null
          ? []
          : ([{ status: options.bindingStatus ?? "bound" }] as unknown as Row[]);
        return queryResult(rows);
      }
      if (text.includes("SELECT lease.device_id, lease.lease_epoch")) {
        const admittedByWorkspace = allocationWorkspaceId === values[1];
        const admitsLoginClause = text.includes("allocation.allocation_source = 'desktop_login'")
          && text.includes("allocation.workspace_id IS NULL")
          && text.includes("allocation.workflow_id IS NULL")
          && text.includes("workspace_account_bindings")
          && text.includes("owner_kind = 'account'")
          && text.includes("role = 'default_owner'")
          && text.includes("is_default");
        const admittedByLogin = admitsLoginClause
          && allocationSource === "desktop_login"
          && allocationWorkspaceId === null
          && allocationWorkflowId === null
          && isDefaultWorkspace
          && workspaceId === values[1];
        if (!admittedByWorkspace && !admittedByLogin || currentLeaseDeviceId === null) {
          return queryResult([], 0);
        }
        return queryResult([{ device_id: currentLeaseDeviceId, lease_epoch: "1" }] as unknown as Row[]);
      }
      if (text.includes("SELECT 1") && text.includes("FROM device_active_leases")) {
        const admittedByWorkspace = allocationWorkspaceId === values[3];
        const admitsLoginClause = text.includes("allocation.allocation_source = 'desktop_login'")
          && text.includes("allocation.workspace_id IS NULL")
          && text.includes("allocation.workflow_id IS NULL")
          && text.includes("workspace_account_bindings")
          && text.includes("owner_kind = 'account'")
          && text.includes("role = 'default_owner'")
          && text.includes("is_default");
        const admittedByLogin = admitsLoginClause
          && allocationSource === "desktop_login"
          && allocationWorkspaceId === null
          && allocationWorkflowId === null
          && isDefaultWorkspace
          && workspaceId === values[3];
        const count = admittedByWorkspace || admittedByLogin ? historicalRowCount : 0;
        return queryResult(count === 1 ? ([{}] as Row[]) : [], count);
      }
      throw new Error(`unexpected query in test: ${text}`);
    },
  };
}

describe("PostgresMutationAuthority", () => {
  const authority = new PostgresMutationAuthority();

  it("admits a bound active device holding a desktop_login allocation for the account default workspace", async () => {
    const tx = mockTransaction({
      allocationSource: "desktop_login",
      allocationWorkspaceId: null,
      allocationWorkflowId: null,
      isDefaultWorkspace: true,
      currentLeaseDeviceId: "device-1",
    });

    await expect(
      authority.lockAndValidateActiveLease(tx, { sourceDeviceId: "device-1", activeLeaseEpoch: 1 }),
    ).resolves.toBe(true);

    expect(tx.recorded).toHaveLength(4);
    expect(tx.recorded[2]!.values).toEqual(["account-1", "workspace-default"]);
    expect(tx.recorded[3]!.values).toEqual(["account-1", "device-1", 1, "workspace-default"]);
  });

  it("admits a workspace-scoped device_switch allocation without requiring desktop_login", async () => {
    const tx = mockTransaction({
      workspaceId: "workspace-switch",
      allocationSource: "device_switch",
      allocationWorkspaceId: "workspace-switch",
      allocationWorkflowId: "wf-1",
      isDefaultWorkspace: false,
      currentLeaseDeviceId: "device-1",
    });

    await expect(
      authority.lockAndValidateActiveLease(tx, { sourceDeviceId: "device-1", activeLeaseEpoch: 2 }),
    ).resolves.toBe(true);
  });

  it("rejects a desktop_login allocation when the tenant workspace is not the account default workspace", async () => {
    const tx = mockTransaction({
      workspaceId: "workspace-foreign",
      allocationSource: "desktop_login",
      allocationWorkspaceId: null,
      allocationWorkflowId: null,
      isDefaultWorkspace: false,
      currentLeaseDeviceId: "device-1",
    });

    await expect(
      authority.lockAndValidateActiveLease(tx, { sourceDeviceId: "device-1", activeLeaseEpoch: 1 }),
    ).resolves.toBe(false);
    expect(tx.recorded).toHaveLength(3);
  });

  it.each([
    ["empty device id", { sourceDeviceId: "", activeLeaseEpoch: 1 }],
    ["control char device id", { sourceDeviceId: "dev\u00001", activeLeaseEpoch: 1 }],
    ["zero lease epoch", { sourceDeviceId: "device-1", activeLeaseEpoch: 0 }],
    ["non-integer lease epoch", { sourceDeviceId: "device-1", activeLeaseEpoch: 1.5 }],
  ])("rejects invalid input (%s) before querying Postgres", async (_label, input) => {
    const tx = mockTransaction();
    await expect(authority.lockAndValidateActiveLease(tx, input)).resolves.toBe(false);
    expect(tx.recorded).toHaveLength(0);
  });

  it("fails closed when account state, bound device, active lease holder, or historical lease fails", async () => {
    await expect(
      authority.lockAndValidateActiveLease(
        mockTransaction({ accountRowCount: 0 }),
        { sourceDeviceId: "device-1", activeLeaseEpoch: 1 },
      ),
    ).resolves.toBe(false);

    await expect(
      authority.lockAndValidateActiveLease(
        mockTransaction({ bindingStatus: "removed" }),
        { sourceDeviceId: "device-1", activeLeaseEpoch: 1 },
      ),
    ).resolves.toBe(false);

    await expect(
      authority.lockAndValidateActiveLease(
        mockTransaction({ currentLeaseDeviceId: "device-2" }),
        { sourceDeviceId: "device-1", activeLeaseEpoch: 1 },
      ),
    ).resolves.toBe(false);

    await expect(
      authority.lockAndValidateActiveLease(
        mockTransaction({ historicalRowCount: 0 }),
        { sourceDeviceId: "device-1", activeLeaseEpoch: 1 },
      ),
    ).resolves.toBe(false);
  });
});
