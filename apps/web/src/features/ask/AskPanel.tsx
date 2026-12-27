// 「AI 問照片」 side panel (10 §9.1, §9.3): ⌘J / the top-bar button. Each turn streams its steps with an estimate
// while running and the elapsed time after (invariant 9); the parsed conditions are chips the user can remove and
// re-run without re-parsing (ASK-SSE-004); cloud mode is always visible (ASK-PRV-001); a machine without a GPU
// gets two ways forward instead of an error (ASK-PRV-005). Plan cards come from the plan's own data (ASK-ACT-002).
import { PanelClose } from "../../components/PanelClose";
import { takePendingAsk, useAskRequest, type AskRequest } from "../../lib/askBus";
import { CopyDraft, targetName } from "./CopyDraft";
import "./assistant.css";
import { videoIntent, type VideoIntent } from "./videoIntent";
import { readOnlyDemo } from "../../lib/demo";
import { AskVideo } from "./AskVideo";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { api, mediaUrl } from "../../lib/api";
import { memoryGrid } from "../memories/OnThisDay";
import { forgetThread, loadThread, saveThread } from "./thread";
import { askedAs, placeName } from "../search/searchPlan";
import { initialTurn, photoStatus, reduce, renderAnswer, seconds, streamAsk, type Step, type Turn } from "./stream";

const Lightbox = lazy(() => import("../viewer/Lightbox").then((m) => ({ default: m.Lightbox })));

const SLOW_OK = "opa.ask.slowLocal";
/** How far from the end still counts as reading the newest message. */
const NEAR_END = 48;
const STARTERS = ["ask.starter.a", "ask.starter.b", "ask.starter.c", "ask.starter.d"] as const;
const STARTER_MAX = 4;

function starters(own: string[], ready: string[]): string[] {
  return [...new Set([...own, ...ready])].slice(0, Math.max(STARTER_MAX, own.length));
}

function slowAccepted(): boolean {
  try {
    return localStorage.getItem(SLOW_OK) === "1";
  } catch {
    return false;
  }
}

/** What was asked about single photos, until the page goes: the viewer builds its panel again for every photo, and
 * going back to one had lost its questions (ASK-UI-082). */
let photoTurns: Turn[] = [];
const PHOTO_TURNS = 60;

/** `kept`: the panel's conversation, which outlives the panel (ASK-UI-077); 「問這張」 has its own while the viewer is open. */
export function useAsk(kept = false) {
  const [start] = useState(() => (kept ? loadThread() : { id: null, turns: photoTurns }));
  const [turns, setTurns] = useState<Turn[]>(start.turns);
  const conversation = useRef<string | null>(start.id);
  useEffect(() => {
    if (kept && turns.length) saveThread({ id: conversation.current, turns });
    if (!kept) photoTurns = turns.filter((x) => x.status !== "streaming").slice(-PHOTO_TURNS);
  }, [kept, turns]);
  const abort = useRef<AbortController | null>(null);
  const busy = turns.at(-1)?.status === "streaming";
  const run = async (question: string, extra: Record<string, unknown> = {}) => {
    const idx = turns.length;
    const about = (extra.context as { scope?: string; photo_ids?: string[] } | undefined)?.scope === "photo" ? (extra.context as { photo_ids: string[] }).photo_ids[0] : undefined;
    setTurns((ts) => [...ts, { ...initialTurn(question), ...(about ? { about } : {}), ...(extra.filters ? { edited: true } : {}) }]);
    abort.current = new AbortController();
    await streamAsk(
      { message: question, ...extra, ...(kept && conversation.current ? { conversation_id: conversation.current } : {}) },
      (e) => {
        const id = e.event === "turn.started" ? (e.data as { conversation_id?: string | null }).conversation_id : undefined;
        if (id) conversation.current = id;
        setTurns((ts) => ts.map((t, i) => (i === idx ? reduce(t, e) : t)));
      },
      abort.current.signal,
    ).catch(() => setTurns((ts) => ts.map((t, i) => (i === idx && t.status === "streaming" ? { ...t, status: "failed" } : t))));
  };
  const stop = () => {
    const id = turns.at(-1)?.turnId;
    if (id) void api.cancelAsk(id);
  };
  const showVideo = (question: string, video: VideoIntent) =>
    setTurns((ts) => [...ts, { ...initialTurn(question), mode: "local", status: "completed", video }]);
  const reset = () => {
    if (busy) stop();
    abort.current?.abort();
    conversation.current = null;
    forgetThread();
    setTurns([]);
  };
  return { turns, busy, run, showVideo, stop, reset };
}

function StepRow({ s }: { s: Step }) {
  const { t } = useTranslation();
  const time = s.status === "running" ? (s.eta_ms ? t("ask.eta", { s: seconds(s.eta_ms) }) : "") : s.elapsed_ms !== undefined ? t("ask.elapsed", { s: seconds(s.elapsed_ms) }) : "";
  const mark = s.status === "running" ? "◐" : s.status === "ok" ? "✓" : "✕";
  return (
    <li data-testid="ask-step" className="flex items-baseline gap-2 text-sm">
      <span aria-hidden="true">{mark}</span>
      <span>{s.label}</span>
      {s.summary ? <span className="text-[var(--text-muted)]">{s.summary}</span> : null}
      <span className="tnum ml-auto text-xs text-[var(--text-muted)]">{time}</span>
    </li>
  );
}

/** The trace of a turn: open while it runs, one line (how many steps, how long) once it is over (ASK-UI-064). */
function Steps({ steps, running }: { steps: Step[]; running: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!steps.length) return null;
  const total = steps.reduce((ms, s) => ms + (s.elapsed_ms ?? 0), 0);
  return (
    <div className="ask-steps">
      {running ? null : (
        <button type="button" className="ask-steps-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <span aria-hidden="true" className="ask-chevron" />
          {t("ask.steps.summary", { n: steps.length, s: seconds(total) })}
        </button>
      )}
      {/* folded, not removed: the rows stay in the page for whoever expands them */}
      <ul id={id} hidden={!running && !open} className="space-y-1">
        {steps.map((s) => (
          <StepRow key={s.id} s={s} />
        ))}
      </ul>
    </div>
  );
}

const NEXT_STRIP = 6;

/** What the suggested word would show, before going there (ASK-UI-061): the search page's own first photos. */
function SuggestStrip({ q, onGo }: { q: string; onGo?: () => void }) {
  const { t, i18n } = useTranslation();
  const [items, setItems] = useState<Array<{ id: string; ch?: string | null }>>([]);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => api.search({ q, limit: NEXT_STRIP, facets: [], lang: i18n.language }))
      .then((r) => {
        if (live) setItems(r.items.slice(0, NEXT_STRIP).map((x) => ({ id: x.asset_id, ch: x.ch })));
      })
      .catch(() => {
        /* no preview: the word is still a link */
      });
    return () => {
      live = false;
    };
  }, [q, i18n.language]);
  if (!items.length) return null;
  return (
    <Link to="/search" search={{ q }} onClick={onGo} aria-label={t("ask.next.preview", { q, n: items.length })} className="block">
      <span data-testid="ask-next-photos" className="ask-next-photos">
        {items.map((x) => (
          <img key={x.id} src={mediaUrl(x.id, "t256", x.ch)} alt="" loading="lazy" />
        ))}
      </span>
    </Link>
  );
}

export function chipLabel(t: (k: string, o?: Record<string, unknown>) => string, key: string, v: unknown, names: Record<string, string> = {}): string {
  if (key === "taken_at") {
    const r = (v ?? {}) as { from?: string; to?: string };
    // the last day in it, as the planner says it: the range's end is exclusive (ASK-DATE-002)
    const last = r.to ? new Date(Date.parse(`${r.to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : "";
    return t("ask.chipDate", { from: r.from ?? "", to: last });
  }
  if (key === "month_day") return t("ask.chipDay", { day: String(v ?? "") }); // every year's (SRCH-PLAN-026)
  if (key === "place") return t("search.placeChip", { name: placeName(String((v as { city?: string } | undefined)?.city ?? "")) }); // ADR-0095
  if (key === "tags_any" || key === "tags_all") return t("ask.chipTag", { tag: ((v as string[]) ?? []).map((x) => names[x] ?? x).join("、") });
  if (key === "persons_all" || key === "persons_any") return t("ask.chipPerson", { names: ((v as string[]) ?? []).map((x) => names[x] ?? "?").join("、") });
  return key;
}

const STRIP = 8;

/** On a phone the panel covers the page a link goes to (ASK-UI-086). */
function coversPage(): boolean {
  return window.matchMedia?.("(max-width: 720px)").matches ?? false;
}

function Answer({ text, onPhoto, hashes }: { text: string; onPhoto?: (id: string, from: HTMLElement) => void; hashes?: Record<string, string | null> }) {
  const { t } = useTranslation();
  const parts = renderAnswer(text);
  const photos = parts.filter((p) => p.kind === "photo");
  return (
    <div data-testid="ask-answer" className="space-y-2 text-sm leading-relaxed">
      <p>
        {parts.map((p, i) => (p.kind === "bold" ? <strong key={i}>{p.text}</strong> : p.kind === "text" ? <span key={i}>{p.text}</span> : null))}
      </p>
      {photos.length > 0 && (
        <ul aria-label={t("ask.cited")} className="flex flex-wrap gap-2">
          {photos.map((p) =>
            p.kind === "photo" ? (
              <li key={p.id}>
                <button type="button" onClick={(e) => onPhoto?.(p.id, e.currentTarget)} aria-label={t("ask.openPhoto")} className="block overflow-hidden rounded-[var(--radius-sm)]">
                  <img src={mediaUrl(p.id, "t512", hashes?.[p.id])} alt="" width={72} height={72} className="h-[72px] w-[72px] object-cover" />
                </button>
              </li>
            ) : null,
          )}
        </ul>
      )}
    </div>
  );
}

/** Where to go for what a question cannot do here (ASK-UI-081): the server's notice codes. */
const PLACES = {
  go_duplicates: ["/duplicates", "ask.go.duplicates"],
  about_app: ["/settings/assistant", "ask.go.assistant"],
  place_unused: ["/map", "ask.go.map"],
  faces_off: ["/settings/faces", "ask.go.faces"],
} as const;

export function TurnView({ turn, onRerun, onOpen, onPhoto }: { turn: Turn; onRerun: (filters: Record<string, unknown>, text: string) => void; onOpen?: () => void; /** a photo of the answer, among the others of it */ onPhoto?: (from: HTMLElement, ids: string[], at: number, hashes?: Record<string, string | null>) => void }) {
  const { t } = useTranslation();
  const [edited, setEdited] = useState<Record<string, unknown> | null>(null);
  const [noText, setNoText] = useState(false);
  // the chip that was pressed is gone: focus goes to what comes next, not to the page (ASK-UI-087)
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (edited !== null) again.current?.focus();
  }, [edited]);
  const leave = () => {
    if (coversPage()) onOpen?.();
  };
  const asked = turn.photos?.asked ?? { query: turn.filters?.text ?? "", filters: turn.filters?.applied ?? {} };
  // one word, one chip: a subject that is a tag as well shows as the tag, and goes with it (ASK-UI-080)
  const applied = turn.filters?.applied ?? {};
  const tagged = ((applied.tags_any as string[] | undefined) ?? []).map((k) => turn.filters?.names?.[k]);
  const asTag = Boolean(turn.filters?.carried && tagged.length === 1 && tagged[0] === turn.filters.text);
  const carried = turn.filters?.carried && turn.filters.text && !noText && !asTag ? turn.filters.text : null;
  // the number is said once: an answer that is only 「找到 3 張。」 gives way to the line above the photos, and one that
  // names the number in its own words needs no such line (ASK-UI-079)
  const n = turn.photos?.role === "candidates" ? turn.photos.total : 0;
  const plain = turn.text.replace(/[,，]/g, "").trim();
  const onlyCount = n > 0 && turn.status === "completed" && !turn.photos?.alike && plain === `找到 ${n} 張。`;
  const saysCount = new RegExp(`(^|\\D)${n}(\\D|$)`).test(plain);
  const cited = renderAnswer(turn.text).flatMap((p) => (p.kind === "photo" ? [p.id] : []));
  const filters = edited ?? turn.filters?.applied ?? {};
  return (
    <article className="ask-turn">
      {/* two speakers, two shapes (ASK-UI-063); who is speaking is read out, not printed */}
      <p data-testid="ask-user" className="ask-bubble ask-user text-sm">
        <span className="sr-only">{t("ask.you")}：</span>
        {turn.question}
        {turn.edited ? <span className="ask-edited">{t("ask.edited")}</span> : null}
      </p>
      <div data-testid="ask-assistant" className="ask-bubble ask-assistant space-y-2">
      <span className="sr-only">{t("ask.ai")}：</span>
      <Steps steps={turn.steps} running={turn.status === "streaming"} />
      {turn.filters && (Object.keys(turn.filters.applied).length > 0 || turn.filters.carried) ? (
        <div className="flex flex-wrap items-center gap-2">
          {carried ? (
            // the subject a follow-up took over from the question before it (ASK-UI-080)
            <button type="button" aria-label={t("ask.removeChip", { label: t("ask.chipText", { text: carried }) })} onClick={() => { setNoText(true); setEdited({ ...filters }); }} className="ask-chip">
              {t("ask.chipText", { text: carried })} ×
            </button>
          ) : null}
          {Object.entries(filters).map(([k, v]) => (
            <button
              key={k}
              type="button"
              aria-label={t("ask.removeChip", { label: chipLabel(t, k, v, turn.filters?.names) })}
              onClick={() => { if (asTag && k === "tags_any") setNoText(true); setEdited(Object.fromEntries(Object.entries(filters).filter(([x]) => x !== k))); }}
              className="ask-chip"
            >
              {chipLabel(t, k, v, turn.filters?.names)} ×
            </button>
          ))}
          {edited !== null ? (
            <button ref={again} type="button" onClick={() => onRerun(edited, noText ? "" : (turn.filters?.text ?? ""))} className="ask-chip ask-rerun">
              {t("ask.rerun")}
            </button>
          ) : null}
        </div>
      ) : null}
      {/* the answer first, then what it is about: 「在搜尋頁看全部」 came before it (round 139, ASK-UI-024) */}
      {turn.status === "streaming" && !turn.text ? (
        <p data-testid="ask-pending" role="status" className="ask-pending text-sm">
          <span>{t("ask.pending")}</span>
          <span aria-hidden="true" className="ask-dots"><i /><i /><i /></span>
        </p>
      ) : null}
      {turn.text && !onlyCount ? <Answer text={turn.text} hashes={turn.photos?.hashes} onPhoto={onPhoto && ((id, from) => onPhoto(from, cited, cited.indexOf(id), turn.photos?.hashes))} /> : null}
      {turn.video && <AskVideo intent={turn.video} onOpen={onOpen} />}
      {turn.notices.flatMap((n) => (n.code in PLACES ? [PLACES[n.code as keyof typeof PLACES]] : [])).map(([to, label]) => (
        <p key={to} className="text-sm"><Link to={to} onClick={onOpen} className="ask-primary">{t(label)}</Link></p>
      ))}
      {turn.notices.some((notice) => notice.code === "organize_clarify") && (
        // why there is no plan, and the one place plans are made: a link only, nothing here applies anything (ASK-UI-062)
        <div data-testid="ask-organize-card" className="ask-card text-sm">
          <p>{t("ask.organize.why")}</p>
          <Link to="/organize" onClick={onOpen} className="ask-primary">{t("askCopy.wizard")}</Link>
        </div>
      )}
      {turn.suggest?.length ? (
        // the strict answer found nothing; this is another, looser search and says so: 「找不到」 next to
        // 「（20 張以上）」 read as both at once (UX audit 152, ASK-UI-060). Clickable, worded as the search page words
        // them (round 137, ASK-UI-022); after the answer (round 138, ASK-UI-023)
        <div role="group" aria-label={t("ask.next.title")} data-testid="ask-next" className="ask-card space-y-2 text-sm">
          <p aria-hidden="true" className="ask-card-title">{t("ask.next.title")}</p>
          {/* the answer above already said nothing matched: this only offers the looser search (UX audit 155) */}
          <p>{t("ask.next.looser")}</p>
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--text-muted)]">{t("search.tryInstead")}</span>
            {turn.suggest.map((x) => (
              <Link key={x.q} to="/search" search={{ q: x.q }} onClick={leave} className="chip">
                {t("search.tryWord", { q: x.q, n: x.n.toLocaleString() })}
              </Link>
            ))}
          </p>
          {turn.status === "completed" ? <SuggestStrip q={turn.suggest[0]!.q} onGo={leave} /> : null}
        </div>
      ) : null}
      {/* nothing found is said by the answer: 「找到 0 張」 after it said it again (round 140, ASK-UI-025) */}
      {turn.photos && turn.photos.role === "candidates" && turn.photos.total > 0 && (turn.photos.alike || onlyCount || !saysCount) ? (
        <p data-testid="ask-photos-total" className="text-sm text-[var(--text-muted)]">
          {t(turn.photos.alike ? "ask.foundAlike" : "ask.found", { n: turn.photos.total.toLocaleString(), more: turn.photos.alike?.toLocaleString() })}
        </p>
      ) : null}
      {turn.photos && turn.photos.role === "candidates" && turn.photos.items.length > 0 ? (
        // what the answer is about, next to it: a number alone is hard to trust (ASK-UI-010)
        <div className="space-y-1">
          <ul data-testid="ask-photos" aria-label={t("ask.cited")} className="grid grid-cols-4 gap-1">
            {turn.photos.items.slice(0, STRIP).map((id, i) => (
              <li key={id}>
                <button type="button" className="ask-photo block w-full" aria-label={t("ask.openPhoto")} onClick={(e) => onPhoto?.(e.currentTarget, turn.photos!.items, i, turn.photos?.hashes)}>
                  <img src={mediaUrl(id, "t256", turn.photos?.hashes?.[id])} alt="" loading="lazy" className="aspect-square w-full rounded-[var(--radius-sm)] object-cover" />
                </button>
              </li>
            ))}
          </ul>
          <Link to="/search" search={{ q: askedAs(asked.query, asked.filters, turn.filters?.names) || turn.question }} onClick={leave} className="text-sm text-[var(--accent)] underline">
            {t("ask.seeAll", { n: turn.photos.total.toLocaleString() })}
          </Link>
        </div>
      ) : null}
      {turn.cards.map((c) => (
        <div key={c.payload.plan_id} data-testid="ask-plan-card" className="space-y-1 rounded-[var(--radius-md)] border border-[var(--border)] p-3 text-sm">
          <p className="flex justify-between font-semibold">
            <span>{t("ask.plan.title")}</span>
            <span className="text-[var(--warn,var(--accent))]">{t("ask.plan.pending")}</span>
          </p>
          <p className="break-all">{t("ask.plan.summary", {
            action: c.payload.action === "copy" ? t("askCopy.action") : t("askCopy.unsupported"),
            count: c.payload.count, target: targetName(c.payload.target),
          })}</p>
          <p className="text-xs text-[var(--text-muted)]">{t("ask.plan.note")}</p>
          <Link to="/plans/$planId" onClick={onOpen} params={{ planId: c.payload.plan_id }} className="inline-block py-2 text-[var(--accent-ink)] underline">
            {t("ask.plan.open")}
          </Link>
        </div>
      ))}
      {turn.status === "cancelled" ? <p className="text-xs text-[var(--text-muted)]">{t("ask.cancelled")}</p> : null}
      {turn.status === "failed" ? <p role="alert" className="text-xs">{t("ask.failed")}</p> : null}
      </div>
    </article>
  );
}

export function AskPanel({ open, onClose, local = false, closing = false }: { open: boolean; onClose: () => void; local?: boolean; /** leaving: still drawn, out of reach (MOTION-032) */ closing?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const demo = readOnlyDemo();
  const [demoQuery, setDemoQuery] = useState("");
  const settings = useQuery({ queryKey: ["assistant-settings"], queryFn: api.assistantSettings, enabled: open && !demo });
  const sugg = useQuery({ queryKey: ["ask-suggestions"], queryFn: () => api.askSuggestions(), enabled: open && !demo });
  const { turns, busy, run, showVideo, stop, reset } = useAsk(true);
  const [viewing, setViewing] = useState<{ photos: Array<{ id: string; ch?: string }>; at: number } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [q, setQ] = useState("");
  const [slow, setSlow] = useState(slowAccepted);
  // An explicit selection is an attachment for just one local draft. Never reuse the previous text.
  const [ids, setIds] = useState<string[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // the thread follows its newest message unless the reader scrolled up to an older one (ASK-UI-067, 068)
  const thread = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const el = thread.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [turns]);
  const receive = (request: AskRequest) => {
    setIds(typeof request === "string" ? null : request.photoIds);
    setQ(typeof request === "string" ? request : "");
    input.current?.focus();
  };
  useAskRequest(receive);
  useEffect(() => {
    if (!open) return;
    const waiting = takePendingAsk();
    if (waiting) receive(waiting);
  }, [open]);
  useEffect(() => {
    if (open && !ids) input.current?.focus();
  }, [open, ids]);
  // Esc closes the panel from anywhere inside it; the shell returns focus to whatever opened it (A11Y-011)
  useEffect(() => {
    if (!open || closing) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[data-testid="lightbox"]')) return; // the lightbox owns Esc while it is open
      e.preventDefault();
      if (busy) stop();
      onClose();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [open, closing, busy, stop, onClose]);
  if (!open) return null;
  const s = demo ? undefined : settings.data;
  const cloud = !ids && s?.provider === "openai_compat";
  const needsAdvice = s && !ids && !cloud && s.advice === "external_or_slow_local" && !slow;
  const ask = (text: string) => {
    if (!text.trim() || busy) return;
    setQ("");
    follow.current = true; // whoever just asked wants to see the answer
    input.current?.focus(); // a starter chip goes as it is pressed: the keyboard stays here, on the field (ASK-UI-072)
    const video = videoIntent(text, local);
    if (demo) setDemoQuery(video ? "" : text.trim());
    if (video) return showVideo(text, video);
    if (demo) return;
    void run(text).then(() => qc.invalidateQueries({ queryKey: ["ask-suggestions"] }));
  };
  return (
    <aside aria-label={t("ask.title")} className="ask-panel flex flex-col gap-3 border-l border-[var(--border)] bg-[var(--surface-1,var(--bg))] p-4" data-testid="ask-panel" data-exiting={closing || undefined} inert={closing || undefined}>
      <header className="flex items-center gap-2">
        <h2 className="section-heading">{t("ask.title")}</h2>
        {s ? (
          <span data-testid="ask-mode" className="rounded-full border border-[var(--border)] px-2 text-xs">
            {t(cloud ? "ask.mode.cloud" : "ask.mode.local")}
          </span>
        ) : null}
        <span className="flex-1" />
        {turns.length ? (
          <button type="button" className="chip" onClick={() => { reset(); setQ(""); input.current?.focus(); }}>{t("ask.newThread")}</button>
        ) : null}
        <PanelClose label={t("ask.closePanel")} onClose={onClose} />
      </header>
      {cloud ? (
        <p data-testid="ask-cloud-warning" role="note" className="rounded-[var(--radius-sm)] border border-[var(--border)] p-2 text-xs">
          {t("ask.cloudWarning")}
        </p>
      ) : null}
      {needsAdvice ? (
        <div id="ask-cpu-advice" data-testid="ask-cpu-advice" className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3 text-sm">
          <p>{t("ask.cpuAdvice")}</p>
          <div className="flex flex-wrap gap-2">
            <Link to="/settings/assistant" className="btn btn-sm rounded-[var(--radius-sm)] bg-[var(--accent)] px-2 text-[var(--accent-fg)]">
              {t("ask.cpuSettings")}
            </Link>
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.setItem(SLOW_OK, "1");
                } catch {
                  /* private mode: the choice lasts for this page only */
                }
                setSlow(true);
              }}
              className="rounded-[var(--radius-sm)] border border-[var(--border)] px-2 py-1"
            >
              {t("ask.cpuSlow")}
            </button>
          </div>
        </div>
      ) : null}
      <div
        ref={thread}
        data-testid="ask-thread"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END;
        }}
        className={ids ? "min-h-0 space-y-3 overflow-y-auto" : "flex-1 space-y-3 overflow-y-auto"}
        aria-live="polite"
      >
        {turns.map((turn, i) => (
          <TurnView key={i} turn={turn} onOpen={onClose} onPhoto={(from, ids, at, hashes) => { opener.current = from; setViewing({ photos: ids.map((id) => ({ id, ch: hashes?.[id] ?? undefined })), at }); }} onRerun={(filters, text) => void run(turn.question, { filters, text })} />
        ))}
        {demo && !ids && (
          <div className="space-y-2 text-sm">
            <p>{t("studio.demoAsk")}</p>
            <button type="button" className="chip" onClick={() => ask(t("studio.demoVideoExample"))}>{t("studio.demoVideoExample")}</button>
            {demoQuery && <Link className="block break-words underline" to="/search" search={{ q: demoQuery }} onClick={onClose}>
              {t("studio.searchImages")} · {demoQuery}
            </Link>}
          </div>
        )}
        {!demo && !ids && turns.length === 0 && !sugg.isPending ? (
          // the library's own suggestions first, then ready-made questions up to four: one chip in an empty panel
          // said little about what can be asked (UX audit 153, ASK-UI-069). A chip only sends its question.
          <ul aria-label={t("ask.suggestions")} className="flex flex-wrap gap-2">
            {starters((sugg.data?.suggestions ?? []).map((x) => x.text), STARTERS.map((k) => t(k))).map((text) => (
              <li key={text}>
                <button type="button" onClick={() => ask(text)} className="rounded-full border border-[var(--border)] px-3 py-1 text-sm">
                  {text}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {ids ? (
        <CopyDraft key={ids.join(",")} ids={ids} busy={busy} cancel={() => setIds(null)}
          submit={(message) => {
            if (busy) return;
            setIds(null);
            void run(message, { context: { scope: "selection", photo_ids: ids } });
          }} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(q);
          }}
          className="flex gap-2"
        >
          <input
            ref={input}
            aria-label={t("ask.input")}
            placeholder={t(demo ? "studio.demoVideoExample" : "ask.placeholder")}
            value={q}
            aria-describedby={needsAdvice ? "ask-cpu-advice" : undefined}
            onChange={(e) => setQ(e.target.value)}
            className="flex-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
          />
          {busy ? (
            <button type="button" onClick={stop} className="px-2">
              {t("ask.stop")}
            </button>
          ) : (
            <button type="submit" className="btn btn-sm rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-[var(--accent-fg)]">
              {t("ask.send")}
            </button>
          )}
        </form>
      )}
      {viewing ? createPortal(
        <Suspense fallback={null}>
          <Lightbox start={viewing.at} grid={memoryGrid(viewing.photos)} onClose={() => { setViewing(null); window.setTimeout(() => opener.current?.focus(), 0); }} />
        </Suspense>, document.body) : null}
    </aside>
  );
}

/** Lightbox: ask about this one photo (10 §9.1). Metadata answers first; nothing is guessed. */
export function AskPhoto({ assetId, focusTick, takeFocus }: { assetId: string; focusTick?: number; takeFocus?: () => boolean }) {
  const { t, i18n } = useTranslation();
  // ⌘I in the Lightbox asks for the field once (VIEW-103); arriving by ← → or by 資訊 never takes the keyboard
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (takeFocus?.()) field.current?.focus();
  }, [focusTick, takeFocus]);
  const sugg = useQuery({ queryKey: ["ask-suggestions", assetId], queryFn: () => api.askSuggestions(assetId) });
  const { turns, busy, run } = useAsk();
  const [q, setQ] = useState("");
  const mine = turns.filter((x) => x.about === assetId); // another photo has its own questions
  const last = mine.at(-1);
  const go = (text: string) => {
    if (!text.trim() || busy) return;
    setQ("");
    void run(text, { context: { photo_ids: [assetId], scope: "photo" } }); // about this photo (ASK-ONE-004)
  };
  return (
    <section role="region" aria-label={t("ask.photo.title")} className="space-y-2">
      <h2 className="font-semibold">{t("ask.photo.title")}</h2>
      <ul className="flex flex-wrap gap-2">
        {(sugg.data?.suggestions ?? []).map((x) => (
          <li key={x.text}>
            <button type="button" onClick={() => go(x.text)} className="facet-chip text-xs">
              {x.text}
            </button>
          </li>
        ))}
      </ul>
      {/* a rounded field that says what it is for, with a send button: an empty box looked like a form (audit round 27) */}
      <form
        className="ask-photo-field"
        onSubmit={(e) => {
          e.preventDefault();
          go(q);
        }}
      >
        <input
          ref={field}
          aria-label={t("ask.photo.input")}
          placeholder={`${t("ask.photo.input")}…`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="min-w-0 flex-1 bg-transparent px-1 text-sm outline-none"
        />
        <button type="submit" aria-label={t("ask.send")} title={t("ask.send")} className="icon-button">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      </form>
      {photoStatus(last, i18n.language) ? (
        <p role="status" data-testid="ask-photo-status" className="text-sm text-[var(--text-muted)]">
          {photoStatus(last, i18n.language)}
        </p>
      ) : null}
      {/* what was asked and what was said, the newest last (ASK-UI-082): each answer replaced the one before */}
      {mine.length ? (
        <div role="log" aria-label={t("ask.photo.title")} className="ask-photo-log space-y-2">
          {mine.map((x, i) => (
            <div key={i} className="space-y-1">
              <p data-who="you" className="ask-bubble ask-user text-sm">{x.question}</p>
              {x.text ? <div data-who="ai"><Answer text={x.text} /></div> : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
