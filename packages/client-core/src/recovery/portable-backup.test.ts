import { expect, it } from "vitest";

import { parsePortableBackupResult, portableBackupIntentSchema } from "./portable-backup";

it("uses a bounded import intent and rejects response counts or fields outside the preview", () => {
  const planId = "portable-import-0123456789abcdef0123456789abcdef";
  const apply = { action: "apply_import", planId };
  expect(portableBackupIntentSchema.parse(apply)).toEqual(apply);
  expect(portableBackupIntentSchema.safeParse({ ...apply, entityId: "extra.example" }).success).toBe(false);
  expect(portableBackupIntentSchema.safeParse({ ...apply, planId: planId.replace("-import", "") }).success).toBe(false);

  const preview = {
    state: "import_preview",
    planId,
    additions: 1,
    filled: 0,
    restorableCredentials: 0,
    total: 1,
    next: null,
    rows: [{ entityId: "approved.example", disposition: "add" }],
  };
  expect(parsePortableBackupResult(preview)).toEqual(preview);
  const { filled: _, ...addOnly } = preview;
  expect(parsePortableBackupResult(addOnly)).toEqual(preview);
  const { restorableCredentials: __, ...withoutRestorable } = preview;
  expect(parsePortableBackupResult(withoutRestorable)).toEqual(preview);
  expect(() => parsePortableBackupResult({ ...preview, additions: 0 })).toThrow();
  expect(() => parsePortableBackupResult({ ...preview, next: "approved.example" })).toThrow();
  expect(() => parsePortableBackupResult({ ...preview, recoveryMaterial: "native-only" })).toThrow();
  const fill = { entityId: "approved.example", note: "restored", portfolioId: null, tags: [], targetPrice: null };
  const merge = {
    ...preview,
    additions: 0,
    filled: 1,
    rows: [{ entityId: "approved.example", disposition: "fill_missing_fields", fill }],
  };
  expect(parsePortableBackupResult(merge)).toEqual(merge);
  expect(() => parsePortableBackupResult({ ...merge, additions: 1 })).toThrow();
  expect(() => parsePortableBackupResult({
    ...merge,
    rows: [{ ...merge.rows[0], fill: { ...fill, entityId: "wrong.example" } }],
  })).toThrow();
  expect(() => parsePortableBackupResult({
    ...merge,
    rows: [{ ...merge.rows[0], fill: { ...fill, note: null } }],
  })).toThrow();
  expect(parsePortableBackupResult({ state: "import_applied", additions: 0, filled: 1 }))
    .toEqual({ state: "import_applied", additions: 0, filled: 1 });

  // ADR-0037: V3 credential vault metadata and strict secret-field rejection.
  const createWithCreds = { action: "create", locale: "zh-CN", includeProviderCredentials: true };
  expect(portableBackupIntentSchema.parse(createWithCreds)).toEqual(createWithCreds);
  expect(portableBackupIntentSchema.safeParse({ ...createWithCreds, apiKey: "secret" }).success).toBe(false);

  const previewWithCreds = { action: "preview_import", viewId: "portable-0123456789abcdef0123456789abcdef", restoreProviderCredentials: true };
  expect(portableBackupIntentSchema.parse(previewWithCreds)).toEqual(previewWithCreds);

  const openedWithConns = {
    state: "opened",
    viewId: "portable-0123456789abcdef0123456789abcdef",
    createdAt: "2026-12-25T00:00:00Z",
    rows: [],
    next: null,
    connections: [{ platform: "cloudflare", displayLabel: "Main CF", roles: ["dns", "registrar"], hasCredential: true }],
  };
  expect(parsePortableBackupResult(openedWithConns)).toEqual(openedWithConns);
  expect(() => parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], credentialPayload: "leak" }],
  })).toThrow();
  expect(() => parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], apiKey: "leak" }],
  })).toThrow();

  const credentialOnlyApplied = {
    state: "import_applied",
    additions: 0,
    filled: 0,
    providerRestore: { restored: 1, alreadyConnected: 2, failed: [{ platform: "aliyun", displayLabel: "Ali", reason: "credential_rejected" }] },
  };
  expect(parsePortableBackupResult(credentialOnlyApplied)).toEqual(credentialOnlyApplied);
  expect(() => parsePortableBackupResult({ state: "import_applied", additions: 0, filled: 0 })).toThrow();

  // ADR-0037 alignment: 60-unit CJK labels (180 UTF-8 bytes) pass; >120 UTF-16, Cf bidi, and
  // unimplemented launch platforms are rejected consistently with Host vault_port.rs.
  const cjk60 = "中文账号".repeat(15);
  expect(cjk60.length).toBe(60);
  expect(parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], displayLabel: cjk60 }],
  })).toMatchObject({ connections: [{ displayLabel: cjk60 }] });
  for (const badLabel of ["a".repeat(121), "bad\u202Ertl", "bad\u200Bzwsp"]) {
    expect(() => parsePortableBackupResult({
      ...openedWithConns,
      connections: [{ ...openedWithConns.connections[0], displayLabel: badLabel }],
    })).toThrow();
    expect(() => parsePortableBackupResult({
      ...credentialOnlyApplied,
      providerRestore: {
        ...credentialOnlyApplied.providerRestore,
        failed: [{ platform: "aliyun", displayLabel: badLabel, reason: "credential_rejected" }],
      },
    })).toThrow();
  }
  expect(parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], platform: "namecheap" }],
  })).toMatchObject({ connections: [{ platform: "namecheap" }] });
  expect(parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], platform: "ename" }],
  })).toMatchObject({ connections: [{ platform: "ename" }] });
  expect(parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], platform: "22cn" }],
  })).toMatchObject({ connections: [{ platform: "22cn" }] });
  expect(() => parsePortableBackupResult({
    ...openedWithConns,
    connections: [{ ...openedWithConns.connections[0], platform: "dynadot" }],
  })).toThrow();
  expect(() => parsePortableBackupResult({
    ...credentialOnlyApplied,
    providerRestore: {
      ...credentialOnlyApplied.providerRestore,
      failed: [{ platform: "dynadot", displayLabel: "DD", reason: "input_rejected" }],
    },
  })).toThrow();
});
