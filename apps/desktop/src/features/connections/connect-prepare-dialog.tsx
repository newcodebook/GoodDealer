import {
  connectionLabelSchema,
  type DomainProviderRole,
  type LaunchPlatformKind,
} from "@gooddealer/client-core";
import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import {
  Badge,
  Banner,
  Button,
  CheckIcon,
  Dialog,
  Input,
  RefreshCwIcon,
  ShieldIcon,
  Tag,
} from "@gooddealer/ui";
import { useEffect, useId, useState } from "react";

import { catalogEntryForPlatform } from "./platform-catalog";

export type ConnectDialogStage = "prepare" | "working" | "result";

export interface ConnectDialogOutcome {
  readonly succeeded: boolean;
  readonly summary: string;
  readonly roleBadges?: readonly {
    readonly label: string;
    readonly tone: "success" | "warning" | "neutral";
  }[];
  readonly detail?: string;
}

export interface ConnectPrepareSubmit {
  readonly mode: "connect" | "rotate";
  readonly platform: LaunchPlatformKind;
  readonly connectionId?: string | undefined;
  readonly displayLabel: string;
}

export interface ConnectPrepareDialogProps {
  readonly locale: Locale;
  readonly platform: LaunchPlatformKind | null;
  readonly mode?: "connect" | "rotate";
  readonly connectionId?: string | null;
  readonly initialDisplayLabel?: string;
  readonly stage: ConnectDialogStage;
  readonly outcome: ConnectDialogOutcome | null;
  readonly onSubmit: (request: ConnectPrepareSubmit) => void;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}

function roleLabel(
  copy: ReturnType<typeof getPresentationCopy<"settings">>,
  role: DomainProviderRole,
): string {
  switch (role) {
    case "registrar":
      return copy.roleRegistrarShort;
    case "dns":
      return copy.roleDnsShort;
    case "marketplace":
      return copy.roleMarketplaceShort;
    case "acquisition":
      return copy.roleAcquisitionShort;
  }
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

/**
 * Shared 4-step preparation, wait, and receipt dialog for connecting or rotating a Provider credential.
 * No secret ever enters the WebView: submission invokes Native OS secure capture via Host ports.
 */
export function ConnectPrepareDialog({
  locale,
  platform,
  mode = "connect",
  connectionId = null,
  initialDisplayLabel = "",
  stage,
  outcome,
  onSubmit,
  onRetry,
  onClose,
}: ConnectPrepareDialogProps) {
  const copy = getPresentationCopy(locale, "settings");
  const labelId = useId();
  const [label, setLabel] = useState("");
  const [labelInvalid, setLabelInvalid] = useState(false);
  const [copiedScope, setCopiedScope] = useState<string | null>(null);

  useEffect(() => {
    if (platform === null) return;
    setLabel(initialDisplayLabel);
    setLabelInvalid(false);
    setCopiedScope(null);
  }, [platform, mode, connectionId, initialDisplayLabel]);

  const entry = platform === null ? null : catalogEntryForPlatform(platform);
  const title =
    entry === null
      ? ""
      : stage === "result"
        ? fill(copy.connectPrepResultTitle, { platform: entry.displayName })
        : mode === "rotate"
          ? fill(copy.rotateCredentialTitle, { platform: entry.displayName })
          : fill(copy.connectPrepTitle, { platform: entry.displayName });

  const displayedRoles: readonly DomainProviderRole[] = entry?.productRoles ?? [];
  const displayedScopes: readonly string[] = entry?.minimalScopes ?? [];

  const copyScope = (scope: string) => {
    setCopiedScope(scope);
    void navigator.clipboard?.writeText?.(scope).catch(() => undefined);
  };

  const handleConfirm = () => {
    if (platform === null) return;
    const trimmed = label.trim();
    const fallbackLabel = entry?.displayName ?? platform;
    if (trimmed !== "") {
      if (trimmed.length > 80 || !connectionLabelSchema.safeParse(trimmed).success) {
        setLabelInvalid(true);
        document.getElementById(labelId)?.focus();
        return;
      }
      onSubmit({
        mode,
        platform,
        connectionId: connectionId ?? undefined,
        displayLabel: trimmed,
      });
      return;
    }
    if (mode === "connect" && platform === "afternic") {
      setLabelInvalid(true);
      document.getElementById(labelId)?.focus();
      return;
    }
    onSubmit({
      mode,
      platform,
      connectionId: connectionId ?? undefined,
      displayLabel: fallbackLabel,
    });
  };

  const footer =
    entry === null
      ? null
      : stage === "prepare"
        ? (
          <>
            <Button type="button" onClick={onClose}>
              {copy.cancel}
            </Button>
            <Button type="button" variant="primary" onClick={handleConfirm}>
              {copy.connectPrepOpenCapture}
            </Button>
          </>
        )
        : stage === "working"
          ? (
            <Button type="button" onClick={onClose}>
              {copy.connectPrepHide}
            </Button>
          )
          : (
            <>
              {outcome && !outcome.succeeded ? (
                <Button type="button" onClick={onRetry}>
                  {copy.connectPrepRetry}
                </Button>
              ) : null}
              <Button type="button" variant="primary" onClick={onClose}>
                {copy.connectPrepDone}
              </Button>
            </>
          );

  return (
    <Dialog
      open={entry !== null}
      onClose={onClose}
      title={title}
      width={540}
      closeLabel={copy.cancel}
      footer={footer}
    >
      {entry === null ? null : stage === "prepare" ? (
        <div className="conn-prep">
          <div className="conn-prep-roles">
            {displayedRoles.map((role) => (
              <Tag key={role}>{roleLabel(copy, role)}</Tag>
            ))}
          </div>
          <p className="gd-t-body-2">
            {mode === "rotate" ? copy.rotateCredentialSubtitle : copy[entry.caveatKey]}
          </p>
          <p className="gd-t-meta">{copy.connectPrepStepsNote}</p>

          {displayedScopes.length > 0 ? (
            <div className="conn-prep-block">
              <span className="gd-t-label">{copy.connectPrepScopesLabel}</span>
              <div className="conn-prep-scopes">
                {displayedScopes.map((scope) => (
                  <div key={scope} className="conn-prep-scope">
                    <code className="conn-prep-scope-code">{scope}</code>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => copyScope(scope)}
                    >
                      {copiedScope === scope ? copy.connectPrepCopied : copy.connectPrepCopyScope}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="conn-prep-block">
            <label htmlFor={labelId} className="gd-t-label">
              {mode === "connect" && platform === "afternic"
                ? `${copy.afternicLabel} *`
                : copy.platformsAccountLabel}
            </label>
            <p id={`${labelId}-help`} className="gd-t-meta">
              {mode === "connect" && platform === "afternic"
                ? copy.afternicCaptureHelp
                : copy.platformsAccountLabelHelp}
            </p>
            <Input
              id={labelId}
              name="displayLabel"
              value={label}
              required={mode === "connect" && platform === "afternic"}
              maxLength={80}
              placeholder={copy.platformsAccountLabelPlaceholder}
              aria-invalid={labelInvalid}
              aria-describedby={`${labelId}-help${labelInvalid ? ` ${labelId}-error` : ""}`}
              onChange={(event) => {
                setLabel(event.currentTarget.value);
                setLabelInvalid(false);
              }}
            />
            {labelInvalid ? (
              <p id={`${labelId}-error`} className="conn-prep-error">
                {platform === "afternic" ? copy.afternicLabelInvalid : copy.platformsAccountLabelInvalid}
              </p>
            ) : null}
          </div>

          <div className="conn-prep-trust">
            <ShieldIcon size={14} />
            <span className="gd-t-meta">{copy.connectPrepLocalNotice}</span>
          </div>
        </div>
      ) : stage === "working" ? (
        <div className="conn-prep conn-prep--center">
          <RefreshCwIcon size={22} className="gd-spin-icon conn-prep-spinner" />
          <strong>{copy.connectPrepWorkingTitle}</strong>
          <p className="gd-t-body-2">{copy.connectPrepWorkingBody}</p>
          <p className="gd-t-meta">{copy.connectPrepLocalNotice}</p>
        </div>
      ) : (
        <div className="conn-prep">
          {outcome ? (
            <>
              <Banner
                tone={outcome.succeeded ? "success" : "warning"}
                title={outcome.succeeded ? copy.connectPrepSuccessSummary : copy.connectPrepFailedSummary}
              />
              {outcome.roleBadges && outcome.roleBadges.length > 0 ? (
                <div className="conn-prep-roles">
                  {outcome.roleBadges.map((item) => (
                    <Badge key={item.label} tone={item.tone} mono={false}>
                      {item.tone === "success" ? <CheckIcon size={11} /> : null}
                      {item.label}
                    </Badge>
                  ))}
                </div>
              ) : null}
              <p className="gd-t-body-2">{outcome.summary}</p>
              {outcome.detail ? <p className="gd-t-meta">{outcome.detail}</p> : null}
            </>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
