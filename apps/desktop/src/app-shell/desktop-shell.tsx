import { formatDate, formatNumber, getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  AppShell,
  CommandMenu,
  IconButton,
  Kbd,
  KeyboardIcon,
  KeyValueList,
  KeyValueRow,
  NavigationRail,
  RefreshCwIcon,
  SearchIcon,
  StatusBar,
  StatusDot,
  ToastRegion,
  Toolbar,
  XIcon,
  type CommandMenuItem,
  type NavigationRailSection,
  type ToastItem,
} from "@gooddealer/ui";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { NativeWindow } from "./native-window";
import type { DesktopShellStatus, ShellCommand, ShellDevice, ShellNavigationSection, ShellShortcut, ShellWindowFrame } from "./shell-contract";
import { ShortcutsDialog } from "./shortcuts-dialog";
import "./desktop-shell.css";

export interface DesktopShellProps {
  readonly locale: Locale;
  readonly title: string;
  readonly crumb?: string;
  readonly onCrumbClick?: () => void;
  readonly navigation: readonly ShellNavigationSection[];
  readonly activeNavigationId?: string;
  readonly onNavigate?: (id: string) => void;
  readonly status: DesktopShellStatus;
  readonly windowFrame: ShellWindowFrame;
  readonly commands?: readonly ShellCommand[];
  readonly commandQuery?: string;
  readonly onCommandQueryChange?: (query: string) => void;
  readonly onCommand?: (id: string) => void;
  readonly shortcuts?: Readonly<Record<string, () => void>>;
  /** Keys the current page handles itself, listed in the shortcut overview. */
  readonly pageShortcuts?: readonly ShellShortcut[];
  readonly toasts?: readonly ToastItem[];
  readonly onDismissToast?: (id: string) => void;
  readonly onRefresh?: () => void;
  readonly refreshing?: boolean;
  readonly banner?: ReactNode;
  readonly children?: ReactNode;
}

/**
 * Shell width tiers (see brand/guidelines/window-sizing.html). Below 1080 the navigation collapses to
 * the icon rail and the status bar keeps its core segments; from 1320 it shows every segment.
 */
const compactWidth = 1080;
const wideWidth = 1320;
const secondaryWidth = compactWidth;
const tertiaryWidth = wideWidth;

function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(1280);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measured = element.getBoundingClientRect().width;
    if (measured > 0) setWidth(measured);
  }, []);
  useEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return target.closest('[contenteditable="true"]') !== null;
}

/** The shell's own command; it opens a window-level layer, so the host never sees it. */
const shortcutsCommandKey = "shell:shortcuts";

/** Native desktop shell: title bar, rail, command toolbar, and the terminal-style status ledger. */
export function DesktopShell({
  locale,
  title,
  crumb,
  onCrumbClick,
  navigation,
  activeNavigationId,
  onNavigate,
  status,
  windowFrame,
  commands = [],
  commandQuery,
  onCommandQueryChange,
  onCommand,
  shortcuts,
  pageShortcuts = [],
  toasts = [],
  onDismissToast,
  onRefresh,
  refreshing = false,
  banner,
  children,
}: DesktopShellProps) {
  const copy = getPresentationCopy(locale, "shell");
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const [commandOpen, setCommandOpen] = useState(false);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const telemetryPopoverRef = useRef<HTMLDivElement>(null);
  const telemetryTriggerRef = useRef<HTMLButtonElement>(null);
  const pendingChordRef = useRef<{ readonly key: string; readonly expiresAt: number } | null>(null);
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;
  const commandOpenRef = useRef(commandOpen);
  commandOpenRef.current = commandOpen;
  const telemetryOpenRef = useRef(telemetryOpen);
  telemetryOpenRef.current = telemetryOpen;
  const onCommandQueryChangeRef = useRef(onCommandQueryChange);
  onCommandQueryChangeRef.current = onCommandQueryChange;
  const compact = width < compactWidth;
  const shortcut = windowFrame.platform === "macos" ? copy.commandShortcut : "Ctrl K";

  const closeCommandMenu = () => {
    setCommandOpen(false);
    onCommandQueryChangeRef.current?.("");
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        pendingChordRef.current = null;
        setTelemetryOpen(false);
        setShortcutsOpen(false);
        setCommandOpen((open) => {
          if (open) onCommandQueryChangeRef.current?.("");
          return !open;
        });
        return;
      }

      if (commandOpenRef.current) return;

      if (event.key === "Escape" && telemetryOpenRef.current) {
        event.preventDefault();
        setTelemetryOpen(false);
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (isEditableElement(event.target)) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], dialog[open]') !== null) return;
      if (typeof document !== "undefined" && document.querySelector('[role="dialog"], dialog[open]') !== null) return;

      const lower = event.key.toLowerCase();
      if (pendingChordRef.current !== null) {
        const chord = pendingChordRef.current;
        pendingChordRef.current = null;
        if (Date.now() <= chord.expiresAt) {
          const handler = shortcutsRef.current?.[`${chord.key}+${lower}`];
          if (handler !== undefined) {
            event.preventDefault();
            handler();
            return;
          }
        }
      }

      if (event.key === "?") {
        event.preventDefault();
        setTelemetryOpen(false);
        setShortcutsOpen(true);
        return;
      }

      if (event.key === "/") {
        event.preventDefault();
        const searchInput = rootRef.current?.querySelector<HTMLInputElement>(
          "main input[type='search'], main input[data-shortcut-search='true'], main .gd-toolbar input:not([type='checkbox']):not([type='radio'])",
        );
        if (searchInput && !searchInput.disabled) {
          searchInput.focus();
          searchInput.select();
          return;
        }
        const searchShortcut = shortcutsRef.current?.["/"];
        if (searchShortcut !== undefined) {
          searchShortcut();
          return;
        }
        setTelemetryOpen(false);
        setCommandOpen(true);
        return;
      }

      if (lower === "g" && shortcutsRef.current !== undefined && Object.keys(shortcutsRef.current).some((key) => key.startsWith("g+"))) {
        pendingChordRef.current = { key: "g", expiresAt: Date.now() + 1000 };
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rootRef]);

  useEffect(() => {
    if (!telemetryOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!(event.target instanceof Node)) return;
      if (telemetryPopoverRef.current?.contains(event.target) || telemetryTriggerRef.current?.contains(event.target)) return;
      setTelemetryOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [telemetryOpen]);

  const railSections: NavigationRailSection[] = navigation.map((section) => ({
    key: section.id,
    ...(section.label === undefined ? {} : { label: section.label }),
    ...(section.placement === undefined ? {} : { placement: section.placement }),
    items: section.items.map((item) => ({
      key: item.id,
      label: item.label,
      textLabel: item.label,
      icon: item.icon,
      ...(item.count === undefined ? {} : { count: item.count }),
      ...(item.tone === undefined ? {} : { tone: item.tone }),
      ...(item.shortcut === undefined ? {} : { shortcut: item.shortcut }),
    })),
  }));

  const commandItems: CommandMenuItem[] = commands.map((command) => ({
    key: command.id,
    label: command.label,
    textValue: command.textValue ?? command.label,
    ...(command.meta === undefined ? {} : { meta: command.meta }),
    ...(command.shortcut === undefined ? {} : { shortcut: command.shortcut }),
    ...(command.icon === undefined ? {} : { icon: command.icon }),
    ...(command.group === undefined ? {} : { group: command.group }),
  }));
  if (commandItems.length > 0) {
    commandItems.push({
      key: shortcutsCommandKey,
      label: copy.shortcutsTitle,
      textValue: copy.shortcutsTitle,
      icon: <KeyboardIcon />,
      shortcut: ["?"],
      group: copy.commandGroupActions,
    });
  }

  return (
    <div ref={rootRef} className="gd-desktop-shell">
      <NativeWindow
        locale={locale}
        windowFrame={windowFrame}
        context={`${copy.personalWorkspace} · ${title}`}
        footer={(
          <ShellStatusBar
            locale={locale}
            status={status}
            width={width}
            telemetryOpen={telemetryOpen}
            triggerRef={telemetryTriggerRef}
            onToggleTelemetry={() => setTelemetryOpen((open) => !open)}
          />
        )}
      >
        <AppShell
          navigation={(
            <NavigationRail
              sections={railSections}
              collapsed={compact}
              {...(activeNavigationId === undefined ? {} : { activeKey: activeNavigationId })}
              {...(onNavigate === undefined ? {} : { onSelect: onNavigate })}
              label={copy.mainNavigationLabel}
            />
          )}
          toolbar={(
            <Toolbar
              label={copy.workspaceToolbarLabel}
              left={(
                <>
                  {crumb === undefined ? null : (
                    <>
                      {onCrumbClick === undefined ? (
                        <span className="gd-desktop-shell-crumb">{crumb}</span>
                      ) : (
                        <button type="button" className="gd-desktop-shell-crumb gd-desktop-shell-crumb--clickable" onClick={onCrumbClick}>{crumb}</button>
                      )}
                      <span className="gd-desktop-shell-crumb-sep" aria-hidden="true">/</span>
                    </>
                  )}
                  <h1 className="gd-desktop-shell-title">{title}</h1>
                </>
              )}
              right={(
                <>
                  <button
                    type="button"
                    className={`gd-desktop-shell-command${compact ? " gd-desktop-shell-command--compact" : ""}`}
                    aria-label={copy.searchPlaceholder}
                    aria-haspopup="dialog"
                    aria-keyshortcuts={windowFrame.platform === "macos" ? "Meta+K" : "Control+K"}
                    onClick={() => setCommandOpen(true)}
                  >
                    <SearchIcon size={13} />
                    <span>{copy.searchPlaceholder}</span>
                    <Kbd keys={shortcut} />
                  </button>
                  {onRefresh === undefined ? null : (
                    <IconButton size="sm" label={copy.refreshProvider} disabled={refreshing} aria-busy={refreshing || undefined} onClick={onRefresh}>
                      <RefreshCwIcon size={14} className={refreshing || status.sync.activity === "syncing" ? "gd-spin-icon" : undefined} />
                    </IconButton>
                  )}
                </>
              )}
            />
          )}
          banner={banner}
          commandMenu={(
            <CommandMenu
              open={commandOpen}
              onClose={closeCommandMenu}
              items={commandItems}
              {...(commandQuery === undefined ? {} : { query: commandQuery })}
              {...(onCommandQueryChange === undefined ? {} : { onQueryChange: onCommandQueryChange })}
              placeholder={copy.commandSearchHint}
              emptyText={copy.noMatchingCommands}
              label={copy.commandMenuLabel}
              hints={[
                { keys: ["↑", "↓"], label: copy.commandHintMove },
                { keys: "↵", label: copy.commandHintOpen },
                { keys: "Esc", label: copy.commandHintClose },
              ]}
              onSelect={(item) => {
                closeCommandMenu();
                if (item.key === shortcutsCommandKey) {
                  setShortcutsOpen(true);
                  return;
                }
                onCommand?.(item.key);
              }}
            />
          )}
        >
          {children}
        </AppShell>
      </NativeWindow>
      {telemetryOpen ? (
        <TelemetryPopover
          ref={telemetryPopoverRef}
          locale={locale}
          status={status}
          onClose={() => setTelemetryOpen(false)}
          onShowShortcuts={() => { setTelemetryOpen(false); setShortcutsOpen(true); }}
        />
      ) : null}
      <ShortcutsDialog
        locale={locale}
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        commandKey={shortcut}
        navigation={navigation}
        pageShortcuts={pageShortcuts}
      />
      <ToastRegion
        items={toasts}
        label={copy.toastRegionLabel}
        dismissLabel={copy.dismiss}
        {...(onDismissToast === undefined ? {} : { onDismiss: onDismissToast })}
      />
    </div>
  );
}

function formatLastSyncLabel(locale: Locale, timestamp: string | null): string {
  if (timestamp === null) return "—";
  return formatDate(locale, Date.parse(timestamp), {
    timeStyle: "short",
    hour12: false,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
}

function ShellStatusBar({
  locale,
  status,
  width,
  telemetryOpen,
  triggerRef,
  onToggleTelemetry,
}: {
  readonly locale: Locale;
  readonly status: DesktopShellStatus;
  readonly width: number;
  readonly telemetryOpen: boolean;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onToggleTelemetry: () => void;
}) {
  const copy = getPresentationCopy(locale, "shell");
  const { sync } = status;
  const showSecondary = width >= secondaryWidth;
  const showTertiary = width >= tertiaryWidth;
  const syncing = sync.activity === "syncing" || sync.transport === "checking";
  // A Standby whose replica is frozen is where it should be, so it is stated without an alarm.
  const frozenStandby = sync.transport === "blocked" && sync.blockedReason === "standby";
  const syncLabel = sync.transport === "offline"
    ? copy.deviceOffline
    : frozenStandby ? copy.standbyNotSyncing
      : sync.transport === "blocked" ? copy.degraded : syncing ? copy.syncing : copy.synced;
  const syncDot = sync.transport === "offline" ? "warning" : frozenStandby ? "neutral" : sync.transport === "blocked" ? "danger" : "sync";
  const lastSync = formatLastSyncLabel(locale, sync.lastReplicationActivityAt);

  const left: ReactNode[] = [
    <button
      key="telemetry"
      ref={triggerRef}
      type="button"
      className="gd-desktop-shell-telemetry-btn"
      aria-label={copy.telemetryButtonLabel}
      aria-expanded={telemetryOpen}
      onClick={onToggleTelemetry}
    >
      <StatusDot kind={syncDot} pulse={syncing} size={7} label={syncLabel} />
    </button>,
    <span key="unsynced">
      {copy.unsynced} <span className={sync.pendingMutationCount > 0 ? "gd-desktop-shell-pending" : "gd-desktop-shell-faint"}>{formatNumber(locale, sync.pendingMutationCount)}</span>
    </span>,
  ];
  if (showSecondary) left.push(<span key="last" className="gd-desktop-shell-faint">{copy.lastSync}{syncing ? "…" : lastSync}</span>);

  const right: ReactNode[] = [];
  if (showSecondary && status.providerSummary !== null) {
    right.push(
      <span key="providers" className="gd-desktop-shell-faint">
        {status.providerSummary.providers} {copy.providers} · {status.providerSummary.accounts} {copy.accountsUnit}
      </span>,
    );
  }
  right.push(<DeviceSegment key="device" locale={locale} device={status.device} />);
  if (showSecondary && status.peerDevice !== null) right.push(<DeviceSegment key="peer" locale={locale} device={status.peerDevice} />);
  if (showTertiary && status.license === "annual") right.push(<span key="license" className="gd-desktop-shell-faint">{copy.annualLicense}</span>);

  return <StatusBar left={left} right={right} />;
}

function TelemetryPopover({
  ref,
  locale,
  status,
  onClose,
  onShowShortcuts,
}: {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly locale: Locale;
  readonly status: DesktopShellStatus;
  readonly onClose: () => void;
  readonly onShowShortcuts: () => void;
}) {
  const copy = getPresentationCopy(locale, "shell");
  const { sync } = status;
  const lastSync = formatLastSyncLabel(locale, sync.lastReplicationActivityAt);

  return (
    <div
      ref={ref}
      className="gd-desktop-shell-telemetry-popover"
      role="region"
      aria-label={copy.telemetryHeading}
    >
      <div className="gd-desktop-shell-telemetry-head">
        <h2 className="gd-desktop-shell-telemetry-title">{copy.telemetryHeading}</h2>
        <IconButton size="sm" label={copy.dismiss} onClick={onClose}>
          <XIcon size={12} />
        </IconButton>
      </div>
      <KeyValueList>
        <KeyValueRow
          label={copy.revisionShort}
          value={`${copy.revisionShort} ${formatNumber(locale, sync.appliedThroughServerRevision)}`}
          mono
        />
        <KeyValueRow
          label={copy.epoch}
          value={status.leaseEpoch === null ? copy.none : `${copy.epoch} ${formatNumber(locale, status.leaseEpoch)}`}
          mono
        />
        <KeyValueRow
          label={copy.device}
          value={`${status.device.name} (${status.device.role === "active" ? copy.active : copy.standby})`}
        />
        <KeyValueRow label={copy.lastSync.trim()} value={lastSync} mono />
        {status.providerSummary === null ? null : (
          <KeyValueRow
            label={copy.providers}
            value={`${status.providerSummary.providers} ${copy.providers} · ${status.providerSummary.accounts} ${copy.accountsUnit}`}
          />
        )}
      </KeyValueList>
      <button type="button" className="gd-desktop-shell-telemetry-shortcuts" onClick={onShowShortcuts}>
        {copy.shortcutsTitle}
        <Kbd keys="?" />
      </button>
    </div>
  );
}

function DeviceSegment({ locale, device }: { readonly locale: Locale; readonly device: ShellDevice }) {
  const copy = getPresentationCopy(locale, "shell");
  const active = device.role === "active";
  return (
    <span className="gd-desktop-shell-device">
      {device.name}
      <StatusDot kind={active ? "active" : "standby"} size={7} />
      <span className={active ? "gd-desktop-shell-active" : undefined}>{active ? copy.active : copy.standby}</span>
    </span>
  );
}
