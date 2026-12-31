import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { Dialog, Kbd } from "@gooddealer/ui";

import type { ShellNavigationSection, ShellShortcut } from "./shell-contract";

export interface ShortcutsDialogProps {
  readonly locale: Locale;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly commandKey: string;
  readonly navigation: readonly ShellNavigationSection[];
  /** Keys that only the current page answers to. */
  readonly pageShortcuts: readonly ShellShortcut[];
}

/**
 * Every shortcut the window answers to. Destinations come from the live navigation, so a route this
 * workspace does not offer is never advertised.
 */
export function ShortcutsDialog({ locale, open, onClose, commandKey, navigation, pageShortcuts }: ShortcutsDialogProps) {
  const copy = getPresentationCopy(locale, "shell");
  const destinations = navigation.flatMap((section) => section.items.flatMap((item) => item.shortcut === undefined ? [] : [{ keys: item.shortcut, label: item.label }]));
  const groups: readonly { readonly label: string; readonly items: readonly ShellShortcut[] }[] = [
    {
      label: copy.shortcutsGeneral,
      items: [
        { keys: commandKey, label: copy.shortcutOpenCommands },
        { keys: "/", label: copy.shortcutSearchPage },
        { keys: "?", label: copy.shortcutShowHelp },
        { keys: "Esc", label: copy.shortcutCloseLayer },
      ],
    },
    { label: copy.shortcutsThisPage, items: pageShortcuts },
    {
      label: copy.shortcutsLists,
      items: [
        { keys: ["↑", "↓"], label: copy.shortcutMoveRow },
        { keys: ["Home", "End"], label: copy.shortcutEdgeRow },
        { keys: "Enter", label: copy.shortcutOpenRow },
      ],
    },
    { label: copy.shortcutsNavigation, items: destinations },
  ];
  return (
    <Dialog open={open} onClose={onClose} title={copy.shortcutsTitle} width={640} closeLabel={copy.commandHintClose}>
      <div className="gd-desktop-shell-shortcuts">
        {groups.filter((group) => group.items.length > 0).map((group) => (
          <section key={group.label}>
            <h3 className="gd-t-label">{group.label}</h3>
            <dl>
              {group.items.map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd><Kbd keys={item.keys} /></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
