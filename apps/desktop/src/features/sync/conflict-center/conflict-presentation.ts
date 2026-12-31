import type { ConflictCenterRead, ConflictCenterViewModel, ConflictReadItem } from "@gooddealer/client-core";
import { formatDate, formatMoney, getPresentationCopy, type DesktopCopy, type Locale } from "@gooddealer/i18n";

type ConflictCopy = DesktopCopy["conflictCenter"];
type FieldText = Pick<ConflictCenterViewModel["conflicts"][number], "fieldDisplay" | "localValue" | "remoteValue">;
type TargetPrice = Extract<ConflictReadItem, { readonly fieldPath: "targetPrice" }>["localValue"];
type LifecycleStatus = Extract<ConflictReadItem, { readonly fieldPath: "lifecycleStatus" }>["localValue"];

/** The view model shows at most this many UTF-16 code units per value. */
const displayLimit = 512;

function text(value: string | null, copy: ConflictCopy): string {
  const shown = value?.trim() ?? "";
  if (shown === "") return copy.emptyValue;
  if (shown.length <= displayLimit) return shown;
  // Clip on whole code points so a surrogate pair is never split, leaving room for the ellipsis.
  let clipped = "";
  for (const character of shown) {
    if (clipped.length + character.length > displayLimit - 1) break;
    clipped += character;
  }
  return `${clipped}…`;
}

/**
 * Keeps the full currency symbol and every stored decimal: two prices that differ only in currency
 * ("$100" and "CA$100") or past the cent must not look equal while the person decides between them.
 */
function price(locale: Locale, value: TargetPrice, copy: ConflictCopy): string {
  return value === null ? copy.emptyValue : formatMoney(locale, value.amount, value.currency, { maximumFractionDigits: 8 });
}

function lifecycle(status: LifecycleStatus, copy: ConflictCopy): string {
  switch (status) {
    case "active": return copy.lifecycleActive;
    case "expired": return copy.lifecycleExpired;
    case "sold": return copy.lifecycleSold;
    case "dropped": return copy.lifecycleDropped;
    case "archived": return copy.lifecycleArchived;
  }
}

function deletion(locale: Locale, deletedAt: string | null, copy: ConflictCopy): string {
  if (deletedAt === null) return copy.deletedValue;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return copy.deletedOnValue.replace("{date}", formatDate(locale, Date.parse(deletedAt), { dateStyle: "medium", timeZone }));
}

function fieldText(locale: Locale, item: ConflictReadItem, copy: ConflictCopy): FieldText {
  switch (item.fieldPath) {
    case "note":
      return { fieldDisplay: copy.fieldNote, localValue: text(item.localValue, copy), remoteValue: text(item.remoteValue, copy) };
    case "portfolioId":
      return { fieldDisplay: copy.fieldPortfolio, localValue: text(item.localValue, copy), remoteValue: text(item.remoteValue, copy) };
    case "tags":
      return { fieldDisplay: copy.fieldTags, localValue: text(item.localValue.join(", "), copy), remoteValue: text(item.remoteValue.join(", "), copy) };
    case "targetPrice":
      return { fieldDisplay: copy.fieldTargetPrice, localValue: price(locale, item.localValue, copy), remoteValue: price(locale, item.remoteValue, copy) };
    case "lifecycleStatus":
      return { fieldDisplay: copy.fieldLifecycle, localValue: lifecycle(item.localValue, copy), remoteValue: deletion(locale, item.remoteValue.deletedAt, copy) };
  }
}

/**
 * Turns the Host's typed conflict read into the text one locale shows. It changes only labels and
 * formats; the facts a decision binds to pass through untouched. The Host records no base value for
 * a conflict, so the base column says so.
 */
export function presentConflictCenter(locale: Locale, read: ConflictCenterRead): ConflictCenterViewModel {
  const copy = getPresentationCopy(locale, "conflictCenter");
  return {
    ...read,
    schemaVersion: 1,
    conflicts: read.conflicts.map((item) => ({
      candidateId: item.candidateId,
      candidateKind: item.candidateKind,
      entityDisplay: item.entityDisplay,
      group: item.group,
      risk: item.risk,
      comparisonServerRevision: item.comparisonServerRevision,
      currentValueHash: item.currentValueHash,
      status: item.status,
      resolutionAdmission: item.resolutionAdmission,
      note: copy.manualReview,
      baseValue: copy.baseNotRecorded,
      ...fieldText(locale, item, copy),
    })),
  };
}
