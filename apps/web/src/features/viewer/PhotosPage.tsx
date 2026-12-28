import { applyTileSize, storedTileSize } from "../../lib/tiles";
import { Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { PageIcon } from "../../components/StudioIcon";
import { api } from "../../lib/api";
import { readOnlyDemo } from "../../lib/demo";
import { withLanguage } from "../../lib/i18n";
import { lazyPage } from "../../lib/lazyPage";
import { typingIn } from "../../lib/typing";
import { memoryGrid, OnThisDay } from "../memories/OnThisDay";
import type { Density } from "./timeline";
import { useDropToFind } from "../people/findVisit";
import "./photo-desk.css";
import { PhotoGrid, type GridApi } from "./PhotoGrid";
import { all, chosen, NONE, pick, span, type Selection } from "./selection";
import { tileOf, withCloseTransition, withTransition } from "./transition";
import { PageShell, PageTitle } from "../../components/PageShell";

// The face hint's code, read when the hint is wanted and kept: the page knows when it is there to draw, where a
// lazy component came a frame or more after the photos and pushed them down (VIEW-159).
let faceCard: ComponentType | null = null;
const loadFaceCard = () => import("../people/FaceOptInCard").then((m) => (faceCard = m.FaceOptInCard));
/** how long the timeline waits for the banners above it to be decided before it shows without them (VIEW-160) */
const BANNER_WAIT_MS = 300;
// Drawn at once when their code is there: `lazy` alone shows its placeholder first, and React then keeps that for
// 300 ms, with the page frozen in the photo's transition (MOTION-073)
const TimelineBatch = lazyPage(() => withLanguage(import("./TimelineBatch")), (m) => m.default);
const Lightbox = lazyPage(() => withLanguage(import("./Lightbox")), (m) => m.Lightbox);
/** Fetched as the pointer or the keyboard reaches a photo; a finger only presses, and the photo waits for it
 * (MOTION-074). Not at start: it is no part of the first load (PERF-003). */
const readyViewer = () => {
  void Lightbox.ready();
  void TimelineBatch.ready();
};
const sizes = ["compact", "standard", "comfortable"] as const;

export function PhotosPage() {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const goFind = () => void nav({ to: "/people/find" });
  const drop = useDropToFind(!readOnlyDemo());
  const [density, setDensity] = useState<Density>(storedTileSize);
  const [picking, setPicking] = useState(false);
  const buckets = useQuery({ queryKey: ["timeline", "buckets"], queryFn: api.buckets });
  const total = buckets.data?.buckets.reduce((n, b) => n + b.count, 0);
  // Nothing is put above the photos once they are on screen (VIEW-159..161): the timeline's box is held, unseen,
  // until the face hint is decided (asked with the months, not after them) or BANNER_WAIT_MS has passed; a hint
  // decided later waits for the next visit. 那年今日 is asked late by design (MEM-032) and floats instead.
  const demo = readOnlyDemo();
  const face = useQuery({ queryKey: ["face-settings"], queryFn: api.faceSettings, staleTime: 30_000, enabled: !demo });
  // (settings that could not be read: the card is given its turn and decides for itself, as it always did)
  const hintWanted = demo || face.status === "error" || Boolean(face.data && !face.data.enabled && !face.data.prompt_dismissed);
  const [FaceCard, setFaceCard] = useState<ComponentType | null>(() => faceCard);
  useEffect(() => {
    if (!hintWanted || FaceCard) return;
    let here = true;
    void loadFaceCard().then((c) => here && setFaceCard(() => c));
    return () => {
      here = false;
    };
  }, [hintWanted, FaceCard]);
  const decided = (demo || face.status !== "pending") && (!hintWanted || FaceCard !== null);
  const [gate, setGate] = useState<"held" | "banners" | "bare">(decided ? "banners" : "held");
  if (gate === "held" && decided) setGate("banners");
  useEffect(() => {
    const id = window.setTimeout(() => setGate((g) => (g === "held" ? "bare" : g)), BANNER_WAIT_MS);
    return () => window.clearTimeout(id);
  }, []);
  const resize = (size: Density) => {
    setDensity(size);
    applyTileSize(size); // kept on this device, and the same size in search and 分類 (VIEW-124)
  };
  const [open, setOpen] = useState<{ ord: number; grid: GridApi } | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(NONE);
  // the choice as it was when the current Shift range began: the range is added to it afresh at every step (VIEW-045)
  const spanBase = useRef<{ anchor: string; base: Selection } | null>(null);
  const [scrolledAway, setScrolledAway] = useState(false); // 那年今日 steps aside once the timeline scrolls (MEM-009)
  const choosing = Boolean(sel.all) || sel.ids.size > 0;
  // back to the photo you were on: the bar's buttons go away with the selection and focus fell to the page (VIEW-041)
  const clear = () => {
    setPicking(false);
    setSel(NONE);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="photo-grid"] .tile[tabindex="0"]')?.focus());
  };
  // Ctrl/⌘+A anywhere on the page but a text field: every photo, never the page's text (VIEW-044)
  useEffect(() => {
    if (open) return;
    const selectAll = (e: KeyboardEvent) => {
      if ((e.key !== "a" && e.key !== "A") || !(e.ctrlKey || e.metaKey) || typingIn(e.target)) return;
      e.preventDefault();
      setSel(all());
    };
    window.addEventListener("keydown", selectAll);
    return () => window.removeEventListener("keydown", selectAll);
  }, [open]);
  useEffect(() => {
    if (!(choosing || picking) || open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".ask-panel, .activity-center, [role=dialog], dialog[open]")) return;
      clear();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [choosing, picking, open]);
  return (
    <PageShell width="wide" as="div" className="photo-desk flex h-full flex-col" data-over={drop.over || undefined} {...drop.handlers}>
      {drop.over ? <p className="desk-drop">{t("nav.dropToFind")}</p> : null}
      <header className="desk-tools">
        <PageTitle>{t("viewer.title")}</PageTitle>
        {total != null && <span className="tnum">{t("photoDesk.total", { n: total.toLocaleString(i18n.language) })}</span>}
        <div className="desk-sizes" role="group" aria-label={t("photoDesk.size")}>
          {sizes.map((size, index) => (
            <button type="button" key={size} aria-label={t(`photoDesk.${size}`)} title={t(`photoDesk.${size}`)}
              aria-pressed={density === size} onClick={() => resize(size)}>
              <span className={`desk-size-mark size-${size}`} aria-hidden="true">
                {Array.from({ length: (3 - index) ** 2 }, (_, i) => <i key={i} />)}
              </span>
            </button>
          ))}
        </div>
        {/* the way to every photo of one person, from the photos themselves (FACE-UI-051) */}
        {!!total && face.data?.enabled && !picking && !choosing ? (
          <button type="button" className="desk-pick desk-find" onClick={() => goFind()}>
            <PageIcon path="/people" /> <span>{t("nav.findPerson")}</span>
          </button>
        ) : null}
        {!!total && <button type="button" className="desk-pick" aria-pressed={picking || choosing}
          onClick={() => { if (picking || choosing) clear(); else setPicking(true); }}>
          {t(picking || choosing ? "photoDesk.reset" : "photoDesk.choose")}
        </button>}
      </header>
      {picking && !choosing && <p role="status" className="desk-hint">{t("photoDesk.hint")}</p>}
      {/* here, not above the page: a card outside the grid's box pushed its bottom past the window */}
      {gate === "banners" && FaceCard && !choosing && !picking && !scrolledAway && <FaceCard />}
      <OnThisDay gridShown={gate !== "held"} away={scrolledAway || choosing || picking} onOpen={(ids, start) => setOpen({ ord: start, grid: memoryGrid(ids) })} />
      {choosing && <Suspense fallback={<p role="status" className="desk-hint">{t("common.loading")}</p>}><TimelineBatch sel={sel} onClear={clear} /></Suspense>}
      <div onPointerOver={readyViewer} onFocus={readyViewer} className="desk-scroll min-h-0 flex-1" data-held={gate === "held" || undefined}>
      <PhotoGrid
        density={density}
        focusAsset={back}
        chosen={(id) => chosen(sel, id)}
        choosing={choosing || picking}
        onPick={(id, how, order) => {
          spanBase.current = null;
          setSel((s) => pick(s, id, how, order));
        }}
        onSpan={(anchor, to, order) =>
          setSel((s) => {
            if (spanBase.current?.anchor !== anchor) spanBase.current = { anchor, base: s };
            return span(spanBase.current.base, anchor, to, order);
          })
        }
        onPickAll={() => setSel(all())}
        onScrolledAway={setScrolledAway}
        // (the photo the viewer last closed on is forgotten: closing on it again is a new return, VIEW-153)
        onOpen={(pos, grid) => withTransition(() => (setBack(null), setOpen({ ord: grid.ordinal(pos), grid })), document.activeElement, undefined, Lightbox.here() ? null : Lightbox.ready())}
      />
      </div>
      {open && (
        <Suspense fallback={<p role="status" className="desk-opening">{t("common.loading")}</p>}>
        <Lightbox
          start={open.ord}
          grid={open.grid}
          onClose={(id) => withCloseTransition(() => {
            setOpen(null);
            setBack(id);
          }, id ? tileOf(id) : null)}
        />
        </Suspense>
      )}
    </PageShell>
  );
}
