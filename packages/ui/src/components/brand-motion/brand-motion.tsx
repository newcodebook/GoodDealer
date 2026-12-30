import { useId, type CSSProperties, type ReactNode } from "react";

import "./brand-motion.css";

/** Brand-tier SVG motion bindings defined in packages/ui/src/tokens/motion.css. */
export type BrandMotionVariant =
  | "strike"
  | "seam"
  | "ripple"
  | "spin"
  | "gilt"
  | "draw"
  | "unlock"
  | "failover"
  | "active";

export type BrandMotionPlay = "loop" | "once" | "paused";

export interface BrandMotionProps {
  readonly variant: BrandMotionVariant;
  readonly size?: number;
  readonly play?: BrandMotionPlay;
  readonly label?: string;
  readonly className?: string;
  readonly style?: CSSProperties;
}

const coinSealPath =
  "M60 14 A46 46 0 1 0 60 106 A46 46 0 1 0 60 14 Z M45 45 L75 45 L75 75 L45 75 Z M58 22 L62 22 L62 45 L58 45 Z M58 75 L62 75 L62 98 L58 98 Z";

function GoldGradient({ id }: { readonly id: string }) {
  return (
    <linearGradient id={id} x1="0" y1=".37" x2="1" y2=".63">
      <stop offset="0" style={{ stopColor: "var(--gd-gold-highlight)" }} />
      <stop offset=".46" style={{ stopColor: "var(--gd-gold)" }} />
      <stop offset="1" style={{ stopColor: "var(--gd-gold-deep)" }} />
    </linearGradient>
  );
}

function SweepGradient({ id, peakOpacity }: { readonly id: string; readonly peakOpacity: number }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" style={{ stopColor: "var(--gd-on-accent)", stopOpacity: 0 }} />
      <stop offset=".5" style={{ stopColor: "var(--gd-gold-sheen)", stopOpacity: peakOpacity }} />
      <stop offset="1" style={{ stopColor: "var(--gd-on-accent)", stopOpacity: 0 }} />
    </linearGradient>
  );
}

function renderVariantGraphic(variant: BrandMotionVariant, prefix: string): ReactNode {
  const goldId = `${prefix}-gold`;
  const sweepId = `${prefix}-sweep`;
  const clipId = `${prefix}-clip`;
  const leftClipId = `${prefix}-hl`;
  const rightClipId = `${prefix}-hr`;

  switch (variant) {
    case "strike":
      return (
        <>
          <defs>
            <GoldGradient id={goldId} />
            <SweepGradient id={sweepId} peakOpacity={0.72} />
            <clipPath id={clipId}><circle cx="60" cy="60" r="52" /></clipPath>
          </defs>
          <circle className="shock" cx="60" cy="60" r="52" fill="none" stroke="var(--gd-gold-highlight)" strokeWidth="2" opacity="0" />
          <g className="disc">
            <circle cx="60" cy="60" r="52" fill={`url(#${goldId})`} />
            <circle cx="60" cy="60" r="49.5" fill="none" stroke="var(--gd-gold-rim)" strokeWidth="6" strokeDasharray="2 3.2" />
            <circle cx="60" cy="60" r="44.5" fill="none" stroke="var(--gd-gold-rim)" strokeWidth="1" opacity=".6" />
            <circle cx="60" cy="60" r="41.5" fill="none" stroke="var(--gd-gold-gleam)" strokeWidth=".8" opacity=".5" />
          </g>
          <g className="detail">
            <rect x="45" y="45" width="30" height="30" fill="var(--gd-ink)" />
            <rect x="58" y="23" width="4" height="22" fill="var(--gd-ink)" />
            <rect x="58" y="75" width="4" height="22" fill="var(--gd-ink)" />
          </g>
          <g clipPath={`url(#${clipId})`}>
            <g transform="translate(60 60) skewX(-18) translate(-60 -60)">
              <rect className="sweep" x="44" y="2" width="22" height="116" fill={`url(#${sweepId})`} transform="translate(-70 0)" />
            </g>
          </g>
          <circle className="flash" cx="60" cy="60" r="52" fill="var(--gd-gold-sheen)" opacity="0" />
        </>
      );
    case "seam":
      return (
        <>
          <defs>
            <GoldGradient id={goldId} />
            <clipPath id={leftClipId} clipPathUnits="userSpaceOnUse"><rect x="-8" y="-2" width="68" height="124" /></clipPath>
            <clipPath id={rightClipId} clipPathUnits="userSpaceOnUse"><rect x="60" y="-2" width="68" height="124" /></clipPath>
          </defs>
          <g className="half hl" clipPath={`url(#${leftClipId})`}>
            <path fillRule="evenodd" fill={`url(#${goldId})`} d={coinSealPath} />
          </g>
          <g className="half hr" clipPath={`url(#${rightClipId})`}>
            <path fillRule="evenodd" fill={`url(#${goldId})`} d={coinSealPath} />
          </g>
          <line className="seal" x1="60" y1="15" x2="60" y2="105" stroke="var(--gd-gold-gleam)" strokeWidth="2.4" strokeLinecap="round" opacity="0" />
        </>
      );
    case "ripple":
      return (
        <>
          <defs><GoldGradient id={goldId} /></defs>
          <g stroke="var(--gd-gold)" opacity=".12">
            <line x1="60" y1="8" x2="60" y2="112" />
            <line x1="8" y1="60" x2="112" y2="60" />
          </g>
          <circle className="r r3" cx="60" cy="60" r="30" fill="none" stroke="var(--gd-gold)" strokeWidth="1.4" />
          <circle className="r r2" cx="60" cy="60" r="30" fill="none" stroke="var(--gd-gold)" strokeWidth="1.4" />
          <circle className="r" cx="60" cy="60" r="30" fill="none" stroke="var(--gd-gold)" strokeWidth="1.4" />
          <rect className="node" x="57.6" y="26.6" width="4.8" height="4.8" fill="var(--gd-gold)" />
          <rect className="node" x="88.6" y="57.6" width="4.8" height="4.8" fill="var(--gd-gold)" />
          <rect className="node" x="57.6" y="88.6" width="4.8" height="4.8" fill="var(--gd-gold)" />
          <rect className="node" x="26.6" y="57.6" width="4.8" height="4.8" fill="var(--gd-gold)" />
          <g transform="translate(60 60) scale(.42) translate(-60 -60)">
            <path fillRule="evenodd" fill={`url(#${goldId})`} d={coinSealPath} />
          </g>
        </>
      );
    case "spin":
      return (
        <>
          <defs><GoldGradient id={goldId} /></defs>
          <path fillRule="evenodd" fill={`url(#${goldId})`} d={coinSealPath} />
        </>
      );
    case "gilt":
      return (
        <>
          <defs>
            <GoldGradient id={goldId} />
            <SweepGradient id={sweepId} peakOpacity={0.7} />
            <clipPath id={clipId}><circle cx="60" cy="60" r="46" /></clipPath>
          </defs>
          <path fillRule="evenodd" fill={`url(#${goldId})`} d={coinSealPath} />
          <g clipPath={`url(#${clipId})`}>
            <g transform="translate(60 60) skewX(-18) translate(-60 -60)">
              <rect className="sweep" x="44" y="6" width="20" height="108" fill={`url(#${sweepId})`} transform="translate(-70 0)" />
            </g>
          </g>
        </>
      );
    case "draw":
      return (
        <>
          <defs><GoldGradient id={goldId} /></defs>
          <path className="solid" fillRule="evenodd" fill={`url(#${goldId})`} d={coinSealPath} />
          <circle className="ln" cx="60" cy="60" r="46" pathLength={100} fill="none" stroke="var(--gd-gold)" strokeWidth="1.6" />
          <path className="ln" d="M44.2 60 L44.2 44.2 L57.2 44.2 L57.2 21.2 L62.8 21.2 L62.8 44.2 L75.8 44.2 L75.8 60" pathLength={100} fill="none" stroke="var(--gd-gold)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
          <path className="ln" d="M44.2 60 L44.2 75.8 L57.2 75.8 L57.2 98.8 L62.8 98.8 L62.8 75.8 L75.8 75.8 L75.8 60" pathLength={100} fill="none" stroke="var(--gd-gold)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
        </>
      );
    case "unlock":
      return (
        <>
          <path fillRule="evenodd" fill="var(--gd-gold)" d="M60 14 A46 46 0 1 0 60 106 A46 46 0 1 0 60 14 Z M45 45 L75 45 L75 75 L45 75 Z" />
          <rect className="kcore" x="45" y="45" width="30" height="30" fill="var(--gd-gold-gleam)" opacity="0" />
          <g className="key" fill="var(--gd-gold)">
            <circle cx="60" cy="56" r="6.4" />
            <path d="M57.2 60 L62.8 60 L64.4 70 L55.6 70 Z" />
          </g>
          <circle className="kflash" cx="60" cy="60" r="46" fill="none" stroke="var(--gd-gold-flash)" strokeWidth="2.5" opacity="0" />
        </>
      );
    case "failover":
      return (
        <>
          <circle cx="60" cy="60" r="40" fill="none" stroke="var(--gd-gold)" strokeWidth="3.5" />
          <line x1="60" y1="24" x2="60" y2="96" stroke="var(--gd-gold)" strokeWidth="3.5" strokeLinecap="round" />
          <line className="glow" x1="60" y1="24" x2="60" y2="96" stroke="var(--gd-gold-flash)" strokeWidth="6" strokeLinecap="round" opacity="0" />
          <circle className="goldL" cx="42" cy="60" r="8.5" fill="var(--gd-gold)" />
          <circle className="blueL" cx="42" cy="60" r="7.25" fill="none" stroke="var(--gd-blue)" strokeWidth="3" opacity="0" />
          <circle className="blueR" cx="78" cy="60" r="7.25" fill="none" stroke="var(--gd-blue)" strokeWidth="3" />
          <circle className="goldR" cx="78" cy="60" r="8.5" fill="var(--gd-gold)" opacity="0" />
          <circle className="tok" cx="42" cy="60" r="4.5" fill="var(--gd-gold-highlight)" opacity="0" />
        </>
      );
    case "active":
      return (
        <>
          <circle cx="60" cy="60" r="40" fill="none" stroke="var(--gd-gold)" strokeWidth="3.5" />
          <line x1="60" y1="24" x2="60" y2="96" stroke="var(--gd-gold)" strokeWidth="3.5" strokeLinecap="round" />
          <circle className="ahalo" cx="42" cy="60" r="8.5" fill="none" stroke="var(--gd-gold)" strokeWidth="2" opacity="0" />
          <circle className="apulse" cx="42" cy="60" r="8.5" fill="var(--gd-gold)" />
          <circle cx="78" cy="60" r="7.25" fill="none" stroke="var(--gd-blue)" strokeWidth="3" />
        </>
      );
  }
}

/**
 * Canonical GoodDealer brand-tier SVG motion component bound to classes in `tokens/motion.css`.
 * Every shape uses CSS variables and per-instance `<defs>` IDs so multiple marks compose safely
 * under strict Desktop CSP and respect `prefers-reduced-motion`.
 */
export function BrandMotion({
  variant,
  size = 84,
  play = "loop",
  label,
  className,
  style,
}: BrandMotionProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/gu, "");
  // Prefix starts with `gd-motion-` so policy hex-color scans never mistake `url(#...)` for raw hex.
  const idPrefix = `gd-motion-${variant}-${uid}`;
  const playClass = play === "loop" ? "" : ` gd-motion--${play}`;
  const classes = `gd-brand-motion gd-${variant}${playClass}${className ? ` ${className}` : ""}`;
  const accessible = label === undefined
    ? { "aria-hidden": true as const }
    : { role: "img" as const, "aria-label": label };

  return (
    <span className={classes} data-brand-motion={variant} style={{ width: size, height: size, ...style }}>
      <svg className="mk" viewBox="0 0 120 120" focusable="false" {...accessible}>
        {renderVariantGraphic(variant, idPrefix)}
      </svg>
    </span>
  );
}
