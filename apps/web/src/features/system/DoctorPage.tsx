// System check (06 §6.6): summary, then needs-action → attention → OK (collapsed), each problem with its fixes.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { ProblemCard } from "../../components/ProblemCard";
import { api } from "../../lib/api";
import { checkKey } from "../../lib/i18n";
import { PageShell, PageTitle } from "../../components/PageShell";
import { EmptyState } from "../../components/EmptyState";
import "./doctor.css";
import { formatDate } from "../../lib/dates";

export function DoctorPage() {
  const { t, i18n } = useTranslation();
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots });
  const wid = roots.data?.[0]?.worker_id;
  const doc = useQuery({ queryKey: ["doctor", wid], queryFn: () => api.doctor(wid!), enabled: Boolean(wid) });
  const rs = doc.data?.results ?? [];
  const by = (s: string) => rs.filter((r) => r.status === s);
  const title = (id: string) => t(`checks.${checkKey(id)}.title`, { defaultValue: id });
  const allGood = doc.isSuccess && rs.length > 0 && by("ok").length === rs.length;
  const passed = (
    // nothing to fix: what passed is the page's content, open under the card (DOC-027); with a problem it folds away
    <details open={allGood || undefined}>
      <summary className="cursor-pointer font-semibold">
        ✓ {t("doctor.ok")} ({by("ok").length})
      </summary>
      {/* two columns, each check with its result (DOC-026): a bare list of names said nothing about them */}
      <ul className="doctor-passed">
        {by("ok").map((r) => (
          <li key={r.check_id}>
            <span className="doctor-check-name">{title(r.check_id)}</span>
            <span className="doctor-check-result">{t("doctor.ok")}</span>
          </li>
        ))}
      </ul>
    </details>
  );
  // every check passed: the card is the page (DOC-025): what was looked at in plain words, when, and the way to look
  // again; the list of checks is one disclosure below
  const areas = [...new Set(by("ok").map((r) => AREAS[r.check_id.split(".")[0]]).filter(Boolean))];
  const summary = (
    <p data-testid="doctor-summary" className="tnum">
      {t("doctor.summary", { ok: by("ok").length, warn: by("warn").length, fail: by("fail").length + by("crashed").length })}
    </p>
  );
  return (
    <PageShell width="narrow" className="space-y-6" aria-labelledby="doctor-h">
      <div className="flex items-center gap-4">
        <PageTitle id="doctor-h">{t("doctor.title")}</PageTitle>
        {!allGood && (
          <Button variant="ghost" onClick={() => void doc.refetch()}>
            {t("doctor.recheck")}
          </Button>
        )}
      </div>
      {!allGood && summary}
      {(["fail", "warn"] as const).map((s) =>
        by(s).length ? (
          <section key={s} aria-labelledby={`h-${s}`} className="space-y-2">
            <h2 id={`h-${s}`} className="font-semibold">
              {s === "fail" ? "● " : "⚠ "}
              {t(`doctor.${s}`)}
            </h2>
            {by(s).map((r) =>
              r.code ? (
                <ProblemCard key={r.check_id} problem={{ code: r.code, params: r.params, fixes: r.fixes }} tone={s === "fail" ? "danger" : "warning"} />
              ) : (
                <p key={r.check_id}>{title(r.check_id)}</p>
              ),
            )}
          </section>
        ) : null,
      )}
      {/* every check passed: say so once, with the count, instead of a line above an empty page (EMPTY-010) */}
      {allGood ? (
        <div data-testid="doctor-all-good" className="doctor-all-good">
          <EmptyState icon="check" title={t("doctor.allGood")} body={t("doctor.allGoodBody", { n: by("ok").length })}
            action={{ label: t("doctor.recheck"), onClick: () => void doc.refetch() }}>
            <div className="doctor-facts">
              {areas.length > 0 && <p data-testid="doctor-checked">{t("doctor.checked", { areas: areas.map((a) => t(`doctor.area.${a}`)).join(t("doctor.areaJoin")) })}</p>}
              {summary}
              <p data-testid="doctor-checked-at" className="tnum whitespace-nowrap">{t("doctor.checkedAt", { time: formatDate(doc.dataUpdatedAt, "time", i18n.language) })}</p>
            </div>
            {passed}
          </EmptyState>
        </div>
      ) : passed}
    </PageShell>
  );
}

/** A check's family, in the words of the summary card: `gpu.driver` is about the graphics card. */
const AREAS: Record<string, string> = {
  gpu: "gpu", wsl: "gpu", runtime: "runtime", disk: "storage", fs: "storage", db: "data", search: "data",
  decode: "tools", tool: "tools", net: "net", os: "system", sys: "system", time: "system", worker: "engine", mcp: "engine", client: "engine",
};
