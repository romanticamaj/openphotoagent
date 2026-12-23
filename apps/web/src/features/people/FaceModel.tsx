// 「加強孩子辨識」 (ADR-0085): another face model, better with children, whose weights may only be used for
// non-commercial research. Never the default and never fetched before the person accepts that. The server downloads,
// computes every face again and changes over by itself; until then everything is found with the model there was.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api, ApiError, type FaceModel, type Operation } from "../../lib/api";
import { formatDate } from "../../lib/dates";
import { etaText, formatBytes, rangeText } from "../../lib/format";
import { fromApi, type Op } from "../activity/model";
import { OperationProgress } from "../activity/OperationProgress";
import "./find-person.css";
import "./face-model.css";

const KIDS = "insightface-buffalo-l";
const DECLINED = "opa.faces.model.no";
const HINTED = "opa.faces.model.hint";
const SEEN = "opa.faces.model.seen";
const recall = (key: string) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* asked again next time */
  }
};

function useFaceModel(): { model: FaceModel; kids: FaceModel["choices"][number] } | null {
  const q = useQuery({
    queryKey: ["face-settings"],
    queryFn: api.faceSettings,
    staleTime: 30_000,
    refetchInterval: (x) => (x.state.data?.model?.switching ? 2000 : false),
  });
  const model = q.data?.enabled ? q.data.model : undefined;
  const kids = model?.choices.find((c) => c.id === KIDS);
  return model && kids ? { model, kids } : null;
}

function useChoose() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) => api.chooseFaceModel(id, accept),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["operations"] });
      return qc.invalidateQueries({ queryKey: ["face-settings"] });
    },
  });
}

/** the way back, while what the old model computed is still here */
const canReturn = (m: FaceModel) => (m.previous && new Date(m.previous.until).getTime() > Date.now() ? m.previous : null);

export function FaceModelCard() {
  const at = useFaceModel();
  return at ? <Card model={at.model} kids={at.kids} /> : null;
}

function Card({ model, kids }: { model: FaceModel; kids: FaceModel["choices"][number] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [agree, setAgree] = useState(false);
  const [stopped, setStopped] = useState(false); // called off, a moment ago
  const [declined, setDeclined] = useState(() => recall(DECLINED) !== null);
  const choose = useChoose();
  const using = model.id === KIDS;
  const first = model.choices.find((c) => c.id !== KIDS);
  const other = first?.id;
  const target = using ? other : KIDS;
  const moving = model.switching;
  const ops = useQuery({
    queryKey: ["operations", "face-model"],
    // the download is an operation of its own; ids are in the order they were made
    queryFn: async () => {
      const [compute, fetched] = await Promise.all(["face.reembed&limit=5", "model.download&limit=20"].map((x) => api.operations(`status=all&type=${x}`)));
      return [...compute, ...fetched.filter((o) => o.subject?.id?.startsWith(`${KIDS}@`))].sort((a, b) => (a.id < b.id ? 1 : -1));
    },
    refetchInterval: moving ? 2000 : false,
  });
  // the last one tells how it ended: this card is just as right after a reload
  const op = moving ? ops.data?.find((o) => o.id === moving.operation_id) : ops.data?.[0];
  const was = useRef(Boolean(moving));
  useEffect(() => {
    if (was.current && !moving) void qc.invalidateQueries({ queryKey: ["operations", "face-model"] });
    was.current = Boolean(moving);
  }, [moving, qc]);
  const act = useMutation({
    mutationFn: (what: "pauseOp" | "resumeOp" | "cancelOp") => api[what](moving!.operation_id),
    onSuccess: (_, what) => setStopped(what === "cancelOp"),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["operations"] });
      return qc.invalidateQueries({ queryKey: ["face-settings"] });
    },
  });
  // the button that was pressed is gone with its step: focus stays with the card
  const box = useRef<HTMLElement>(null);
  const pressed = useRef(false);
  const sent = useRef(false);
  const stage = moving ? "moving" : using ? "using" : declined ? "declined" : "offer";
  useEffect(() => {
    if (pressed.current && document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [stage]);
  const time = (e: { photos: number; low_s: number; high_s: number }) => t("faces.model.time", { n: e.photos.toLocaleString(i18n.language), range: rangeText(e.low_s, e.high_s, i18n.language) });
  const start = (id: string, accept: boolean) => {
    if (sent.current) return; // a second click comes before the button has changed
    sent.current = pressed.current = true;
    setStopped(false);
    choose.mutate({ id, accept }, { onSettled: () => void (sent.current = false) });
  };
  const decline = (no: boolean) => {
    pressed.current = true;
    remember(DECLINED, no ? "1" : null);
    setDeclined(no);
  };

  const refused = choose.error instanceof ApiError ? (choose.error.body as Body | null) : null;
  const problem = choose.isError
    ? (refused?.detail ?? refused ?? {})
    : !moving && !choose.isPending && op?.status === "failed" ? (op.error ?? {}) : null;
  // an error without its details must not show its own blanks: 「無法連線到 {host}」
  const told = problem ? t(`errors.${problem.code}.title`, { ...problem.params, defaultValue: "" }) : "";
  const back = canReturn(model);
  const busy = choose.isPending ? { code: "BUSY", message: t("common.working") } : null;
  return (
    <section ref={box} tabIndex={-1} data-testid="face-model" className="face-model" aria-labelledby="face-model-h">
      <h2 id="face-model-h" className="section-heading">{t("faces.model.title")}</h2>
      {stage === "declined" ? (
        <p>
          {t("faces.model.declined")} <button type="button" className="underline" onClick={() => decline(false)}>{t("faces.model.lookAgain")}</button>
        </p>
      ) : (
        <p>{t(using ? "faces.model.using" : "faces.model.what")}</p>
      )}
      {stopped && !moving && !using ? <p role="status">{t("faces.model.stopped")}</p> : null}
      {problem && stage !== "declined" ? (
        <div role="alert" className="find-trouble">
          <StudioIcon name="alert" />
          <div>
            <p className="font-semibold">{told && !told.includes("{") ? told : t("faces.model.failed")}</p>
            <p className="text-sm text-[var(--text-muted)]">{t("faces.model.still")}</p>
          </div>
          {target && (using || kids.accepted) ? <Button disabledReason={busy} onClick={() => start(target, false)}>{t("faces.find.tryAgain")}</Button> : null}
          <Link to="/system/doctor" className="touch-row text-sm underline">{t("faces.find.doctor")}</Link>
        </div>
      ) : null}
      {moving ? (
        <Moving moving={moving} op={op} toKids={!using} acting={act.isPending} failed={act.isError} act={(what) => {
          pressed.current = what === "cancelOp";
          if (what === "cancelOp") setAgree(false); // asked again from an empty box
          act.mutate(what);
        }} />
      ) : using ? (
        other ? (
          <div>
            <Button variant="ghost" disabledReason={busy} onClick={() => start(back?.id ?? other, false)}>{t(back ? "faces.model.back" : "faces.model.backAgain")}</Button>
            {back ? <p className="text-sm text-[var(--text-muted)]">{t("faces.model.until", { when: formatDate(back.until, "dateTime", i18n.language) })}</p> : null}
            {!back && first?.estimate?.photos ? <p className="tnum text-sm text-[var(--text-muted)]">{time(first.estimate)}</p> : null}
          </div>
        ) : null
      ) : declined ? null : (
        <>
          <ul className="face-model-facts">
            <li>{t("faces.model.limit")}</li>
            {kids.installed ? null : <li className="tnum">{t("faces.model.size", { size: formatBytes(kids.size_bytes, i18n.language) })}</li>}
            <li>{t("faces.model.cost")}</li>
            {kids.estimate?.photos ? <li className="tnum">{time(kids.estimate)}</li> : null}
            <li>{t("faces.model.return")}</li>
            <li>
              <strong>{t("faces.model.terms")}</strong>{" "}
              {kids.license_url?.startsWith("https://") ? <a href={kids.license_url} target="_blank" rel="noreferrer" className="underline">{t("faces.model.termsLink")}</a> : null}
              {kids.model_name || kids.source ? <span data-testid="face-model-source" className="block text-xs text-[var(--text-muted)]" translate="no">{[kids.model_name, kids.source].filter(Boolean).join(" · ")}</span> : null}
            </li>
          </ul>
          <label className="face-model-agree">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            {t("faces.model.agree")}
          </label>
          <div className="flex flex-wrap items-start gap-2">
            <Button
              disabledReason={busy ?? (agree ? null : { code: "FACE_MODEL_LICENSE_REQUIRED", message: t("faces.model.agreeFirst") })}
              onClick={() => start(KIDS, true)}
            >
              {t(kids.installed ? "faces.model.agreeStart" : "faces.model.agreeDownload")}
            </Button>
            <Button variant="ghost" onClick={() => decline(true)}>{t("faces.model.no")}</Button>
          </div>
        </>
      )}
    </section>
  );
}
type Issue = { code?: string; params?: Record<string, unknown> };
type Body = Issue & { detail?: Issue };

const STEPS = ["download", "compute", "done"] as const;

function Moving({ moving: m, op, toKids, acting, failed, act }: {
  moving: NonNullable<FaceModel["switching"]>; op?: Operation; toKids: boolean; acting: boolean; failed: boolean;
  act: (what: "pauseOp" | "resumeOp" | "cancelOp") => void;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const bytes = m.phase === "downloading";
  const now = bytes ? 0 : 1;
  const mine = op ? fromApi(op) : null;
  const eta = !m.paused && mine?.eta ? etaText(mine.eta, i18n.language) : null;
  // the operation hears from the worker first: the further of the two is where it is
  const done = Math.max(m.done, Number((mine?.progress as { done?: number } | undefined)?.done ?? 0));
  const size = (x: number) => (bytes ? formatBytes(x, i18n.language) : n(x));
  // the operation is asked for apart from the settings: what it says of itself is late by one answer
  const shown: Op = { ...(mine ?? { id: m.operation_id, type: "face.reembed" }), status: m.paused ? "paused" : mine && mine.status !== "paused" ? mine.status : "running", fraction: m.total ? Math.min(1, done / m.total) : 0 };
  const why = shown.status === "waiting" ? mine?.waiting_reason : null;
  const waits = why ? t([`faces.model.wait.${why}`, "faces.model.wait.other"]) : null;
  return (
    <>
      <ol className="face-model-steps" aria-label={t("faces.model.steps")}>
        {STEPS.map((s, i) => (
          <li key={s} data-step={i < now ? "done" : i === now ? "now" : "next"} aria-current={i === now ? "step" : undefined}>
            <span aria-hidden="true">{i < now ? <StudioIcon name="check" size={14} /> : i + 1}</span>
            {t(`faces.model.step.${s}`)}
            {i < now ? <span className="sr-only">{t("faces.model.stepDone")}</span> : null}
          </li>
        ))}
      </ol>
      {m.total ? (
        <p className="tnum">
          {t(bytes ? "faces.model.bytes" : "faces.model.faces", { done: size(done), total: size(m.total) })}
          {eta ? t(mine?.eta?.state === "rough" ? "faces.model.left" : "faces.model.eta", { eta }) : null}
        </p>
      ) : null}
      <OperationProgress op={shown} eta={false} sayElapsed={(elapsed) => t("faces.model.elapsed", { elapsed })} />
      {waits ? <p>{waits}</p> : null}
      <p className="text-sm text-[var(--text-muted)]">{t(m.paused ? "faces.model.held" : "faces.model.meanwhile")}</p>
      <div className="flex flex-wrap gap-2" aria-busy={acting || undefined}>
        <Button variant="ghost" onClick={() => !acting && act(m.paused ? "resumeOp" : "pauseOp")}>{t(m.paused ? "faces.model.resume" : "faces.model.pause")}</Button>
        <Button variant="ghost" onClick={() => !acting && act("cancelOp")}>{t(toKids ? "faces.model.cancel" : "faces.model.cancelBack")}</Button>
      </div>
      {failed ? <p role="alert">{t("faces.model.actFailed")}</p> : null}
    </>
  );
}

/** One line on 人物 and 「找一個人」: whose results these are while the change runs, and once that it is done. */
export function FaceModelNote() {
  const { t } = useTranslation();
  const at = useFaceModel();
  const choose = useChoose();
  const [seen, setSeen] = useState(() => recall(SEEN));
  if (!at) return null;
  if (at.model.switching)
    return (
      <p data-testid="face-model-note" role="status" className="find-note">
        <span>{t("faces.model.oldResults")}</span>
        <Link to="/settings/faces" className="underline">{t("faces.model.progress")}</Link>
      </p>
    );
  const back = at.model.id === KIDS ? canReturn(at.model) : null;
  if (!back || seen === back.until) return null;
  return (
    <p data-testid="face-model-note" role="status" className="find-note">
      <span>{t("faces.model.changed")}</span>
      <button type="button" className="underline" onClick={() => !choose.isPending && choose.mutate({ id: back.id, accept: false })}>{t("faces.model.back")}</button>
      <button type="button" className="underline" onClick={() => (remember(SEEN, back.until), setSeen(back.until))}>{t("faces.model.ok")}</button>
      {choose.isError ? <span role="alert">{t("faces.model.actFailed")}</span> : null}
    </p>
  );
}

/** Beside the photos of someone whose results keep being wrong (FACE-UI-092): one time, for one person. */
export function FaceModelHint() {
  const { t } = useTranslation();
  const at = useFaceModel();
  const [quiet, setQuiet] = useState(() => recall(HINTED) !== null || recall(DECLINED) !== null);
  const show = !quiet && at !== null && at.model.id !== KIDS && !at.model.switching;
  useEffect(() => {
    if (show) remember(HINTED, "1");
  }, [show]);
  if (!show) return null;
  return (
    <p data-testid="face-model-hint" className="find-note">
      <span>{t("faces.model.hint")}</span>
      <Link to="/settings/faces" className="underline">{t("faces.model.look")}</Link>
      <button type="button" className="underline" onClick={() => setQuiet(true)}>{t("faces.model.hintNo")}</button>
    </p>
  );
}
