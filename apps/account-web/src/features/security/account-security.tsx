import { formatDate, getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import {
  AlertTriangleIcon,
  Badge,
  Banner,
  Button,
  Callout,
  Checkbox,
  Dialog,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  Input,
  KeyRoundIcon,
  LockIcon,
  MetricStrip,
  MonitorIcon,
  Panel,
} from "@gooddealer/ui";
import keyholeUrl from "@gooddealer/ui/assets/icons/keyhole.svg";
import { useState, type FormEvent } from "react";

import "./account-security.css";

/** Session summary matching Cloud's allowed session fields: client kind and timestamps only. */
export interface AccountSessionView {
  readonly sessionId: string;
  readonly clientKind: "desktop" | "account_web";
  readonly label: string;
  readonly current: boolean;
  readonly createdAt: string;
  readonly lastActiveAt: string;
}

export interface AccountSecurityProps {
  readonly locale: Locale;
  readonly timeZone: string;
  readonly securityEpoch: number;
  readonly sessions: readonly AccountSessionView[];
  readonly busy: boolean;
  readonly notice?: string | null;
  readonly onRevokeSession: (sessionId: string) => void;
  readonly onRevokeAllOthers: () => void;
  readonly onChangePassword: (currentPassword: string, newPassword: string) => void;
}

/**
 * Pure controlled account security: active desktop/web sessions, password rotation (Security Epoch),
 * and local credential custody notice. Passkeys remain planned; IP addresses and locations are absent.
 */
export function AccountSecurity(props: AccountSecurityProps) {
  const { locale, timeZone, securityEpoch, sessions, busy, notice = null } = props;
  const copy = getAccountCopy(locale, "accountSecurity");
  const shellCopy = getAccountCopy(locale, "accountShell");
  const [dialog, setDialog] = useState<"password" | "revoke_all" | null>(null);
  const [ackRevokeAll, setAckRevokeAll] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  const otherSessions = sessions.filter((session) => !session.current);
  const desktopCount = sessions.filter((session) => session.clientKind === "desktop").length;
  const webCount = sessions.filter((session) => session.clientKind === "account_web").length;
  const date = (value: string) => formatDate(locale, Date.parse(value), { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  const dateTime = (value: string) => formatDate(locale, Date.parse(value), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZone });

  const closeDialog = () => {
    setDialog(null);
    setAckRevokeAll(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setShowPasswords(false);
    setPwError(null);
  };

  const submitPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (newPassword !== confirmPassword) {
      setPwError(copy.passwordMismatch);
      return;
    }
    const current = currentPassword;
    const next = newPassword;
    closeDialog();
    props.onChangePassword(current, next);
  };

  const toggleButton = (
    <button
      type="button"
      aria-pressed={showPasswords}
      aria-label={showPasswords ? copy.hidePassword : copy.showPassword}
      onClick={() => setShowPasswords((value) => !value)}
    >
      {showPasswords ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
    </button>
  );

  return (
    <div className="security">
      <MetricStrip
        wrap
        metrics={[
          {
            key: "sessions",
            label: copy.metricSessions,
            value: sessions.length.toLocaleString(locale),
            meta: copy.metricSessionsMeta
              .replace("{desktop}", desktopCount.toLocaleString(locale))
              .replace("{web}", webCount.toLocaleString(locale)),
          },
          { key: "auth", label: copy.metricAuth, value: copy.metricAuthValue, mono: false, meta: copy.metricAuthMeta },
          { key: "passkey", label: copy.metricPasskey, value: copy.metricPasskeyValue, tone: "muted", mono: false, meta: copy.metricPasskeyMeta },
          { key: "epoch", label: copy.metricEpoch, value: copy.metricEpochValue.replace("{epoch}", securityEpoch.toLocaleString(locale)), meta: copy.metricEpochMeta },
        ]}
      />

      <div className="security-notice" aria-live="polite">
        {notice === null ? null : <Banner tone="sync">{notice}</Banner>}
      </div>

      <div className="security-body">
        <div className="security-main">
          <Panel
            flush
            title={copy.sessionsTitle}
            actions={otherSessions.length > 0 ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDialog("revoke_all")}>
                {copy.revokeAll}
              </Button>
            ) : undefined}
          >
            {sessions.map((session) => (
              <div key={session.sessionId} className={`security-session${session.current ? " security-session--current" : ""}`}>
                <span className="security-session-icon">
                  {session.clientKind === "desktop" ? <MonitorIcon size={17} /> : <GlobeIcon size={17} />}
                </span>
                <div className="security-session-copy">
                  <span className="security-session-title">
                    <span>{session.label}</span>
                    <Badge tone={session.clientKind === "desktop" ? "gold" : "neutral"} mono={false}>
                      {session.clientKind === "desktop" ? copy.kindDesktop : copy.kindWeb}
                    </Badge>
                    {session.current ? <Badge tone="success" mono={false}>{copy.currentBadge}</Badge> : null}
                  </span>
                  <span className="gd-t-code-sm security-session-meta">
                    {copy.boundMeta.replace("{date}", date(session.createdAt))} · {copy.lastSeenMeta.replace("{time}", dateTime(session.lastActiveAt))}
                  </span>
                </div>
                <span className="security-session-action">
                  {session.current ? (
                    <span className="security-current-text">{copy.currentLabel}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      aria-label={`${copy.revoke} ${session.label}`}
                      onClick={() => props.onRevokeSession(session.sessionId)}
                    >
                      {copy.revoke}
                    </Button>
                  )}
                </span>
              </div>
            ))}
            <div className="security-footnote">
              <span className="gd-t-meta">{copy.sessionsFootnote}</span>
            </div>
          </Panel>

          <Panel flush>
            <div className="security-custody">
              <img src={keyholeUrl} width="28" height="28" alt="" />
              <p className="gd-t-body-2">{copy.custodyBody}</p>
            </div>
          </Panel>
        </div>

        <aside className="security-side">
          <Panel flush title={copy.authTitle}>
            <section className="security-section">
              <div className="security-section-head">
                <span className="security-section-icon"><LockIcon size={15} /></span>
                <span className="security-section-title">{copy.passwordSectionTitle}</span>
              </div>
              <p className="gd-t-body-2">{copy.passwordHint}</p>
              <div className="security-section-row">
                <span className="security-mask" aria-hidden="true">••••••••••••</span>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDialog("password")}>
                  {copy.changePassword}
                </Button>
              </div>
            </section>

            <section className="security-section">
              <div className="security-section-head">
                <span className="security-section-icon"><KeyRoundIcon size={15} /></span>
                <span className="security-section-title">{copy.passkeySectionTitle}</span>
                <Badge tone="neutral" mono={false}>{copy.passkeyPlannedBadge}</Badge>
              </div>
              <p className="gd-t-body-2">{copy.passkeyPlannedBody}</p>
            </section>

            <section className="security-section">
              <p className="gd-t-meta">{copy.reauthNote}</p>
            </section>
          </Panel>
        </aside>
      </div>

      <Dialog
        open={dialog === "password"}
        onClose={closeDialog}
        closeLabel={shellCopy.close}
        title={copy.changePwTitle}
        width={440}
        footer={(
          <>
            <Button onClick={closeDialog}>{copy.dismiss}</Button>
            <Button type="submit" form="account-password-form" variant="primary" disabled={busy}>
              {copy.updatePassword}
            </Button>
          </>
        )}
      >
        <form id="account-password-form" className="security-dialog-form" onSubmit={submitPassword}>
          <Callout compact tone="warning" icon={<AlertTriangleIcon size={15} />}>
            {copy.changePwWarning}
          </Callout>
          <Input
            id="sec-current-pw"
            label={copy.currentPassword}
            type={showPasswords ? "text" : "password"}
            name="current-password"
            autoComplete="current-password"
            maxLength={1024}
            required
            endAction={toggleButton}
            value={currentPassword}
            onChange={(event) => { setCurrentPassword(event.currentTarget.value); setPwError(null); }}
          />
          <Input
            id="sec-new-pw"
            label={copy.newPassword}
            type={showPasswords ? "text" : "password"}
            name="new-password"
            autoComplete="new-password"
            minLength={12}
            maxLength={1024}
            required
            hint={copy.passwordMinHint}
            value={newPassword}
            onChange={(event) => { setNewPassword(event.currentTarget.value); setPwError(null); }}
          />
          <Input
            id="sec-confirm-pw"
            label={copy.confirmPassword}
            type={showPasswords ? "text" : "password"}
            name="confirm-password"
            autoComplete="new-password"
            minLength={12}
            maxLength={1024}
            required
            {...(pwError === null ? {} : { error: pwError })}
            value={confirmPassword}
            onChange={(event) => { setConfirmPassword(event.currentTarget.value); setPwError(null); }}
          />
        </form>
      </Dialog>

      <Dialog
        open={dialog === "revoke_all"}
        onClose={closeDialog}
        closeLabel={shellCopy.close}
        title={copy.revokeAllTitle}
        width={460}
        danger
        footer={(
          <>
            <Button onClick={closeDialog}>{copy.dismiss}</Button>
            <Button
              variant="danger"
              disabled={busy || !ackRevokeAll || otherSessions.length === 0}
              onClick={() => {
                props.onRevokeAllOthers();
                closeDialog();
              }}
            >
              {copy.confirmRevokeAll.replace("{count}", otherSessions.length.toLocaleString(locale))}
            </Button>
          </>
        )}
      >
        <div className="security-dialog-form">
          <div className="security-danger-box">
            {copy.revokeAllBody.replace("{count}", otherSessions.length.toLocaleString(locale))}
          </div>
          <div className="security-dialog-ack">
            <Checkbox
              checked={ackRevokeAll}
              onChange={() => setAckRevokeAll((value) => !value)}
              label={copy.revokeAllAck.replace("{count}", otherSessions.length.toLocaleString(locale))}
            />
          </div>
        </div>
      </Dialog>
    </div>
  );
}
