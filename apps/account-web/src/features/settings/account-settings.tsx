import { formatDate, getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  DownloadIcon,
  Input,
  Panel,
  Select,
  Switch,
  Trash2Icon,
  UserIcon,
} from "@gooddealer/ui";
import { useState } from "react";

import "./account-settings.css";

export interface AccountSettingsProps {
  readonly locale: Locale;
  readonly onLocaleChange: (locale: Locale) => void;
  readonly timeZone: string;
  readonly onTimeZoneChange: (timeZone: string) => void;
  readonly email: string;
  readonly memberSince: string;
  readonly notifications: { readonly security: boolean; readonly billing: boolean };
  readonly notice?: string | null;
  readonly onToggleNotification: (key: "security" | "billing") => void;
  readonly onRequestExport: () => void;
  readonly onRequestDeleteAccount: () => void;
}

const timeZoneOptions = ["UTC", "Asia/Shanghai", "America/New_York", "Europe/London", "Asia/Tokyo"] as const;
const DELETE_CONFIRM_TOKEN = "DELETE";

export function safeTimeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/**
 * Pure controlled account settings: read-only identity and default workspace, locale/timezone
 * preferences, security & billing notices, and server-verified data-rights actions.
 */
export function AccountSettings(props: AccountSettingsProps) {
  const {
    locale,
    onLocaleChange,
    timeZone,
    onTimeZoneChange,
    email,
    memberSince,
    notifications,
    notice = null,
  } = props;
  const copy = getAccountCopy(locale, "accountSettings");
  const shellCopy = getAccountCopy(locale, "accountShell");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteToken, setDeleteToken] = useState("");
  const [deleteAck, setDeleteAck] = useState(false);

  const resolvedTimeZone = safeTimeZone(timeZone);
  const availableTimeZones = timeZoneOptions.includes(resolvedTimeZone as (typeof timeZoneOptions)[number])
    ? [...timeZoneOptions]
    : [resolvedTimeZone, ...timeZoneOptions];
  const memberDate = formatDate(locale, Date.parse(memberSince), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: resolvedTimeZone,
  });
  const canDelete = deleteToken.trim() === DELETE_CONFIRM_TOKEN && deleteAck;
  const closeDelete = () => {
    setDeleteOpen(false);
    setDeleteToken("");
    setDeleteAck(false);
  };

  return (
    <div className="acct-settings">
      <div className="acct-settings-notice" aria-live="polite">
        {notice === null ? null : <Banner tone="sync">{notice}</Banner>}
      </div>
      <div className="acct-settings-inner">
        <Panel flush title={copy.profileTitle}>
          <div className="acct-settings-identity">
            <span className="acct-settings-avatar"><UserIcon size={18} /></span>
            <div className="acct-settings-idcopy">
              <span className="acct-settings-email">{email}</span>
              <span className="gd-t-code-sm acct-settings-since">{copy.memberSinceLabel} · {memberDate}</span>
            </div>
            <Badge tone="success" dot mono={false}>{copy.verifiedBadge}</Badge>
          </div>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.emailLabel}</span>
              <span className="acct-settings-hint">{copy.emailHint}</span>
            </div>
            <span className="gd-t-code acct-settings-val">{email}</span>
          </div>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.workspaceLabel}</span>
              <span className="acct-settings-hint">{copy.workspaceHint}</span>
            </div>
            <span className="acct-settings-val">{copy.workspaceValue}</span>
          </div>
        </Panel>

        <Panel flush title={copy.preferencesTitle}>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.localeLabel}</span>
              <span className="acct-settings-hint">{copy.localeHint}</span>
            </div>
            <div className="acct-settings-control">
              <Select
                size="sm"
                aria-label={copy.localeLabel}
                options={["zh-CN", "en-US"]}
                value={locale}
                onChange={(event) => onLocaleChange(event.currentTarget.value === "en-US" ? "en-US" : "zh-CN")}
              />
            </div>
          </div>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.timeZoneLabel}</span>
              <span className="acct-settings-hint">{copy.timeZoneHint}</span>
            </div>
            <div className="acct-settings-control">
              <Select
                size="sm"
                aria-label={copy.timeZoneLabel}
                options={availableTimeZones}
                value={resolvedTimeZone}
                onChange={(event) => onTimeZoneChange(event.currentTarget.value)}
              />
            </div>
          </div>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.currencyLabel}</span>
              <span className="acct-settings-hint">{copy.currencyHint}</span>
            </div>
            <span className="acct-settings-val acct-settings-muted">{copy.currencyValue}</span>
          </div>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.themeLabel}</span>
              <span className="acct-settings-hint">{copy.themeHint}</span>
            </div>
            <span className="acct-settings-val acct-settings-muted">{copy.themeValue}</span>
          </div>
        </Panel>

        <Panel flush title={copy.notificationsTitle} actions={<span className="gd-t-meta">{copy.notificationsTarget}</span>}>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.notifSecurity}</span>
              <span className="acct-settings-hint">{copy.notifSecurityHint}</span>
            </div>
            <Switch
              checked={notifications.security}
              ariaLabel={copy.notifSecurity}
              onChange={() => props.onToggleNotification("security")}
            />
          </div>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.notifBilling}</span>
              <span className="acct-settings-hint">{copy.notifBillingHint}</span>
            </div>
            <Switch
              checked={notifications.billing}
              ariaLabel={copy.notifBilling}
              onChange={() => props.onToggleNotification("billing")}
            />
          </div>
        </Panel>

        <Panel flush title={copy.dataRightsTitle}>
          <div className="acct-settings-row">
            <div className="acct-settings-meta">
              <span className="acct-settings-label">{copy.exportLabel}</span>
              <span className="acct-settings-hint">{copy.exportHint}</span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={<DownloadIcon size={13} />}
              onClick={props.onRequestExport}
            >
              {copy.exportAction}
            </Button>
          </div>
          <div className="acct-settings-row acct-settings-row--danger">
            <div className="acct-settings-meta">
              <span className="acct-settings-label acct-settings-danger-text">{copy.deleteLabel}</span>
              <span className="acct-settings-hint">{copy.deleteHint}</span>
            </div>
            <Button size="sm" variant="danger" icon={<Trash2Icon size={13} />} onClick={() => setDeleteOpen(true)}>
              {copy.deleteAction}
            </Button>
          </div>
        </Panel>
      </div>

      <Dialog
        open={deleteOpen}
        onClose={closeDelete}
        closeLabel={shellCopy.close}
        title={copy.deleteTitle}
        width={480}
        danger
        footer={(
          <>
            <Button onClick={closeDelete}>{copy.dismiss}</Button>
            <Button
              variant="danger"
              disabled={!canDelete}
              onClick={() => {
                props.onRequestDeleteAccount();
                closeDelete();
              }}
            >
              {copy.confirmDelete}
            </Button>
          </>
        )}
      >
        <div className="acct-settings-dialog">
          <div className="acct-settings-consequences">
            <strong>{copy.deleteConsequenceTitle}</strong>
            <span>{copy.deleteConsequenceBody}</span>
            <span>{copy.deleteLockNote}</span>
            <span>{copy.deleteCancelAlt}</span>
          </div>
          <Input
            id="delete-account-token"
            label={copy.deleteConfirmPrompt.replace("{token}", DELETE_CONFIRM_TOKEN)}
            mono
            autoComplete="off"
            placeholder={DELETE_CONFIRM_TOKEN}
            value={deleteToken}
            onChange={(event) => setDeleteToken(event.currentTarget.value)}
          />
          <div className="acct-settings-ack">
            <Checkbox
              checked={deleteAck}
              onChange={() => setDeleteAck((value) => !value)}
              label={copy.deleteConsequenceTitle + " · " + copy.deleteLabel}
            />
          </div>
        </div>
      </Dialog>
    </div>
  );
}
