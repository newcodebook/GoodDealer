import { getAccountCopy, type Locale } from "@gooddealer/i18n/account-console";
import {
  Badge,
  Button,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  IconButton,
  KeyValueList,
  KeyValueRow,
  LaptopIcon,
  MonitorIcon,
  Panel,
  TerminalIcon,
} from "@gooddealer/ui";
import appIconTileUrl from "@gooddealer/ui/assets/logo/app-icon-tile.svg";
import { useState } from "react";

import "./account-download.css";

export interface AccountDownloadProps {
  readonly locale: Locale;
  /** Default is honest pre-release (zero signed installers published). */
  readonly mode: "pre-release" | "preview";
  readonly detectedOs: "macos" | "windows";
  readonly previewVersion?: string;
}

/**
 * Desktop client download & release-gate status. Pre-release mode disables downloads truthfully
 * and lists open external gates; public targets are macOS (.dmg) and Windows (.exe) only.
 */
export function AccountDownload(props: AccountDownloadProps) {
  const { locale, mode, detectedOs, previewVersion = "1.0.0-sample" } = props;
  const copy = getAccountCopy(locale, "accountDownload");
  const isPreview = mode === "preview";
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);

  const platforms = [
    {
      id: "macos" as const,
      title: copy.macTitle,
      variant: copy.macVariant,
      icon: <LaptopIcon size={24} />,
      checksum: isPreview ? "e3b0c44298fc1c149afbf4c8996fb924" : null,
      size: isPreview ? "48.2 MB" : null,
    },
    {
      id: "windows" as const,
      title: copy.winTitle,
      variant: copy.winVariant,
      icon: <MonitorIcon size={24} />,
      checksum: isPreview ? "9f86d081884c7d659a2feaa0c55ad015" : null,
      size: isPreview ? "41.6 MB" : null,
    },
  ];

  const gates = [
    copy.gateMacSigning,
    copy.gateWinSigning,
    copy.gatePlatformQual,
    copy.gateLocalExport,
    copy.gateLiveBilling,
  ];

  const copyChecksum = (id: string, value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedTarget(id);
    window.setTimeout(() => setCopiedTarget((current) => (current === id ? null : current)), 1800);
  };

  return (
    <div className="download">
      <div className="download-inner">
        <section className="download-hero">
          <img src={appIconTileUrl} width="56" height="56" alt="" />
          <div className="download-hero-copy">
            <div className="download-hero-head">
              <h2 className="download-hero-title">{copy.heroTitle}</h2>
              <Badge tone={isPreview ? "gold" : "warning"} mono={false}>
                {isPreview ? `${copy.previewBadge} · v${previewVersion}` : copy.prereleaseBadge}
              </Badge>
            </div>
            <p className="gd-t-body-2">{copy.heroBody}</p>
          </div>
          <div className="download-hero-cta">
            <Button
              size="lg"
              variant={isPreview ? "primary" : "secondary"}
              disabled={!isPreview}
              icon={<DownloadIcon size={15} />}
            >
              {isPreview
                ? copy.downloadBtn.replace("{platform}", detectedOs === "macos" ? copy.macTitle : copy.winTitle)
                : copy.prereleaseAction}
            </Button>
            <span className="download-hero-meta">
              {isPreview
                ? copy.detectedMeta.replace("{platform}", detectedOs === "macos" ? copy.macTitle : copy.winTitle)
                : copy.prereleaseMeta}
            </span>
          </div>
        </section>

        {isPreview ? null : (
          <Panel flush title={copy.gatesTitle}>
            {gates.map((gate, index) => (
              <div key={gate} className="download-gate-row">
                <span className="download-gate-index">0{index + 1}</span>
                <span className="download-gate-label">{gate}</span>
                <Badge tone="warning" mono={false}>{copy.gateStatusOpen}</Badge>
              </div>
            ))}
          </Panel>
        )}

        <section className="download-targets" aria-label={copy.publicTargetsTitle}>
          {platforms.map((platform) => {
            const recommended = platform.id === detectedOs;
            return (
              <article key={platform.id} className={`download-card${recommended ? " download-card--rec" : ""}`}>
                <div className="download-card-head">
                  <span className={`download-card-icon${recommended ? " download-card-icon--rec" : ""}`}>
                    {platform.icon}
                  </span>
                  {recommended ? <Badge tone="gold" mono={false}>{copy.recommended}</Badge> : null}
                </div>
                <div className="download-card-copy">
                  <span className="download-card-title">{platform.title}</span>
                  <span className="download-card-variant">{platform.variant}</span>
                </div>
                <div className="download-checksum">
                  <span className="gd-t-label">{copy.checksumLabel}</span>
                  {platform.checksum === null ? (
                    <span className="download-checksum-pending">{copy.checksumPending}</span>
                  ) : (() => {
                    const checksum = platform.checksum;
                    return (
                      <span className="download-checksum-val">
                        <span>{checksum}…</span>
                        <IconButton
                          size="sm"
                          label={copiedTarget === platform.id ? copy.copied : copy.copyChecksum}
                          onClick={() => copyChecksum(platform.id, checksum)}
                        >
                          {copiedTarget === platform.id ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                        </IconButton>
                      </span>
                    );
                  })()}
                </div>
                <div className="download-card-foot">
                  {platform.size === null ? null : <span className="download-size">{platform.size}</span>}
                  <Button
                    size="sm"
                    block
                    variant={isPreview && recommended ? "primary" : "secondary"}
                    disabled={!isPreview}
                    icon={<DownloadIcon size={13} />}
                  >
                    {isPreview ? copy.downloadBtn.replace("{platform}", platform.title) : copy.unavailable}
                  </Button>
                </div>
              </article>
            );
          })}
        </section>

        <div className="download-linux-note">
          <TerminalIcon size={16} />
          <div>
            <strong>{copy.linuxNoteTitle}</strong>
            <span>{copy.linuxNoteBody}</span>
          </div>
        </div>

        <Panel flush>
          <div className="download-ledger-grid">
            <section className="download-ledger-col">
              <h3 className="download-ledger-heading">{copy.bindTitle}</h3>
              <ol className="download-steps">
                {[
                  [copy.bindStep1Title, copy.bindStep1Body],
                  [copy.bindStep2Title, copy.bindStep2Body],
                  [copy.bindStep3Title, copy.bindStep3Body],
                  [copy.bindStep4Title, copy.bindStep4Body],
                ].map(([title, body], index) => (
                  <li key={title}>
                    <span className="download-step-num">{index + 1}</span>
                    <div className="download-step-copy">
                      <span className="download-step-title">{title}</span>
                      <span className="download-step-body">{body}</span>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
            <section className="download-ledger-col download-ledger-col--right">
              <h3 className="download-ledger-heading">{copy.reqTitle}</h3>
              <KeyValueList>
                <KeyValueRow label={copy.reqMac} value={copy.reqMacVal} />
                <KeyValueRow label={copy.reqWin} value={copy.reqWinVal} />
                <KeyValueRow label={copy.reqNet} value={copy.reqNetVal} />
                <KeyValueRow label={copy.reqCredentials} value={copy.reqCredentialsVal} />
              </KeyValueList>
              <div className="download-notes">
                <h3 className="download-ledger-heading">{copy.notesTitle}</h3>
                <ul>
                  <li>{copy.note1}</li>
                  <li>{copy.note2}</li>
                  <li>{copy.note3}</li>
                </ul>
              </div>
            </section>
          </div>
        </Panel>
      </div>
    </div>
  );
}
