import { parseConflictCenterRead, parseConflictCenterViewModel, type ConflictCenterRead } from "@gooddealer/client-core";
import { formatDate, type Locale } from "@gooddealer/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConflictCenter, presentConflictCenter } from "./index";

const hash = "c".repeat(64);
const deletedAt = "2026-12-01T12:00:00Z";

function read(...fields: readonly { readonly fieldPath: string; readonly localValue: unknown; readonly remoteValue: unknown }[]): ConflictCenterRead {
  return parseConflictCenterRead({
    schemaVersion: 2, kind: "conflict_center", readGeneration: 2, candidateSetVersion: 9,
    freshness: { source: "active_local", serverRevision: 9, observedAt: "2026-12-20T06:02:00Z" },
    conflicts: fields.map((field, index) => {
      const deleted = field.fieldPath === "lifecycleStatus";
      const candidateId = `c${index}`;
      return {
        candidateId, candidateKind: deleted ? "delete_conflict" : "field_conflict", entityDisplay: "north.capital",
        group: field.fieldPath === "targetPrice" ? "price" : "sales_status", risk: deleted ? "high" : "normal",
        comparisonServerRevision: 9, currentValueHash: hash, status: "pending",
        resolutionAdmission: { state: "available", candidateId, expectedRevision: 9, expectedCandidateVersion: 1, expectedCurrentValueHash: hash, choices: deleted ? ["accept_remote"] : ["keep_local", "accept_remote"] },
        ...field,
      };
    }),
  });
}

const everyField = read(
  { fieldPath: "note", localValue: "call the buyer", remoteValue: null },
  { fieldPath: "portfolioId", localValue: null, remoteValue: "core" },
  { fieldPath: "tags", localValue: ["brandable", "short"], remoteValue: [] },
  { fieldPath: "targetPrice", localValue: { currency: "USD", amount: "4500" }, remoteValue: { currency: "CNY", amount: "32000.5" } },
  { fieldPath: "lifecycleStatus", localValue: "active", remoteValue: { deletedAt } },
);
const shown = (locale: Locale, value: ConflictCenterRead) => presentConflictCenter(locale, value).conflicts
  .map(({ fieldDisplay, baseValue, localValue, remoteValue }) => [fieldDisplay, baseValue, localValue, remoteValue]);
const day = (locale: Locale) => formatDate(locale, Date.parse(deletedAt), { dateStyle: "medium", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });

describe("conflict presentation", () => {
  it("names every field and formats its values in English", () => {
    expect(shown("en-US", everyField)).toEqual([
      ["Note", "Not recorded", "call the buyer", "(empty)"],
      ["Portfolio", "Not recorded", "(empty)", "core"],
      ["Tags", "Not recorded", "brandable, short", "(empty)"],
      ["Target price", "Not recorded", "$4,500.00", "CN¥32,000.50"],
      ["Domain status", "Not recorded", "Active", `Deleted ${day("en-US")}`],
    ]);
  });

  it("names every field and formats its values in Simplified Chinese", () => {
    expect(shown("zh-CN", everyField)).toEqual([
      ["备注", "未记录", "call the buyer", "（空）"],
      ["组合", "未记录", "（空）", "core"],
      ["标签", "未记录", "brandable, short", "（空）"],
      ["目标价", "未记录", "US$4,500.00", "¥32,000.50"],
      ["域名状态", "未记录", "持有中", `已于 ${day("zh-CN")} 删除`],
    ]);
  });

  it("never renders stored JSON, a field path or Host copy", () => {
    for (const locale of ["en-US", "zh-CN"] as const) {
      const html = renderToStaticMarkup(<ConflictCenter locale={locale} view={presentConflictCenter(locale, everyField)} onResolve={() => undefined} />);
      expect(html).not.toMatch(/targetPrice|portfolioId|lifecycleStatus|deletedAt|&quot;(?:currency|amount|active)/u);
      expect(html).not.toContain("[]");
    }
  });

  it("keeps prices apart that differ only in currency or past the cent", () => {
    const [currency, fraction] = presentConflictCenter("en-US", read(
      { fieldPath: "targetPrice", localValue: { currency: "USD", amount: "100" }, remoteValue: { currency: "CAD", amount: "100" } },
      { fieldPath: "targetPrice", localValue: { currency: "USD", amount: "0.001" }, remoteValue: { currency: "USD", amount: "0.00100001" } },
    )).conflicts;
    expect([currency?.localValue, currency?.remoteValue]).toEqual(["$100.00", "CA$100.00"]);
    expect([fraction?.localValue, fraction?.remoteValue]).toEqual(["$0.001", "$0.00100001"]);
  });

  it("stays a valid view for blank and oversized values and leaves the decision facts untouched", () => {
    const source = read(
      { fieldPath: "note", localValue: "  ", remoteValue: "😀".repeat(512) },
      { fieldPath: "tags", localValue: Array.from({ length: 128 }, (_, index) => `${index}`.padStart(64, "t")), remoteValue: [] },
    );
    const view = presentConflictCenter("en-US", source);

    expect(parseConflictCenterViewModel(view)).toEqual(view);
    expect(view.conflicts[0]?.localValue).toBe("(empty)");
    expect(view.conflicts[0]?.remoteValue).toBe(`${"😀".repeat(255)}…`);
    expect(view.conflicts[1]?.localValue.endsWith("…")).toBe(true);
    expect(view.conflicts.map(({ resolutionAdmission, currentValueHash }) => ({ resolutionAdmission, currentValueHash })))
      .toEqual(source.conflicts.map(({ resolutionAdmission, currentValueHash }) => ({ resolutionAdmission, currentValueHash })));
  });
});
