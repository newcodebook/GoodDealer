import { getPresentationCopy, type Locale } from "@gooddealer/i18n";

import type { ShellShortcut } from "../../../app-shell";

/** Keys the library handles itself, for the shell's shortcut overview and the inspector's legend. */
export function assetLibraryShortcuts(locale: Locale): readonly ShellShortcut[] {
  const copy = getPresentationCopy(locale, "assetLibrary");
  return [
    { keys: "I", label: copy.inspectorHintToggle },
    { keys: ["J", "K"], label: copy.inspectorHintStep },
    { keys: "Enter", label: copy.inspectorHintOpen },
  ];
}
