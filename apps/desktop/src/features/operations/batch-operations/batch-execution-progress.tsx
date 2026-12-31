import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { BrandMotion, ProgressBar } from "@gooddealer/ui";
import { useEffect, useState } from "react";

import "./marketplace-batch.css";

/**
 * Live progress strip for marketplace batch plans that execute and reconcile asynchronously
 * on the Host lane, preventing the waiting view from appearing stalled.
 */
export function BatchExecutionProgress({
  locale,
  label,
  completed,
  total,
  syncing = false,
}: {
  readonly locale: Locale;
  readonly label: string;
  readonly completed: number;
  readonly total: number;
  readonly syncing?: boolean;
}) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    setElapsedSeconds(0);
    const timer = setInterval(() => {
      setElapsedSeconds((value) => value + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="marketplace-batch-live">
      <BrandMotion variant="ripple" size={32} play="loop" />
      <div className="marketplace-batch-live-body">
        <span className="gd-t-body-2" role="status" aria-live="polite">{label}</span>
        <ProgressBar
          indeterminate={syncing || completed === 0 || total === 0}
          value={completed}
          max={Math.max(1, total)}
          height={5}
          tone="sync"
          label={label}
        />
        <span className="gd-t-meta">
          {copy.batchExecutionProgress
            .replace("{done}", String(completed))
            .replace("{total}", String(total))
            .replace("{seconds}", String(elapsedSeconds))}
        </span>
      </div>
    </div>
  );
}
