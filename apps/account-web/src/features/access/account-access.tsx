import { defaultLocale, getAccountBoundaryCopy, supportedLocales, type AccountBoundaryCopy, type Locale } from "@gooddealer/i18n/account";
import { AlertTriangleIcon, Badge, Button, Callout, CheckIcon, ExternalLinkIcon, EyeIcon, EyeOffIcon, Input, MailIcon, RefreshCwIcon, SegmentedControl, ShieldIcon, StatusDot, Stepper } from "@gooddealer/ui";
import markUrl from "@gooddealer/ui/assets/logo/mark.svg";
import markFlatUrl from "@gooddealer/ui/assets/logo/mark-flat.svg";
import { useState, type FormEvent } from "react";

import { accessSubmission, type AccessFields, type AccountAccessStep } from "./access-submission";
import "./account-access.css";

export type { AccountAccessStep } from "./access-submission";

/** Outcomes Identity reports; each maps to fixed copy so no server text reaches the page. */
export type AccountAccessNoticeKey = keyof Pick<
  AccountBoundaryCopy["accountAccess"],
  | "invalidCredentials"
  | "invalidFormat"
  | "invalidEmail"
  | "rateLimited"
  | "serviceUnavailable"
  | "sessionInvalid"
  | "sessionExpired"
  | "verificationSent"
  | "verificationResent"
  | "verified"
  | "codeRejected"
  | "resetSent"
  | "resetCompleted"
  | "signedOut"
  | "desktopReauthenticationRequired"
>;

export interface AccountAccessNotice {
  readonly key: AccountAccessNoticeKey;
  readonly tone: "info" | "success" | "error";
}

export interface AccountAccessProps {
  readonly locale: Locale;
  readonly step: AccountAccessStep;
  readonly notice: AccountAccessNotice | null;
  /** True while an Identity request is in flight; every submit is disabled. */
  readonly busy: boolean;
  /** Set when Desktop's browser sign-in sent the user here; signing in returns to Desktop. */
  readonly desktopHandoff: boolean;
  readonly onStepChange: (step: AccountAccessStep) => void;
  readonly onSignIn: (email: string, password: string) => void;
  readonly onRegister: (email: string, password: string) => void;
  readonly onVerify: (email: string, code: string) => void;
  readonly onResendVerification: (email: string) => void;
  /** The caller moves to `reset` only after Identity accepts; the reply never reveals the account. */
  readonly onRequestReset: (email: string) => void;
  readonly onCompleteReset: (email: string, code: string, newPassword: string) => void;
  readonly onLocaleChange?: (locale: Locale) => void;
  /** Non-production deployments name themselves so test payments are never mistaken for real ones. */
  readonly environmentLabel?: string;
}

/**
 * Account access: sign-in, registration, email verification, and password reset beside the brand
 * panel. Secrets live only in this component's state and are cleared the moment they are handed
 * to Identity, so a password or code never outlives its request or reaches browser storage.
 */
export function AccountAccess(props: AccountAccessProps) {
  const { locale, step, notice, busy, desktopHandoff, onStepChange, onLocaleChange, environmentLabel } = props;
  const copy = getAccountBoundaryCopy(locale, "accountAccess");
  const [fields, setFields] = useState<AccessFields>({ email: "", password: "", code: "", newPassword: "" });
  const [showPassword, setShowPassword] = useState(false);
  const { email, password, code, newPassword } = fields;
  const setField = (name: keyof AccessFields, value: string) => setFields((current) => ({ ...current, [name]: value }));

  // The browser's constraint validation runs before this handler, so only well-formed input submits.
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const { intent, fields: remaining } = accessSubmission(step, fields);
    setFields(remaining);
    setShowPassword(false);
    if (intent === null) return;
    switch (intent.kind) {
      case "sign_in": props.onSignIn(intent.email, intent.password); return;
      case "register": props.onRegister(intent.email, intent.password); return;
      case "verify": props.onVerify(intent.email, intent.code); return;
      case "request_reset": props.onRequestReset(intent.email); return;
      case "complete_reset": props.onCompleteReset(intent.email, intent.code, intent.newPassword); return;
    }
  };
  const goTo = (next: AccountAccessStep) => {
    setFields((current) => ({ email: current.email, password: "", code: "", newPassword: "" }));
    setShowPassword(false);
    onStepChange(next);
  };
  const passwordToggle = (
    <button
      type="button"
      aria-pressed={showPassword}
      aria-label={showPassword ? copy.hidePassword : copy.showPassword}
      onClick={() => setShowPassword((value) => !value)}
    >
      {showPassword ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
    </button>
  );
  const flowStepper = step === "register" || step === "verify"
    ? (
      <Stepper
        activeIndex={step === "register" ? 0 : 1}
        items={[
          { key: "register", label: copy.stepRegisterAccount },
          { key: "verify", label: copy.stepVerifyEmail },
        ]}
      />
    )
    : step === "reset_request" || step === "reset"
      ? (
        <Stepper
          activeIndex={step === "reset_request" ? 0 : 1}
          items={[
            { key: "reset_request", label: copy.stepRequestReset },
            { key: "reset", label: copy.stepSetPassword },
          ]}
        />
      )
      : null;

  const [title, subtitle] = ((): readonly [string, string | null] => {
    switch (step) {
      case "sign_in": return [desktopHandoff ? copy.desktopHandoffTitle : copy.signInTitle, desktopHandoff ? copy.desktopHandoffNotice : copy.signInSubtitle];
      case "register": return [copy.registerTitle, copy.registerSubtitle];
      case "verify": return [copy.verifyTitle, null];
      case "reset_request": return [copy.resetTitle, copy.resetRequestSubtitle];
      case "reset": return [copy.resetTitle, null];
      case "desktop_returning": return [copy.desktopReturningTitle, copy.desktopReturningDescription];
    }
  })();

  return (
    <div className="access">
      <aside className="access-brand">
        <div className="access-brand-glow" aria-hidden="true" />
        <div className="access-brand-mark">
          <img src={markUrl} width="132" height="132" alt="GoodDealer" />
          <span className="access-tagline">{copy.tagline}</span>
        </div>
        <div className="access-brand-foot">
          <span className="access-rule" />
          <span className="access-trust"><ShieldIcon size={14} />{copy.passwordTrust}</span>
          <span className="access-quota"><StatusDot kind="active" size={7} />{copy.deviceQuota}</span>
        </div>
      </aside>
      <main className="access-panel">
        <div className="access-topline">
          <span className="access-context-group">
            <span className="access-context gd-t-meta">{copy.context}</span>
            {environmentLabel === undefined ? null : <Badge tone="warning" mono={false}>{environmentLabel}</Badge>}
          </span>
          {onLocaleChange === undefined ? null : (
            <SegmentedControl
              label={copy.languageLabel}
              value={locale}
              onChange={onLocaleChange}
              items={supportedLocales.map((value) => ({ value, label: value === defaultLocale ? copy.chineseLanguageLabel : copy.englishLanguageLabel }))}
            />
          )}
        </div>
        <div className="access-stage">
          <form className="access-form" onSubmit={submit}>
            <header>
              <img className="access-compact-mark" src={markFlatUrl} width="40" height="40" alt="" aria-hidden="true" />
              {flowStepper ? <div className="access-stepper">{flowStepper}</div> : null}
              <h1 className="access-title">{title}</h1>
              {subtitle === null ? null : <p className="gd-t-body-2">{subtitle}</p>}
            </header>

            {/* The polite region stays mounted so a notice that arrives after an Identity reply is announced;
                errors additionally carry role="alert" to interrupt. */}
            <div className="access-notice-region" aria-live="polite">
              {notice === null ? null : (
                <Callout
                  compact
                  tone={notice.tone === "error" ? "danger" : notice.tone === "success" ? "success" : "sync"}
                  role={notice.tone === "error" ? "alert" : "status"}
                  icon={notice.tone === "error" ? <AlertTriangleIcon size={14} aria-hidden="true" /> : notice.tone === "success" ? <CheckIcon size={14} aria-hidden="true" /> : <MailIcon size={14} aria-hidden="true" />}
                >
                  {copy[notice.key]}
                </Callout>
              )}
            </div>

            {step === "desktop_returning" ? (
              <div className="access-progress"><ExternalLinkIcon size={15} /><span>{copy.desktopReturningTitle}</span><RefreshCwIcon size={14} className="gd-spin-icon" /></div>
            ) : (
              <>
                <Input
                  id="access-email"
                  label={copy.email}
                  type="email"
                  name="email"
                  autoComplete={step === "sign_in" ? "username" : "email"}
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint={step === "reset_request" ? "done" : "next"}
                  maxLength={320}
                  placeholder="name@example.com"
                  required
                  size="lg"
                  value={email}
                  onChange={(event) => setField("email", event.currentTarget.value)}
                />
                {step === "sign_in" || step === "register" ? (
                  <Input
                    id="access-password"
                    label={copy.password}
                    type={showPassword ? "text" : "password"}
                    name="password"
                    autoComplete={step === "register" ? "new-password" : "current-password"}
                    enterKeyHint="go"
                    {...(step === "register" ? { minLength: 12 } : {})}
                    maxLength={1024}
                    required
                    size="lg"
                    endAction={passwordToggle}
                    {...(step === "register" ? { hint: copy.passwordHint } : {})}
                    value={password}
                    onChange={(event) => setField("password", event.currentTarget.value)}
                  />
                ) : null}
                {step === "verify" || step === "reset" ? (
                  <div className="access-otp">
                    <Input
                      id="access-code"
                      label={step === "verify" ? copy.verificationCode : copy.resetCode}
                      name="code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint={step === "verify" ? "done" : "next"}
                      placeholder="000000"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      mono
                      size="lg"
                      hint={copy.codeHint}
                      value={code}
                      onChange={(event) => setField("code", event.currentTarget.value)}
                    />
                  </div>
                ) : null}
                {step === "reset" ? (
                  <Input
                    id="access-new-password"
                    label={copy.newPassword}
                    type={showPassword ? "text" : "password"}
                    name="new-password"
                    autoComplete="new-password"
                    enterKeyHint="done"
                    minLength={12}
                    maxLength={1024}
                    required
                    size="lg"
                    endAction={passwordToggle}
                    hint={copy.passwordHint}
                    value={newPassword}
                    onChange={(event) => setField("newPassword", event.currentTarget.value)}
                  />
                ) : null}

                <Button type="submit" variant="primary" size="lg" block disabled={busy} icon={busy ? <RefreshCwIcon size={14} className="gd-spin-icon" /> : undefined}>
                  {busy ? (step === "sign_in" ? copy.signingIn : copy.submitting)
                    : step === "sign_in" ? copy.signIn
                      : step === "register" ? copy.createAccount
                        : step === "verify" ? copy.verify
                          : step === "reset_request" ? copy.sendResetCode : copy.setNewPassword}
                </Button>

                <div className="access-links">
                  {step === "sign_in" ? (
                    <>
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => goTo("reset_request")}>{copy.forgotPassword}</Button>
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => goTo("register")}>{copy.switchToRegister}</Button>
                    </>
                  ) : null}
                  {step === "register" ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => goTo("sign_in")}>{copy.switchToSignIn}</Button> : null}
                  {step === "verify" ? (
                    <>
                      <Button type="button" variant="ghost" size="sm" disabled={busy || email === ""} onClick={() => { setField("code", ""); props.onResendVerification(email); }}>{copy.resendVerification}</Button>
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => goTo("sign_in")}>{copy.backToSignIn}</Button>
                    </>
                  ) : null}
                  {step === "reset_request" ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => goTo("sign_in")}>{copy.backToSignIn}</Button> : null}
                  {step === "reset" ? (
                    <>
                      {/* Resending goes through the same accepted-only request; it never reveals the account. */}
                      <Button type="button" variant="ghost" size="sm" disabled={busy || email === ""} onClick={() => props.onRequestReset(email)}>{copy.resendVerification}</Button>
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => goTo("sign_in")}>{copy.backToSignIn}</Button>
                    </>
                  ) : null}
                </div>
              </>
            )}
          </form>
          <footer className="access-mobile-foot">
            <span className="access-trust"><ShieldIcon size={14} />{copy.passwordTrust}</span>
            <span className="access-quota"><StatusDot kind="active" size={7} />{copy.deviceQuota}</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
