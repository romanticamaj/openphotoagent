import { opTypeKey } from "./model";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { etaText, formatDuration } from "../../lib/format";
import { ElapsedClock } from "../../lib/operations";
import type { Op } from "./model";

export type Variant = "inline" | "compact" | "card" | "full";

/** 06 §6.2: progress + ETA state + elapsed time, accumulated locally between events (ACT-007). */
export function OperationProgress({ op, variant = "compact", eta: showEta = true, unknown = false, sayElapsed = (x) => x }: { op: Op; variant?: Variant; /** false: the caller says it beside the count */ eta?: boolean; /** nothing is known about how far it is yet: a moving bar instead of 0 % */ unknown?: boolean; /** the time in words, where it stands alone. The caller's: this is in the first chunk, their words may not be */ sayElapsed?: (time: string) => string }) {
  const { t, i18n } = useTranslation();
  const running = op.status === "running";
  const clock = useMemo(() => new ElapsedClock(), []);
  // re-sync only when the server sends new state; between events the clock runs locally (ACT-007)
  useMemo(
    () =>
      clock.sync({
        serverTime: op.server_now_ms ?? Date.now(),
        localNow: Date.now(),
        activeMs: op.active_ms ?? 0,
        updatedAt: op.updated_at_ms ?? Date.now(),
        running,
      }),
    [clock, op.server_now_ms, op.active_ms, op.updated_at_ms, running],
  );
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(h);
  }, [running]);
  const elapsed = clock.elapsedMs(Date.now());
  const pct = Math.round((op.fraction ?? 0) * 100);
  // not known, or none: there is nothing to say about the time left, and never the code itself (ORG-UI-101)
  const eta = op.eta?.state === "unknown" || op.eta?.state === "none" ? undefined : op.eta?.state;
  const spent = formatDuration(elapsed, i18n.language).trim();
  const etaLabel = running && op.eta ? etaText(op.eta, i18n.language) : null;
  return (
    <div className={`op-progress op-${variant}`} data-status={op.status}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={unknown ? undefined : pct}
        data-unknown={unknown || undefined}
        aria-label={t(`activity.type.${opTypeKey(op)}`, { defaultValue: op.type })}
        className="h-1.5 w-full overflow-hidden rounded bg-[var(--surface-2)]"
      >
        <div className="op-fill h-full rounded bg-[var(--accent)]" style={unknown ? undefined : { transform: `scaleX(${pct / 100})`, transformOrigin: "left" }} />
      </div>
      <div className="flex justify-between text-xs tabular-nums text-[var(--text-muted)]">
        <span>{t(`activity.status.${op.status}`, { defaultValue: op.status })}</span>
        {eta && running && showEta ? <span data-eta={eta}>{etaLabel ?? t(`activity.eta.${eta}`, { defaultValue: eta })}</span> : null}
        <span data-testid="elapsed">{spent ? sayElapsed(spent) : null}</span>
      </div>
      {variant === "full" && Array.isArray(op.phases) ? (
        <ol className="op-stepper" aria-label={t("activity.phases")}>
          {(op.phases as Array<{ name: string; status: string }>).map((p) => (
            <li key={p.name} data-status={p.status} className={`op-step op-step-${p.status}`}>
              {t(`activity.phase.${p.name}`, { defaultValue: p.name })}
              {p.status === "skipped" ? ` · ${t("activity.skipped")}` : ""}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
