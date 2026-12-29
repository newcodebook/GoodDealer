import type { CSSProperties } from "react";

import "./skeleton.css";

export interface SkeletonProps {
  /** Bar width (applied to single line, or to lines before trailing short bar). */
  width?: number | string;
  /** Height of each placeholder bar. @default 14 */
  height?: number | string;
  /** Number of stacked lines to render. @default 1 */
  lines?: number;
  radius?: number | string;
  /** Accessible status label when announcing loading progress to assistive tech. */
  label?: string;
  style?: CSSProperties;
}

/** Loading placeholder bars synced to surface tokens and reduced-motion preferences. */
export function Skeleton({ width, height, lines = 1, radius, label, style }: SkeletonProps) {
  const count = Math.max(1, Math.floor(lines));
  const barStyle: CSSProperties = {
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(radius === undefined ? {} : { borderRadius: radius }),
  };
  const a11y = label === undefined
    ? { "aria-hidden": true as const }
    : { role: "status" as const, "aria-busy": true as const, "aria-label": label };

  if (count === 1) {
    return <span className="gd-skeleton" {...a11y} style={{ ...barStyle, ...style }} />;
  }

  return (
    <div className="gd-skeleton-stack" {...a11y} style={style}>
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className="gd-skeleton"
          style={index === count - 1 && width === undefined ? { ...barStyle, width: "68%" } : barStyle}
        />
      ))}
    </div>
  );
}
