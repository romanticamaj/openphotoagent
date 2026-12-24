// Lightbox (10 §3): progressive ThumbHash → t512 → p1024, neighbours preloaded, zoom/pan, filmstrip, `I` info
// panel with EXIF and every AI label's model and decision layer, inline correction (→ review), reveal in file
// manager on desktop only. role="dialog" aria-modal; position is announced through aria-live.
import { copyPhoto, photoFileName, sharePhoto } from "../../lib/sharePhoto";
import { Button } from "../../components/Button";
import { Toast } from "../../components/Presence";
import { AddToAlbum, FavoriteButton, typingIn, useFavorite } from "../albums/AlbumButtons";
import { TrashButton } from "../../components/TrashButton";
import { ShareSelection } from "../../components/ShareSelection";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FaceCrop } from "../../components/FaceCrop";
import { StudioIcon } from "../../components/StudioIcon";
import { shortName } from "../people/names";
import { FaceBoxes, FoundFace } from "./faceBoxes";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { turnStyle } from "../../lib/turn";
import { allowsMotion } from "../../lib/motion";
import { api, mediaUrl, preparePreview, previewBlob, type AssetInfo, type TimelineAsset } from "../../lib/api";
import { platform } from "../../lib/platform";
import { placeholder } from "../../lib/thumbhash";
import { shapedPlaceholder } from "./stagePlaceholder";
import type { GridApi } from "./PhotoGrid";
import { memoryGrid } from "../memories/OnThisDay";
import { Edited, editFilter } from "../../lib/editView";
import { autoEdit, turnCrop, type Edit } from "../../lib/editMath";
import { EditPanel } from "./EditPanel";
import { reducedMotion, takeEarlySteps } from "./transition";

// 「問這張」 loads with the ask chunk, not with the photos route (PERF-003)
import { readOnlyDemo } from "../../lib/demo";
import { formatDate } from "../../lib/dates";
const AskPhoto = lazy(() => import("../ask/AskPanel").then((m) => ({ default: m.AskPhoto })));

const FILM = 7;

// …or a phone on its side (VIEW-157): at 667×375 the wide bar wrapped 資訊 and cut the count short
const NARROW = "(max-width: 639px), (max-height: 479px)";
/** A phone-width window: the bar keeps 關閉, 收藏 and 資訊 and puts the rest in one menu (VIEW-086). */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && Boolean(matchMedia(NARROW)?.matches));
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(NARROW);
    const on = () => setNarrow(Boolean(m.matches));
    m?.addEventListener?.("change", on);
    return () => m?.removeEventListener?.("change", on);
  }, []);
  return narrow;
}

/** The face a photo was found by, and how sure that is (FACE-UI-047). */
export type FaceMatch = { bbox: number[]; sure: boolean; label: string };

/** 「這是小明嗎？」 asked of the photo on screen (FACE-UI-071): what it was found as, or what was answered. */
export type Judge = {
  name: string | null;
  state: (assetId: string) => "possible" | "certain" | "yes" | "no" | null;
  /** gone: the photo left the list, the next one stands in its place; asked: nothing is saved yet */
  answer: (assetId: string, yes: boolean) => "stay" | "gone" | "asked" | void;
  /** possible photos still to be answered */
  left: number;
  undo?: () => void;
};

export function Lightbox({
  start,
  grid: outer,
  onClose,
  onAt,
  match,
  judge,
  autoplay = false,
  title,
  seeAll,
}: {
  start: number;
  grid: GridApi;
  onClose: (assetId: string | null) => void;
  /** each photo as it comes on screen: whoever closes the viewer from outside knows where it was */
  onAt?: (assetId: string) => void;
  /** the face a photo is here for, marked on it whether or not the info panel is open */
  match?: (assetId: string) => FaceMatch | null;
  judge?: Judge;
  /** opened to play: the slideshow is running from the start (VIEW-061) */
  autoplay?: boolean;
  /** what is playing, 「2025/11/11–11/12 · 足球」: a title card opens the story (VIEW-063) */
  title?: string;
  /** the story's whole set, for 「看全部 N 張」 on its end card (VIEW-069) */
  seeAll?: { n: number; go: () => void };
}) {
  const { t, i18n } = useTranslation();
  const [ord, setOrd] = useState(start);
  const demo = readOnlyDemo();
  // a photo's folded near-duplicates, looked through in place; 「返回全部照片」 goes back where it was (VIEW-052)
  const [copies, setCopies] = useState<{ grid: GridApi; back: number; backId: string } | null>(null);
  const grid = copies?.grid ?? outer;
  const [asset, setAsset] = useState<TimelineAsset | null>(null);
  const [assetOrd, setAssetOrd] = useState<number | null>(null); // which photo `asset` is: it arrives after ord moves
  const [favWanted, setFavWanted] = useState<number | null>(null); // F pressed before that photo was in (COL-013)
  const [film, setFilm] = useState<Array<{ ord: number; a: TimelineAsset }>>([]);
  // the current photo stays in the middle of the filmstrip (audit round 152, VIEW-091): it sat at the left edge
  const filmRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const now = filmRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    now?.scrollIntoView?.({ inline: "center", block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [film, ord]);
  const [stage, setStage] = useState<"t512" | "p1024" | "p2048" | null>(null);
  const [sharp, setSharp] = useState(false); // p2048 is there to show (VIEW-035)
  // Zoom and pan are one value with one way in (`zoomTo`, `panTo`): the offset is always within its bounds for the
  // scale, and at 1× it is 0,0 whichever control got there (VIEW-120, VIEW-122)
  const [zoom, setZoom] = useState({ scale: 1, x: 0, y: 0 });
  const zoomNow = useRef(zoom);
  const scale = zoom.scale;
  const pan = zoom;
  const [dragging, setDragging] = useState(false);
  // one finger at 1× (10 §3.6, VIEW-129/130): the photo follows it sideways to the next or the one before, or down
  // to close; `k` is how far down it is, as a share of the stage's height
  const [swipe, setSwipe] = useState(NO_SWIPE);
  // let go, the swipe is carried to its end (VIEW-143): this photo and the one beside it ease to where they belong,
  // out and in past the mark, back short of it. `side` keeps the one beside in place while both go back
  const [settle, setSettle] = useState<{ side: "next" | "prev" } | null>(null);
  /** a finger is swiping, or its swipe is still on its way: the offset is the hand's, not to be reset under it */
  const inHand = useRef(false);
  // a step by button, key or double click eases to its place; the wheel, a pinch and a drag are the hand itself and
  // do not (VIEW-135)
  const [ease, setEase] = useState(false);
  // the zoom level's readout restarts its fade on every change (VIEW-134)
  const [zoomTick, setZoomTick] = useState(0);
  const [showInfo, setShowInfo] = useState(false);
  // ⌘I / Ctrl+I here is 「問這張」 (10 §3.5): the info panel opens and its question field takes the keyboard, once
  // (VIEW-103). The shell's 問 AI panel would open behind this dialog
  const askWanted = useRef(false);
  const [askTick, setAskTick] = useState(0);
  const takeAskFocus = useCallback(() => {
    const wanted = askWanted.current;
    askWanted.current = false;
    return wanted;
  }, []);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // what was just answered, said for a moment beside the question about the next photo (FACE-UI-079)
  const [judgedNow, setJudgedNow] = useState<"yes" | "no" | null>(null);
  useEffect(() => {
    if (!judgedNow) return;
    const id = window.setTimeout(() => setJudgedNow(null), 4000);
    return () => window.clearTimeout(id);
  }, [judgedNow, ord]);
  const dialog = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const [moreOpen, setMoreOpen] = useState(false);
  /** the rows of 更多動作: its own buttons and the one each control in it shows, not what those open */
  const moreRows = () => [...(dialog.current?.querySelectorAll<HTMLElement>("#lb-more > button, #lb-more > * > button") ?? [])];
  useEffect(() => {
    if (moreOpen) moreRows()[0]?.focus(); // opened: the keyboard is on its first row (VIEW-102)
  }, [moreOpen]);
  const moreRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(document.activeElement);

  useEffect(() => {
    let live = true;
    setStage(null);
    setSharp(false);
    setZoom((zoomNow.current = { scale: 1, x: 0, y: 0 }));
    setEase(false);
    void grid.at(ord).then((r) => {
      if (!live) return;
      // swiped here: the photo before stayed where the finger left it until this one came. A finger already on
      // the next swipe keeps its offset (VIEW-144)
      if (!inHand.current) setSwipe(NO_SWIPE);
      setAsset(r?.asset ?? null);
      setAssetOrd(ord);
    });
    const lo = Math.max(0, ord - FILM);
    const hi = Math.min(grid.total - 1, ord + FILM);
    void Promise.all(Array.from({ length: hi - lo + 1 }, (_, i) => grid.at(lo + i).then((r) => (r ? { ord: lo + i, a: r.asset } : null)))).then(
      (xs) => live && setFilm(xs.filter((x): x is { ord: number; a: TimelineAsset } => x !== null)),
    );
    return () => {
      live = false;
    };
  }, [ord, grid]);

  // the list became shorter under the photo on screen: its last one, or nothing left to show
  useEffect(() => {
    if (copies) return;
    if (outer.total === 0) onClose(null);
    else if (ord > outer.total - 1) setOrd(outer.total - 1);
  }, [outer.total]);
  const atCb = useRef(onAt);
  atCb.current = onAt;
  useEffect(() => {
    if (asset) atCb.current?.(asset.id);
  }, [asset]);
  // preload neighbours' first sharp frame (10 §3.4)
  useEffect(() => {
    for (const f of film) {
      if (Math.abs(f.ord - ord) === 1) {
        const im = new Image();
        im.src = mediaUrl(f.a.id, "t512", f.a.ch);
      }
    }
  }, [film, ord]);

  useEffect(() => {
    dialog.current?.focus();
    const prev = opener.current;
    return () => (prev as HTMLElement | null)?.focus?.();
  }, []);

  // turned in the app (ROT-003): shown at once, kept in the library, the file is not touched
  const qcr = useQueryClient();
  const dups = useQuery({
    queryKey: ["asset-duplicates", asset?.id],
    queryFn: () => api.assetDuplicates(asset!.id),
    enabled: Boolean(asset) && !copies && !demo,
    staleTime: 60_000,
  });
  const [turns, setTurns] = useState<Record<string, number>>({});
  const editsRef = useRef<Edit | null>(null);
  const rot = asset ? (turns[asset.id] ?? asset.rot ?? 0) : 0;
  const rotate = useCallback(() => {
    if (!asset) return;
    const next = (rot + 90) % 360;
    setTurns((m) => ({ ...m, [asset.id]: next }));
    // a crop turns with the photo: a 4:3 crop became a 0.40 strip (round 145, EDIT-019)
    const had = editsRef.current;
    if (had?.crop) {
      const turned = { ...had, crop: turnCrop(had.crop, 90) };
      setEdits((m) => ({ ...m, [asset.id]: turned }));
      void api.setEdit(asset.id, turned);
    }
    void api.setRotation(asset.id, next).then(() => {
      void qcr.invalidateQueries({ queryKey: ["timeline"] });
      void qcr.invalidateQueries({ queryKey: ["search"] });
      void qcr.invalidateQueries({ queryKey: ["on-this-day"] }); // its thumbnails too (ROT-004)
      void qcr.invalidateQueries({ queryKey: ["album"] });
      void qcr.invalidateQueries({ queryKey: ["asset", asset.id] }); // 尺寸 follows the turn (ROT-005)
    });
  }, [asset, rot, qcr]);
  // edited in the app (ADR-0057): shown at once, kept in the library on 完成, the file is not touched
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Edit | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit | null>>({});
  const full = useQuery({ queryKey: ["asset-edit", asset?.id], queryFn: () => api.asset(asset!.id), enabled: Boolean(asset), staleTime: 60_000 });
  const saved: Edit | null = asset ? (asset.id in edits ? edits[asset.id]! : ((full.data as { edit?: Edit | null } | undefined)?.edit ?? (asset as { ed?: Edit | null }).ed ?? null)) : null;
  const shown = editing ? draft : saved;
  editsRef.current = saved;
  const info = full.data as { width?: number | null; height?: number | null } | undefined;
  const photoDims = { w: info?.width ?? null, h: info?.height ?? null };
  // 完成 and 還原原圖 say so, with 復原 to the edit before (round 145, EDIT-023)
  const [editUndo, setEditUndo] = useState<{ id: string; prev: Edit | null; text: string } | null>(null);
  // the toast goes by itself after 8 s, and alone: it stacked under the share toasts (round 146)
  useEffect(() => {
    if (!editUndo) return;
    setToast(null);
    const id = window.setTimeout(() => setEditUndo(null), 8000);
    return () => window.clearTimeout(id);
  }, [editUndo]);
  // its buttons gone, the keyboard back on 編輯: focus fell to the page and no key worked (round 146, EDIT-024)
  const backToEdit = () => requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("[data-edit-open]")?.focus());
  const editDone = (e: Edit | null, undoable = true) => {
    if (!asset) return;
    if (undoable) setEditUndo({ id: asset.id, prev: saved, text: t(e ? "edit.saved" : "edit.reverted") });
    setEdits((m) => ({ ...m, [asset.id]: e }));
    setEditing(false);
    setDraft(null);
    const done = () => {
      for (const k of ["timeline", "search", "on-this-day", "album", "asset-edit"]) void qcr.invalidateQueries({ queryKey: [k] });
    };
    void (e ? api.setEdit(asset.id, e) : api.revertEdit(asset.id)).then(done);
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("[data-edit-open]")?.focus());
  };
  const openEdit = useCallback(() => {
    if (!asset) return;
    setDraft(saved);
    setShowInfo(false);
    setEditing(true);
  }, [asset, saved]);
  // one photo out of the app asks about faces first, as several do (round 146, SHARE-044); never who
  const [faceAsk, setFaceAsk] = useState<{ go: () => unknown; copy: boolean; from: HTMLElement | null } | null>(null);
  const facesFirst = (go: () => unknown, copy = false) => {
    const check = (api as { facesPresent?: typeof api.facesPresent }).facesPresent;
    const from = document.activeElement as HTMLElement | null;
    if (!asset || !check) return void go();
    const ask = () => setFaceAsk({ go, copy, from });
    void check([asset.id]).then(
      (r) => (r.enabled && r.with_faces?.length ? ask() : go()),
      ask, // could not tell: asked, not sent unseen
    );
  };
  // closed without sending: back to the button pressed; focus fell to the page and no key worked (round 147, SHARE-045)
  const faceNo = () => {
    const from = faceAsk?.from;
    setFaceAsk(null);
    requestAnimationFrame(() => (from && document.contains(from) ? from : dialog.current)?.focus());
  };
  // one photo into a folder: said where, with 開啟資料夾 (round 147, SHARE-046)
  const [folderDone, setFolderDone] = useState<{ dir: string; handle: string } | null>(null);
  // one toast at a time: a copy toast was drawn under the edit toast (round 147)
  useEffect(() => {
    if (toast || folderDone) setEditUndo(null);
  }, [toast, folderDone]);
  const stageRef = useRef<HTMLDivElement>(null);
  const total = useRef(grid.total);
  total.current = grid.total;
  const [stageBox, setStageBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setStageBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /** the shape of what is drawn on the stage (the photo as turned, or its crop), for the pan's bounds */
  const shape = useRef<{ w: number; h: number } | null>(null);
  /** the offset kept inside its bounds: the picture (its own shape fitted into the stage, scaled) always covers the
   * stage where it is larger than it and stays centred where it is not, so no empty band can be dragged into view
   * (VIEW-120; VIEW-131: the bounds were the stage's box, wider than a 4:3 photo). A stage with no size yet has no
   * bounds to keep. */
  const bounded = useCallback((next: { scale: number; x: number; y: number }) => {
    if (next.scale <= 1) return { scale: 1, x: 0, y: 0 };
    const r = stageRef.current?.getBoundingClientRect();
    if (!r?.width || !r.height) return next;
    const p = shape.current;
    const fits = p && p.w > 0 && p.h > 0;
    const w = fits ? Math.min(r.width, (r.height * p.w) / p.h) : r.width;
    const h = fits ? Math.min(r.height, (r.width * p.h) / p.w) : r.height;
    // A little give on an axis where the picture is still smaller than the stage (never more than the stage box
    // itself allows): a zoomed photo always answers the hand (E2E-L-001 pans 40 px at 1.5×), and the band this can
    // open is at most PAN_GIVE wide, not the 218 px the stage-box bounds allowed (VIEW-131).
    // Only there: once the picture is larger than the stage on an axis its bound is exactly what overflows, or the
    // give opened a band beside a picture that already covered the stage (VIEW-141: 28 px at 150%).
    const most = (picture: number, stage: number) =>
      picture * next.scale < stage ? Math.min(PAN_GIVE, (stage * (next.scale - 1)) / 2) : (picture * next.scale - stage) / 2;
    const mx = most(w, r.width);
    const my = most(h, r.height);
    return { scale: next.scale, x: Math.max(-mx, Math.min(mx, next.x)) || 0, y: Math.max(-my, Math.min(my, next.y)) || 0 };
  }, []);
  /** to a scale (1–8×), keeping the point `at` (px from the stage's centre) where it is on screen; `eased` for a
   * step (a button, a key, a double click), not for the hand's own movement */
  const zoomTo = useCallback(
    (to: number | ((s: number) => number), at?: { x: number; y: number }, eased = false) => {
      const z = zoomNow.current;
      const raw = Math.max(1, Math.min(MAX_ZOOM, typeof to === "function" ? to(z.scale) : to));
      const next = raw < 1.0001 ? 1 : raw; // 1.15 up and 1.15 down again is 1, not 1.0000000000000002
      const k = next / z.scale;
      const q = at ?? { x: 0, y: 0 };
      setEase(eased);
      setZoomTick((n) => n + 1);
      setZoom((zoomNow.current = bounded({ scale: next, x: q.x - (q.x - z.x) * k, y: q.y - (q.y - z.y) * k })));
    },
    [bounded],
  );
  const panTo = useCallback(
    (x: number, y: number, eased = false) => {
      setEase(eased);
      setZoom((zoomNow.current = bounded({ scale: zoomNow.current.scale, x, y })));
    },
    [bounded],
  );
  /** one step of a button, a key or a double click */
  const zoomStep = useCallback((to: number | ((s: number) => number), at?: { x: number; y: number }) => zoomTo(to, at, true), [zoomTo]);
  /** an arrow key on a zoomed photo: the view moves that way by a tenth of the stage, four tenths with Shift (10 §3.2) */
  const panBy = (dx: number, dy: number, far: boolean) => {
    const r = stageRef.current?.getBoundingClientRect();
    const k = far ? 0.4 : 0.1;
    panTo(zoomNow.current.x - dx * (r?.width ?? 0) * k, zoomNow.current.y - dy * (r?.height ?? 0) * k, true);
  };
  const view = `translate(${pan.x + swipe.x}px, ${pan.y + swipe.y}px) scale(${scale * (1 - 0.3 * swipe.k)})`;
  const quarter = rot === 90 || rot === 270;
  const imgStyle: React.CSSProperties = quarter
    ? {
        position: "absolute",
        left: "50%",
        top: "50%",
        width: `${stageBox.h}px`,
        height: `${stageBox.w}px`,
        maxWidth: "none",
        transform: `translate(-50%, -50%) ${view} rotate(${rot}deg)`,
      }
    : { transform: `${view}${rot ? ` rotate(${rot}deg)` : ""}`, width: "100%", height: "100%" };
  // the edit's light and colour on the photo itself; a crop or straighten draws it in a frame of the crop's shape
  const toneFilter = editFilter(shown);
  // inside the frame, a quarter turn fills the whole photo's box (before its crop), as in the grid (EDIT-002)
  const frameStyle = (box: { fullW: number; fullH: number } | null): React.CSSProperties =>
    quarter && box ? turnStyle(rot, box.fullW, box.fullH) : { width: "100%", height: "100%", transform: rot ? `rotate(${rot}deg)` : undefined };
  if (toneFilter) imgStyle.filter = toneFilter;
  const cropFrame = (() => {
    const c = shown?.crop;
    if (!(c || shown?.straighten) || !natural || !stageBox.w) return null;
    const fw = quarter ? natural.h : natural.w;
    const fh = quarter ? natural.w : natural.h;
    const cw = c?.w ?? 1;
    const ch = c?.h ?? 1;
    const ratio = (fw * cw) / (fh * ch);
    const bw = Math.min(stageBox.w, stageBox.h * ratio);
    const bh = bw / ratio;
    return { bw, bh, fullW: bw / cw, fullH: bh / ch };
  })();
  shape.current = cropFrame
    ? { w: cropFrame.bw, h: cropFrame.bh }
    : natural && natural.w > 0 && natural.h > 0
      ? { w: quarter ? natural.h : natural.w, h: quarter ? natural.w : natural.h }
      : asset?.w && asset.h
        ? rot === (asset.rot ?? 0) ? { w: asset.w, h: asset.h } : { w: asset.h, h: asset.w }
        : null;

  // zoomed in: have the 2048 px preview made, then show it over the 1024 one (VIEW-035, 10 §3.4)
  useEffect(() => {
    if (!asset || scale <= 1 || sharp) return;
    let live = true;
    void preparePreview(asset.id).then((ok) => live && ok && setSharp(true));
    return () => {
      live = false;
    };
  }, [asset, scale, sharp]);

  // closed while looking through a photo's copies: back to that photo in the grid, not to a copy it does not hold (VIEW-053)
  const close = useCallback(() => onClose(copies ? copies.backId : (asset?.id ?? null)), [asset, copies, onClose]);
  const go = useCallback((d: number) => setOrd((o) => Math.max(0, Math.min(grid.total - 1, o + d))), [grid.total]);
  // a slideshow (VIEW-039): the next photo every SLIDE_MS, stopping on the last; moving by hand stops it
  const [playing, setPlaying] = useState(autoplay);
  const [showKeys, setShowKeys] = useState(false);
  // played to the last photo: an end card offers it again (VIEW-064, audit round 113)
  const [ended, setEnded] = useState(false);
  // the end card takes focus once, as it comes: an inline ref focused it on every redraw, every 5 s with the search
  // refetching behind it (audit round 117, VIEW-074)
  const againRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ended) againRef.current?.focus();
  }, [ended]);
  // playing, a moving pointer brings the controls back for a moment (VIEW-065, audit round 113)
  const [awake, setAwake] = useState(false);
  const awakeTimer = useRef<number | undefined>(undefined);
  const wake = () => {
    setAwake(true);
    window.clearTimeout(awakeTimer.current);
    awakeTimer.current = window.setTimeout(() => setAwake(false), 2500);
  };
  useEffect(() => () => window.clearTimeout(awakeTimer.current), []);
  // the way the last change of photo went, kept while rendering: the new photo's image mounts with it
  const [moved, setMoved] = useState<{ ord: number; dir?: "next" | "prev" }>({ ord });
  if (moved.ord !== ord) setMoved({ ord, dir: ord > moved.ord ? "next" : "prev" });
  /** `slid`: the photo came in under a finger (VIEW-143), it does not slide in a second time */
  const step = (d: number, slid = false) => {
    setPlaying(false);
    setEnded(false);
    if (slid) setMoved({ ord: Math.max(0, Math.min(grid.total - 1, ord + d)) });
    go(d);
  };
  // what a finger's gesture does when it ends, as of this render
  const gesture = useRef({ step, close, ord, off: false });
  gesture.current = { step, close, ord, off: editing || Boolean(faceAsk) || ended };
  // ← → pressed while this was opening (VIEW-106): carried out now, not lost to the grid behind
  useEffect(() => {
    const steps = takeEarlySteps();
    if (steps) go(steps);
    // once, as it opens
  }, []);
  // playing, the photo before stays under the next one and fades out: one photo into the next, not each out of black
  // (audit round 116, VIEW-073)
  const [prev, setPrev] = useState<TimelineAsset | null>(null);
  const lastShown = useRef<TimelineAsset | null>(null);
  // a layout effect: the one before is in place before the next is drawn (2 of 33 frames were black, audit round 118)
  useLayoutEffect(() => {
    if (!asset) return;
    const before = lastShown.current;
    lastShown.current = asset;
    setPrev(playing && before && before.id !== asset.id ? before : null);
    // only when the photo changes: starting or stopping play does not bring one back
  }, [asset]);
  // it goes once the next one has loaded and faded in over it: before, a frame with neither was black (audit round 117,
  // VIEW-075); a photo that never loads does not hold it for ever
  useEffect(() => {
    if (!prev) return;
    const id = window.setTimeout(() => setPrev(null), stage !== null ? PREV_FADE_MS : PREV_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [prev, stage]);
  const storyIds = async () => (await Promise.all(Array.from({ length: grid.total }, (_, i) => grid.at(i)))).flatMap((r) => (r ? [r.asset.id] : []));
  // the story's photos, for 分享 on its end card (ADR-0054 addendum 3, VIEW-079)
  const [endIds, setEndIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (!ended || !title) return;
    let live = true;
    void storyIds().then((ids) => live && setEndIds(ids));
    return () => {
      live = false;
    };
  }, [ended, title]);
  const keep = useMutation({
    mutationFn: async () => {
      const ids = await storyIds();
      // an album name is never a path (INJ-017): the server turns a slash into "_", so a date's slashes become "-" here
      // and the card says the name it kept (audit round 116, VIEW-072)
      const album = await api.createAlbum((title ?? t("lightbox.label")).replaceAll("/", "-"));
      for (let i = 0; i < ids.length; i += 500) await api.addToAlbum(album.id, ids.slice(i, i + 500)); // the API takes 500 a request
      void qcr.invalidateQueries({ queryKey: ["albums"] });
      return album;
    },
    onError: () => setToast(t("lightbox.storyKeepFailed")),
  });
  // kept: its button goes, so focus goes to 打開相簿, or 再播一次 when that cannot take it (audit round 118, VIEW-077)
  const endCard = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!keep.isSuccess) return;
    const link = endCard.current?.querySelector<HTMLElement>("a[href]");
    link?.focus();
    if (document.activeElement !== link) againRef.current?.focus();
  }, [keep.isSuccess]);
  // from the end card, by 再播一次 or Space: from the first photo with its title card, focus kept in the dialog (the
  // button goes with the card: focus fell out of it, audit round 114, VIEW-066/067)
  const replay = () => {
    setEnded(false);
    setOrd(0);
    setPlaying(true);
    dialog.current?.focus();
  };
  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(() => {
      if (ord >= grid.total - 1) {
        setPlaying(false);
        setEnded(Boolean(title)); // a story ends on its end card; a plain slideshow just stops (VIEW-039)
      } else setOrd(ord + 1);
    }, SLIDE_MS);
    return () => window.clearTimeout(id);
  }, [playing, ord, grid.total, title]);

  /** answered: on to the next photo, as in 「一張一張確認」 */
  const judged = (yes: boolean) => {
    if (!asset || !judge) return;
    const then = judge.answer(asset.id, yes);
    if (then === "asked") return;
    setJudgedNow(yes ? "yes" : "no");
    if (then !== "gone" && ord < grid.total - 1) step(1);
  };
  const onKey = (e: KeyPress) => {
    if (judge?.undo && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typingIn(e.target)) {
      e.preventDefault();
      judge.undo();
      return;
    }
    // Esc closes a panel first, then the view (10 §3.5, VIEW-105); from a field of the panel too, where no other key
    // is a shortcut
    const closeInfo = () => {
      e.preventDefault();
      const inside = e.target instanceof Element && Boolean(e.target.closest(".info"));
      askWanted.current = false;
      setShowInfo(false);
      if (inside) dialog.current?.focus();
    };
    if (typingIn(e.target)) {
      if (e.key === "Escape" && showInfo && !e.defaultPrevented && e.target instanceof Element && e.target.closest(".info")) closeInfo();
      return; // text in a field, not a shortcut (COL-008)
    }
    // Space on a button presses that button: on 關閉 it replayed the story (audit round 115, VIEW-068)
    if (e.key === " " && e.target instanceof Element && e.target !== e.currentTarget && e.target.closest("button, a, summary, select, [role='button']")) return;
    if ((e.key === "a" || e.key === "A") && (e.ctrlKey || e.metaKey)) {
      e.preventDefault(); // not the page's text behind the photo (audit round 54)
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "i") {
      e.preventDefault(); // not the browser's own, and not the shell's panel behind this dialog
      if (demo || editing || faceAsk) return;
      askWanted.current = true;
      setShowInfo(true);
      setAskTick((n) => n + 1);
      return;
    }
    if (editing) {
      // the editor has the keys: Esc closed the whole view and → went to the next photo with the edit unsaved
      // (round 145, EDIT-021)
      if (e.key === "Escape") {
        e.preventDefault();
        setEditing(false);
        setDraft(null);
      }
      if (e.key === "Tab") trapFocus(e, dialog.current);
      return;
    }
    // the faces question is open: a click on the photo behind it brought focus here, where → changed the photo under
    // 「仍要分享」 and Esc closed both (round 149, SHARE-048). Its keys answer the question; Tab goes back into it
    if (faceAsk) {
      e.preventDefault();
      if (e.key === "Escape") faceNo();
      else if (e.key === "Tab") dialog.current?.querySelector<HTMLElement>("[role=alertdialog] button")?.focus();
      return;
    }
    // the 更多動作 menu is open: Esc closes it, and its button has the keyboard again (VIEW-086)
    if (moreOpen && e.key === "Escape") {
      e.preventDefault();
      setMoreOpen(false);
      moreRef.current?.focus();
      return;
    }
    // …and ↑ ↓ Home End walk its rows (VIEW-102); a list an item opened (加入相簿) has those keys itself
    if (moreOpen && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) && !(e.target instanceof Element && e.target.closest("#lb-more [role=menu]"))) {
      const rows = moreRows();
      if (rows.length) {
        e.preventDefault();
        const at = rows.indexOf(document.activeElement as HTMLElement);
        const to = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : (at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        rows[at < 0 && e.key === "ArrowUp" ? rows.length - 1 : to].focus();
        return;
      }
    }
    const zoomed = zoomNow.current.scale > 1;
    const asked = asset && !editing && !ended ? judge?.state(asset.id) : null;
    const k: Record<string, () => void> = {
      Escape: showInfo && !editing ? closeInfo : close,
      // zoomed in, the arrows move over the photo; PageUp and PageDown change it at any zoom (10 §3.2, VIEW-133)
      ArrowLeft: () => (zoomed ? panBy(-1, 0, e.shiftKey) : step(-1)),
      ArrowRight: () => (zoomed ? panBy(1, 0, e.shiftKey) : step(1)),
      ...(zoomed ? { ArrowUp: () => panBy(0, -1, e.shiftKey), ArrowDown: () => panBy(0, 1, e.shiftKey) } : {}),
      PageUp: () => step(-1),
      PageDown: () => step(1),
      " ": () => (ended ? replay() : setPlaying((x) => !x)),
      // the trash button's own press: a plan to approve, or its reason when the folder is read-only (VIEW-047)
      Delete: () => dialog.current?.querySelector<HTMLButtonElement>("[data-trash]")?.click(),
      "?": () => setShowKeys(true),
      i: () => setShowInfo((s) => !s),
      I: () => setShowInfo((s) => !s),
      r: rotate,
      R: rotate,
      e: openEdit, // 編輯 (ADR-0057)
      E: openEdit,
      f: () => setFavWanted(ord), // carried out once this photo and its ★ state are in, not dropped
      F: () => setFavWanted(ord),
      "+": () => zoomStep((s) => s * 1.5),
      "=": () => zoomStep((s) => s * 1.5),
      "-": () => zoomStep((s) => s / 1.5),
      "0": () => zoomStep(1),
      ...(asked === "possible" ? { y: () => judged(true), Y: () => judged(true) } : {}),
      ...(asked === "possible" || asked === "certain" ? { n: () => judged(false), N: () => judged(false) } : {}),
    };
    if (demo && ["delete", "?", "i", "r", "e", "f"].includes(e.key.toLowerCase())) return;
    const f = k[e.key];
    if (f) {
      e.preventDefault();
      f();
    }
    if (e.key === "Tab") trapFocus(e, dialog.current);
  };
  // A panel (資訊, 編輯, 更多動作) that goes away with focus inside it leaves focus on <body>, where no key reached this
  // dialog (round 155-4, VIEW-109): after every commit, focus that fell out comes back to the dialog…
  useLayoutEffect(() => {
    const at = document.activeElement;
    if ((!at || at === document.body) && !otherModal(dialog.current)) dialog.current?.focus({ preventScroll: true });
  });
  // …and a key pressed while it is on <body> anyway (a click on the page's edge, a control another component
  // removed) is this dialog's key (VIEW-110). Keys from inside arrive through onKeyDown, once.
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = dialog.current;
      if (!el || (e.target !== document.body && e.target !== document.documentElement && e.target !== document) || otherModal(el)) return;
      el.focus({ preventScroll: true });
      keyRef.current({ key: e.key, target: el, currentTarget: el, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, defaultPrevented: e.defaultPrevented, preventDefault: () => e.preventDefault() });
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, []);

  // Dragging a zoomed photo is heard on the document, not on the stage (VIEW-118): while the photo flies in, the
  // stage is a view-transition snapshot and is not hit-tested, so a press there lands on the dialog or on <html> and
  // the stage's own handlers never ran. A press inside the stage's box counts when it is on the stage or on one of
  // those; a press on a control stays that control's. The wheel is heard the same way, from the moment the dialog is
  // there (VIEW-121): it was the stage's own handler, and did nothing for the ~450 ms of the opening.
  useEffect(() => {
    /** where on the stage this event is, from its centre; null when it is not the stage's */
    const onStage = (e: MouseEvent): { x: number; y: number; w: number; h: number } | null => {
      const el = stageRef.current;
      const on = e.target;
      if (!el || !(on instanceof Node)) return null;
      const through = on === document.documentElement || on === document.body || on === dialog.current;
      if (!el.contains(on) && !through) return null;
      if (on instanceof Element && on !== el && on.closest("button, a, input, select, textarea")) return null;
      const r = el.getBoundingClientRect();
      if (through && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) return null;
      return { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2), w: r.width, h: r.height };
    };
    const fingers = new Map<number, { x: number; y: number }>();
    let drag: { id: number; x: number; y: number; px: number; py: number } | null = null;
    let pinch: { d: number; scale: number } | null = null;
    // one finger on a photo at 1×: which way it went once it had moved 8 px, and where it is now
    let swiping: { id: number; x: number; y: number; w: number; h: number; axis: "x" | "y" | null; dx: number; dy: number } | null = null;
    // where that finger was and when, by the events' own clocks: how fast it was going when it let go (VIEW-147)
    let trail: Array<{ t: number; y: number }> = [];
    /** px/ms downwards over the FLICK_WINDOW_MS before the last move, not before the lift (VIEW-154): a touch screen
     *  reports the lift a few tens of ms after the last move, and that gap halved the speed. 0 when the finger had
     *  rested longer than FLICK_PAUSE_MS, or was not timed */
    const speedDown = (now: number) => {
      const to = trail[trail.length - 1];
      if (!to || now - to.t > FLICK_PAUSE_MS) return 0;
      let from = trail.find((p) => p.t >= to.t - FLICK_WINDOW_MS);
      if (from === to) from = trail[trail.length - 2]; // one sample in the window: from the one before it
      if (!from || to.t <= from.t) return 0;
      return (to.y - from.y) / (to.t - from.t);
    };
    /** px/ms downwards over the whole gesture when it was short (FLICK_WHOLE_MS at most) and let go without a rest:
     *  a flick that slows towards its end is still a flick (VIEW-164). 0 for anything longer */
    const speedWhole = (now: number) => {
      const from = trail[0];
      const to = trail[trail.length - 1];
      if (!from || !to || now - to.t > FLICK_PAUSE_MS || to.t <= from.t || to.t - from.t > FLICK_WHOLE_MS) return 0;
      return (to.y - from.y) / (to.t - from.t);
    };
    // a swipe let go and still on its way (VIEW-143); `to` is the photo it ends on, 0 when it goes back
    let settling: { timer: number; to: number } | null = null;
    /** the swipe on its way is over now: a finger is down again, and it starts from where that one ended (VIEW-144) */
    const settled = () => {
      if (!settling) return;
      const { timer, to } = settling;
      settling = null;
      window.clearTimeout(timer);
      inHand.current = false;
      setSettle(null);
      if (to) gesture.current.step(to, true);
    };
    const carry = (side: "next" | "prev", to: number) => {
      inHand.current = true;
      setSettle({ side });
      settling = { to, timer: window.setTimeout(settled, CARRY_MS) };
    };
    const spread = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const down = (e: PointerEvent) => {
      const zoomed = zoomNow.current.scale > 1;
      // at 1× a finger swipes and two pinch (VIEW-128/129); a mouse has nothing to drag there
      if (!zoomed && (e.pointerType !== "touch" || gesture.current.off)) return;
      const at = onStage(e);
      if (!at) return;
      settled();
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      setEase(false);
      if (fingers.size === 2) {
        // a second finger: the two pinch, neither drags nor swipes (10 §3.2)
        drag = null;
        swiping = null;
        inHand.current = false;
        setSwipe(NO_SWIPE);
        setDragging(false);
        pinch = { d: spread() || 1, scale: zoomNow.current.scale };
        return;
      }
      if (!zoomed) {
        swiping = { id: e.pointerId, x: e.clientX, y: e.clientY, w: at.w, h: at.h, axis: null, dx: 0, dy: 0 };
        trail = [{ t: e.timeStamp, y: e.clientY }];
        inHand.current = true;
        return;
      }
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, px: zoomNow.current.x, py: zoomNow.current.y };
      setDragging(true);
      // the stage keeps the pointer: the moves are its own even over the bar or outside the window (VIEW-119)
      try {
        stageRef.current?.setPointerCapture?.(e.pointerId);
      } catch {
        /* a pointer that is already gone */
      }
    };
    const move = (e: PointerEvent) => {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && fingers.size === 2) {
        const [a, b] = [...fingers.values()];
        const r = stageRef.current?.getBoundingClientRect();
        const mid = r ? { x: (a.x + b.x) / 2 - (r.left + r.width / 2), y: (a.y + b.y) / 2 - (r.top + r.height / 2) } : undefined;
        zoomTo((pinch.scale * spread()) / pinch.d, mid);
        return;
      }
      if (swiping && swiping.id === e.pointerId) {
        swiping.dx = e.clientX - swiping.x;
        swiping.dy = e.clientY - swiping.y;
        trail.push({ t: e.timeStamp, y: e.clientY });
        if (trail.length > 32) trail.shift();
        if (!swiping.axis && Math.hypot(swiping.dx, swiping.dy) >= 8) swiping.axis = Math.abs(swiping.dx) > Math.abs(swiping.dy) ? "x" : "y";
        // sideways it follows the finger; down it follows and shrinks (10 §3.1); up is not a gesture here
        // …and past the first or the last photo it resists: a third of the finger's way (VIEW-140)
        const beyond = gesture.current.ord + (swiping.dx < 0 ? 1 : -1);
        if (swiping.axis === "x") setSwipe({ x: beyond < 0 || beyond >= total.current ? swiping.dx / 3 : swiping.dx, y: 0, k: 0 });
        else if (swiping.axis === "y") setSwipe({ x: 0, y: Math.max(0, swiping.dy), k: swiping.h ? Math.min(1, Math.max(0, swiping.dy) / swiping.h) : 0 });
        return;
      }
      if (drag && drag.id === e.pointerId) panTo(drag.px + e.clientX - drag.x, drag.py + e.clientY - drag.y);
    };
    const up = (e: PointerEvent) => {
      fingers.delete(e.pointerId);
      pinch = null;
      if (swiping && swiping.id === e.pointerId) {
        const s = swiping;
        swiping = null;
        inHand.current = false;
        const g = gesture.current;
        const to = s.dx < 0 ? 1 : -1;
        const side = to > 0 ? "next" : "prev";
        if (e.type === "pointerup" && s.axis === "x" && Math.abs(s.dx) >= SWIPE_PX && g.ord + to >= 0 && g.ord + to < total.current) {
          if (allowsMotion() && s.w > 0) {
            // from where the finger left them, both go the rest of the way: this one a stage and its gap out, the
            // one beside to the middle; then the photo changes under it (VIEW-143). A flick has further to go in
            // the same time
            setSwipe({ x: -to * (s.w + NEIGHBOUR_GAP), y: 0, k: 0 });
            carry(side, to);
            return;
          }
          g.step(to); // the photo stays where the finger left it until the next one is in
          return;
        }
        // far enough, or flicked: a quarter of the stage is a long way for a thumb (VIEW-147). Sideways 48 px is
        // already less than a flick's 60, so one rule holds for both: a flick of 60 px or more always counts
        // …and mostly downwards: across as much as down is not a flick down (VIEW-155)
        const flicked = s.dy >= FLICK_PX && s.dy > FLICK_STEEP * Math.abs(s.dx) && Math.max(speedDown(e.timeStamp), speedWhole(e.timeStamp)) > FLICK_SPEED;
        if (e.type === "pointerup" && s.axis === "y" && s.h > 0 && (s.dy >= s.h * CLOSE_AT || flicked)) {
          g.close();
          return;
        }
        // not far enough, or nothing that way: back to the middle, and the one beside back to its side
        setEase(true);
        setSwipe(NO_SWIPE);
        if (e.type === "pointerup" && s.axis === "x" && s.dx !== 0 && allowsMotion()) carry(side, 0);
        return;
      }
      if (!drag || (drag.id !== e.pointerId && fingers.size)) return;
      const el = stageRef.current;
      try {
        if (el?.hasPointerCapture?.(drag.id)) el.releasePointerCapture?.(drag.id);
      } catch {
        /* released with the pointer */
      }
      drag = null;
      setDragging(false);
    };
    const wheel = (e: WheelEvent) => {
      const at = onStage(e);
      if (!at) return;
      e.preventDefault(); // the page behind does not scroll, the browser does not zoom (a trackpad pinch is ctrl+wheel)
      zoomTo((s) => s * (e.deltaY < 0 ? 1.15 : 1 / 1.15), at);
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    // a finger that has the photo has the whole gesture (VIEW-156): where the press landed outside the stage's own
    // touch-action (on the dialog, while the photo flies in), the browser scrolled and flung the page under it and
    // swallowed the next tap
    const touch = (e: TouchEvent) => {
      if ((swiping || drag || pinch) && e.cancelable) e.preventDefault();
    };
    document.addEventListener("wheel", wheel, { passive: false });
    document.addEventListener("touchmove", touch, { passive: false });
    return () => {
      document.removeEventListener("touchmove", touch);
      if (settling) window.clearTimeout(settling.timer);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("wheel", wheel);
    };
  }, [zoomTo, panTo]);
  // in the photo's own shape (VIEW-098); turned here, the stored shape is no longer the one on screen
  const ph = shapedPlaceholder(placeholder(asset?.thumbhash), rot === (asset?.rot ?? 0) ? asset?.w : asset?.h, rot === (asset?.rot ?? 0) ? asset?.h : asset?.w);
  // Under a finger the photo and its placeholder are one thing (VIEW-137): the blur stood still while the photo
  // followed the swipe, a second copy of it where the next photo belongs. With a photo to show it is not drawn until
  // the finger is gone, and after a swipe that changed the photo not until the next one is here.
  const swiped = swipe.x !== 0 || swipe.y !== 0;
  const carried = swiped && (stage !== null || assetOrd !== ord);
  // …and the photo beside this one comes in with a sideways swipe (VIEW-138): its 512 px thumbnail over its own blur
  const besideSide = swipe.x !== 0 ? (swipe.x < 0 ? "next" : "prev") : (settle?.side ?? null);
  const besideOrd = besideSide !== null && assetOrd !== null ? assetOrd + (besideSide === "next" ? 1 : -1) : null;
  const beside = besideOrd === null ? undefined : film.find((f) => f.ord === besideOrd)?.a;
  // pulled down, the page shows through: 1 → 0.4 at the quarter of the stage that closes it (VIEW-139)
  const besidePh = beside ? shapedPlaceholder(placeholder(beside.thumbhash), beside.w, beside.h) : undefined;
  // …and the viewer's own bar, arrows and filmstrip go with it, gone at that quarter (VIEW-146): at 0.4 of a
  // backdrop they stood, opaque, over the page's header
  const pull = swipe.y > 0 ? Math.min(1, swipe.k / CLOSE_AT) : null;
  const backdrop = pull !== null ? 1 - 0.6 * pull : null;
  // inside a photo's copies the place says so (VIEW-055: the view never said it was a group of near-duplicates)
  const position = t(copies ? "lightbox.copiesPosition" : "lightbox.position", { n: (ord + 1).toLocaleString(i18n.language), total: grid.total.toLocaleString(i18n.language) });

  // the bar's buttons, in pieces: on a narrow screen all but 收藏 and 資訊 go into one 更多動作 menu (VIEW-086); wide,
  // they are in the order they always were
  const barZoom = (
    <>
        {/* at either end the button stays in the tab order and says why it does nothing (invariant 8, VIEW-134) */}
        <button
          type="button"
          onClick={() => zoomStep((s) => s / 1.5)}
          aria-label={t("lightbox.zoomOut")}
          aria-disabled={scale <= 1 || undefined}
          aria-describedby={scale <= 1 ? "lb-zoom-why" : undefined}
          title={scale <= 1 ? t("lightbox.zoomOutOff") : undefined}
          className="px-2 aria-disabled:opacity-50"
        >−</button>
        <button
          type="button"
          onClick={() => zoomStep((s) => s * 1.5)}
          aria-label={t("lightbox.zoomIn")}
          aria-disabled={scale >= MAX_ZOOM || undefined}
          aria-describedby={scale >= MAX_ZOOM ? "lb-zoom-why" : undefined}
          title={scale >= MAX_ZOOM ? t("lightbox.zoomInOff") : undefined}
          className="px-2 aria-disabled:opacity-50"
        >+</button>
        {scale <= 1 || scale >= MAX_ZOOM ? <span id="lb-zoom-why" hidden>{t(scale <= 1 ? "lightbox.zoomOutOff" : "lightbox.zoomInOff")}</span> : null}
    </>
  );
  const barHotkey = demo ? null : (
    <>
        {asset ? (
          <FavoriteHotkey
            assetId={asset.id}
            wanted={favWanted !== null && favWanted === ord && assetOrd === ord}
            done={() => setFavWanted(null)}
          />
        ) : null}
    </>
  );
  const barCopies = demo ? null : (
    <>
        {copies ? (
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-2 py-1 text-sm hover:bg-[var(--surface-2)]"
            onClick={() => {
              setOrd(copies.back);
              setCopies(null);
              dialog.current?.focus(); // the keys keep working (VIEW-052)
            }}
          >
            {t("lightbox.copiesBack")}
          </button>
        ) : asset && (dups.data?.photos.length ?? 0) > 1 ? (
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-2 py-1 text-sm hover:bg-[var(--surface-2)]"
            onClick={() => {
              const photos = dups.data!.photos;
              setCopies({ grid: memoryGrid(photos.map((p) => ({ id: p.asset_id, ch: p.ch ?? undefined, rot: p.rot }))), back: ord, backId: asset.id });
              setOrd(0);
              dialog.current?.focus();
            }}
          >
            {t("lightbox.copies", { n: (dups.data!.photos.length - 1).toLocaleString(i18n.language) })}
          </button>
        ) : null}
    </>
  );
  const barFavorite = demo ? null : (
    <>
        {asset ? <FavoriteButton assetId={asset.id} /> : null}
    </>
  );
  const barActions = (
    <>
        {!demo && <>
        {asset ? <AddToAlbum assetIds={[asset.id]} /> : null}
        {asset ? (
          // the photo out of the app: the system share sheet, or a saved file; or onto the clipboard (ADR-0050)
          <>
            <button
              type="button"
              aria-label={t("lightbox.share")}
              title={t("lightbox.share")}
              className="icon-button"
              onClick={() =>
                facesFirst(() =>
                  sharePhoto({ id: asset.id, rot, takenAt: asset.taken_at ?? null, ...(saved ? { edit: saved } : {}) }).then(
                    (r) =>
                      r === "saved"
                        ? setToast(t("lightbox.shareSaved", { name: photoFileName({ id: asset.id, takenAt: asset.taken_at ?? null }, "jpg") }))
                        : typeof r === "object"
                          ? (setToast(null), setFolderDone({ dir: r.dir, handle: r.handle }))
                          : undefined,
                    () => setToast(t("lightbox.shareFailed")),
                  ),
                )
              }
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
              </svg>
            </button>
            <button
              type="button"
              aria-label={t("lightbox.copyImage")}
              title={t("lightbox.copyImage")}
              className="icon-button"
              onClick={() =>
                facesFirst(
                  () =>
                    copyPhoto({ id: asset.id, rot, takenAt: asset.taken_at ?? null, ...(saved ? { edit: saved } : {}) }).then(
                      () => setToast(t("lightbox.copied")),
                      () => setToast(t("lightbox.copyFailed")),
                    ),
                  true,
                )
              }
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="8" y="8" width="13" height="13" rx="2" />
                <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
              </svg>
            </button>
          </>
        ) : null}
        {asset ? <TrashButton compact select={() => api.createSelection({ asset_ids: [asset.id] })} /> : null}
        {asset ? (
          <button type="button" onClick={rotate} aria-label={t("lightbox.rotate")} title={`${t("lightbox.rotate")} (R)`} className="icon-button">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4" />
            </svg>
          </button>
        ) : null}
        {asset ? (
          <button type="button" data-edit-open="" aria-pressed={editing} onClick={() => (editing ? (setEditing(false), setDraft(null)) : openEdit())} aria-label={t("edit.open")} title={`${t("edit.open")} (E)`} className="icon-button">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
              <circle cx="16" cy="7" r="2" />
              <circle cx="10" cy="17" r="2" />
            </svg>
          </button>
        ) : null}
        </>}
        {/* three groups on the bar: the view, the photo, the show (audit round 152) */}
        {demo ? null : <span className="lb-sep" aria-hidden="true" />}
        <button
          type="button"
          aria-pressed={playing}
          aria-label={t(playing ? "lightbox.slideshowStop" : "lightbox.slideshow")}
          title={`${t(playing ? "lightbox.slideshowStop" : "lightbox.slideshow")} (${t("lightbox.k.space")})`}
          onClick={() => setPlaying((x) => !x)}
          className="icon-button"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
            {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 5.5v13l10.5-6.5z" />}
          </svg>
        </button>
        {!demo && <>
        <button type="button" aria-label={t("lightbox.keys")} title={`${t("lightbox.keys")} (?)`} onClick={() => setShowKeys(true)} className="icon-button text-sm font-semibold">
          ?
        </button>
        </>}
    </>
  );
  const barInfo = demo ? null : (
    <>
        <button type="button" aria-pressed={showInfo} onClick={() => setShowInfo((s) => !s)} className="rounded-[var(--radius-sm)] px-2 py-1 hover:bg-[var(--surface-2)]">
          {/* drawn only on a phone on its side, where the word is hidden but still the button's name (VIEW-157) */}
          <svg className="lb-info-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v6M12 7.5v.01" />
          </svg>
          <span className="lb-info-word">{t("lightbox.info")}</span>
        </button>
    </>
  );

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={title ? `${title} · ${t("lightbox.label")}` : t("lightbox.label")}
      tabIndex={-1}
      // playing, it is a story: the controls fade until the pointer or focus comes to them, photos fade in (VIEW-063)
      className={ended ? "lightbox ended" : playing && !awake ? "lightbox story" : "lightbox"}
      onKeyDown={onKey}
      onMouseMove={playing ? wake : undefined}
      data-testid="lightbox"
      data-editing={editing || undefined}
      data-pull={backdrop !== null || undefined}
      style={backdrop !== null ? ({ "--lb-backdrop": String(backdrop), "--lb-pull": String(pull) } as React.CSSProperties) : undefined}
    >
      {playing && title && ord === start ? (
        <div className="story-title" data-testid="story-title" aria-hidden="true">
          <p>{title}</p>
        </div>
      ) : null}
      {playing ? (
        // where the story is: one segment a photo, the current one filling over its time (VIEW-070)
        <div className="story-progress" data-testid="story-progress" aria-hidden="true">
          {grid.total <= STORY_SEGMENTS ? (
            Array.from({ length: grid.total }, (_, i) => <span key={i === ord ? `now-${ord}` : i} className={i < ord ? "done" : i === ord ? "now" : undefined} />)
          ) : (
            <span className="done" style={{ width: `${((ord + 1) / grid.total) * 100}%` }} />
          )}
        </div>
      ) : null}
      {ended ? (
        <div ref={endCard} className="story-end" role="group" aria-labelledby="story-end-h">
          <p id="story-end-h" className="story-end-h">{t("lightbox.storyEnd")}</p>
          {title ? <p className="story-end-title">{title}</p> : null}
          {seeAll ? (
            <p className="story-end-count tnum">
              {t("lightbox.storyPlayed", { n: grid.total.toLocaleString(i18n.language), total: seeAll.n.toLocaleString(i18n.language) })}
            </p>
          ) : null}
          {keep.isSuccess ? (
            <p role="status" className="flex items-center gap-2">
              {t("lightbox.storyKept", { name: keep.data.name })}
              <Link to="/albums/$albumId" params={{ albumId: keep.data.id }} className="underline">
                {t("lightbox.storyOpenAlbum")}
              </Link>
            </p>
          ) : null}
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="story-end-again"
              ref={againRef}
              onClick={replay}
            >
              {t("lightbox.playAgain")}
            </button>
            {title && !keep.isSuccess ? (
              // the story kept as an album, named by its title, with the photos it played (VIEW-069, audit round 115)
              <button type="button" className="story-end-close" aria-busy={keep.isPending || undefined} onClick={() => !keep.isPending && keep.mutate()}>
                {t("lightbox.storyKeep", { n: grid.total.toLocaleString(i18n.language) })}
              </button>
            ) : null}
            {title && endIds?.length ? <ShareSelection ids={endIds} check={api.facesPresent} /> : null}
            {seeAll ? (
              <button type="button" className="story-end-close" onClick={seeAll.go}>
                {t("lightbox.storySeeAll", { n: seeAll.n.toLocaleString(i18n.language) })}
              </button>
            ) : null}
            <button type="button" className="story-end-close" onClick={close}>
              {t("lightbox.close")}
            </button>
          </div>
        </div>
      ) : null}
      {showKeys ? <KeyList onClose={() => (setShowKeys(false), dialog.current?.focus())} /> : null}
      <div className="lb-bar col-span-1 flex items-center gap-2 px-3" data-narrow={narrow || undefined} style={ended ? { visibility: "hidden" } : undefined}>
        {/* an icon: at 390 px the two characters of 關閉 stood one above the other (audit round 152, VIEW-087) */}
        <button type="button" data-testid="lightbox-close" onClick={close} aria-label={t("lightbox.close")} title={`${t("lightbox.close")} (Esc)`} className="icon-button">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        {/* playing, each step is not read out: it stops when the person stops it (VIEW-062, audit round 112) */}
        <span aria-live={playing ? "off" : "polite"} className="tnum text-[var(--text)]" data-testid="lightbox-position">{position}</span>
        <span className="flex-1" />
        {narrow ? (
          <>
            {barHotkey}
            {barFavorite}
            {barInfo}
            <button
              type="button"
              ref={moreRef}
              className="icon-button"
              aria-label={t("lightbox.more")}
              title={t("lightbox.more")}
              aria-expanded={moreOpen}
              aria-controls="lb-more"
              onClick={() => setMoreOpen((x) => !x)}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </button>
            {/* kept mounted while closed: 加入相簿 and 垃圾桶 hold their own questions */}
            <div id="lb-more" className="lb-more" role="group" aria-label={t("lightbox.more")} hidden={!moreOpen}>
              {barZoom}
              {barCopies}
              {barActions}
            </div>
          </>
        ) : (
          <>
            {barZoom}
            {demo ? null : <span className="lb-sep" aria-hidden="true" />}
            {barHotkey}
            {barCopies}
            {barFavorite}
            {barActions}
            {barInfo}
          </>
        )}
      </div>
      <div
        ref={stageRef}
        className="stage"
        // under a turned or cropped photo its box is another: there it goes once the photo is in
        // …and under any photo once the whole of it is in: zoomed, the unscaled blur stood behind it (VIEW-131)
        style={{ backgroundImage: ph && !carried && !(scale > 1 && (stage === "p1024" || stage === "p2048")) && !(stage !== null && (rot || cropFrame)) ? `url("${ph}")` : undefined, backgroundSize: "contain", backgroundRepeat: "no-repeat", backgroundPosition: "center" }}
        onDoubleClick={(e) => {
          if (e.target instanceof Element && e.target.closest("button")) return;
          const r = e.currentTarget.getBoundingClientRect();
          zoomStep((s) => (s > 1 ? 1 : 2), r.width ? { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) } : undefined);
        }}
        // the browser's own drag of an <img> took the pointer from the pan: pointerdown → dragstart → pointercancel (VIEW-119)
        onDragStart={(e) => e.preventDefault()}
        data-zoomed={scale > 1 || undefined}
        data-dragging={(scale > 1 && dragging) || undefined}
        data-ease={ease || undefined}
        data-settle={settle !== null || undefined}
        data-testid="lightbox-stage"
        // which way the photo came from: it slides in from there (VIEW-091); none on opening, that is the zoom
        data-dir={moved.dir}
        // playing, the next photo waits, unseen, until it has loaded, then fades in over the one before (VIEW-075)
        data-wait={(playing && stage === null) || undefined}
        data-scale={scale}
      >
        {prev && playing ? (
          <img
              draggable={false}
            key={`prev-${prev.id}`}
            // whole while the next loads; then it fades out under it (its edges went in one frame, audit round 118)
            className={stage !== null ? "story-prev out" : "story-prev"}
            data-testid="story-prev"
            src={mediaUrl(prev.id, "p1024", prev.ch)}
            alt=""
            aria-hidden="true"
            // the size its drift ended at: it shrank back in one frame (audit round 117)
            style={{ scale: "1.05", ...(prev.rot ? { transform: `rotate(${prev.rot}deg)` } : {}) }}
          />
        ) : null}
        {asset && cropFrame ? (
          // cropped or straightened: the photo in a frame of the crop's shape, fitted to the stage (ADR-0057)
          <div className="lb-crop" style={{ width: `${cropFrame.bw}px`, height: `${cropFrame.bh}px`, transform: `translate(-50%, -50%) ${view}` }}>
            <Edited edit={shown} aspect={cropFrame.fullW / cropFrame.fullH}>
              <>
            <img
              draggable={false}
              key={`${asset.id}-t512`}
              src={mediaUrl(asset.id, "t512", asset.ch)}
              alt=""
              data-variant="t512"
              onLoad={(e) => {
                setStage((s) => s ?? "t512");
                setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
              }}
              style={frameStyle(cropFrame)}
            />
            {stage !== null && (
              <img
              draggable={false}
                key={`${asset.id}-p1024`}
                src={mediaUrl(asset.id, "p1024", asset.ch)}
                alt={asset.taken_at ? t("viewer.photoAlt", { date: asset.taken_at.slice(0, 10) }) : ""}
                data-variant="p1024"
                onLoad={() => setStage((s) => (s === "p2048" ? s : "p1024"))}
                style={frameStyle(cropFrame)}
              />
            )}
            {sharp ? (
              // zoomed in: the 2048 px preview, made on first request (10 §3.4); the 1024 one stays under it until then
              <img
              draggable={false}
                key={`${asset.id}-p2048`}
                src={mediaUrl(asset.id, "p2048", asset.ch)}
                alt=""
                data-variant="p2048"
                onLoad={() => setStage("p2048")}
                onError={(e) => (e.currentTarget.style.visibility = "hidden")}
                style={frameStyle(cropFrame)}
              />
            ) : null}
</>
            </Edited>
          </div>
        ) : asset ? (
          <>
            <img
              draggable={false}
              key={`${asset.id}-t512`}
              src={mediaUrl(asset.id, "t512", asset.ch)}
              alt=""
              data-variant="t512"
              onLoad={(e) => {
                setStage((s) => s ?? "t512");
                setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
              }}
              style={imgStyle}
            />
            {stage !== null && (
              <img
              draggable={false}
                key={`${asset.id}-p1024`}
                src={mediaUrl(asset.id, "p1024", asset.ch)}
                alt={asset.taken_at ? t("viewer.photoAlt", { date: asset.taken_at.slice(0, 10) }) : ""}
                data-variant="p1024"
                onLoad={() => setStage((s) => (s === "p2048" ? s : "p1024"))}
                style={imgStyle}
              />
            )}
            {sharp ? (
              // zoomed in: the 2048 px preview, made on first request (10 §3.4); the 1024 one stays under it until then
              <img
              draggable={false}
                key={`${asset.id}-p2048`}
                src={mediaUrl(asset.id, "p2048", asset.ch)}
                alt=""
                data-variant="p2048"
                onLoad={() => setStage("p2048")}
                onError={(e) => (e.currentTarget.style.visibility = "hidden")}
                style={imgStyle}
              />
            ) : null}
</>
        ) : null}
        {beside ? (
          <div
            className="lb-neighbour"
            data-testid="lightbox-neighbour"
            data-side={besideSide ?? undefined}
            aria-hidden="true"
            style={{ "--lb-shift": `${swipe.x}px`, backgroundImage: besidePh ? `url("${besidePh}")` : undefined } as React.CSSProperties}
          >
            {/* the whole pane, as the photo on show (VIEW-142): turned a quarter, the stage's sides swapped */}
            <img draggable={false} src={mediaUrl(beside.id, "t512", beside.ch)} alt="" style={turnStyle(beside.rot, stageBox.w, stageBox.h)} />
          </div>
        ) : null}
        {asset && showInfo && natural && scale === 1 && !rot ? <PhotoFaces id={asset.id} photo={natural} /> : null}
        {asset && !editing && natural && scale === 1 && !rot && match?.(asset.id) ? <FoundFace photo={natural} match={match(asset.id)!} /> : null}
        {asset && judge && !editing && !ended && !playing ? <JudgeBar judge={judge} state={judge.state(asset.id)} now={judgedNow} onAnswer={judged} /> : null}
        {/* how far in (VIEW-134): said to a screen reader on each change, and shown for a moment */}
        <span className="lb-zoom-level tnum" aria-live="polite" data-testid="lightbox-zoom" data-flip={zoomTick % 2}>
          {scale > 1 ? new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 }).format(scale) : null}
        </span>
        {grid.total > 1 && !ended ? (
          <>
            <button type="button" onClick={() => step(-1)} aria-label={t("lightbox.prev")} className="lb-step absolute left-2 rounded-full bg-black/40 px-3 py-2">‹</button>
            <button type="button" onClick={() => step(1)} aria-label={t("lightbox.next")} className="lb-step absolute right-2 rounded-full bg-black/40 px-3 py-2">›</button>
          </>
        ) : null}
      </div>
      <nav ref={filmRef} className="filmstrip" aria-label={t("lightbox.filmstrip")} style={ended ? { visibility: "hidden" } : undefined}>
        {film.map((f) => (
          <button
            key={f.a.id}
            type="button"
            aria-current={f.ord === ord}
            aria-label={t("lightbox.position", { n: f.ord + 1, total: grid.total })}
            onClick={() => setOrd(f.ord)}
            style={{
              backgroundImage: `url(${mediaUrl(f.a.id, "t256", f.a.ch)}), url(${placeholder(f.a.thumbhash) ?? ""})`,
              ...turnStyle(f.a.id === asset?.id ? rot : f.a.rot), // a square tile: turning is enough (ROT-004)
            }}
          />
        ))}
      </nav>
      {showInfo && asset && !editing && <InfoPanel id={asset.id} onSaved={() => setToast(t("lightbox.correctionSaved"))} askTick={askTick} takeAskFocus={takeAskFocus} />}
      {editing && asset ? (
        <EditPanel
          initial={saved}
          // the photo's own size, turned: search results carry none, and crops did nothing (round 145, EDIT-018)
          w={(quarter ? photoDims.h : photoDims.w) ?? 0}
          h={(quarter ? photoDims.w : photoDims.h) ?? 0}
          onChange={setDraft}
          onSave={(e) => editDone(Object.keys(e).length > 1 ? e : null)}
          onRevert={() => editDone(null)}
          auto={async () => {
            // the 1024 px preview's brightness, drawn small; no model (EDIT-016)
            const bmp = await createImageBitmap(await previewBlob(asset.id));
            const c = document.createElement("canvas");
            const k = Math.min(1, 256 / Math.max(bmp.width, bmp.height));
            c.width = Math.max(1, Math.round(bmp.width * k));
            c.height = Math.max(1, Math.round(bmp.height * k));
            const g = c.getContext("2d");
            if (!g) return { v: 1 };
            g.drawImage(bmp, 0, 0, c.width, c.height);
            bmp.close();
            return autoEdit(g.getImageData(0, 0, c.width, c.height).data);
          }}
          onCancel={() => {
            setEditing(false);
            setDraft(null);
            requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("[data-edit-open]")?.focus());
          }}
        />
      ) : null}
      {faceAsk ? (
        // a press on the dimmed backdrop keeps focus in the question (SHARE-048)
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="lb-faces-h"
            className="max-w-sm space-y-3 rounded-[var(--radius-lg)] bg-[var(--surface)] p-5"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                faceNo();
                return;
              }
              // Tab goes round its buttons: it reached the Lightbox behind, where Esc closed both (round 148, SHARE-047)
              if (e.key !== "Tab") return;
              e.preventDefault();
              e.stopPropagation();
              const bs = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
              const at = bs.indexOf(document.activeElement as HTMLElement);
              bs[(at + (e.shiftKey ? -1 : 1) + bs.length) % bs.length]?.focus();
            }}
          >
            <h2 id="lb-faces-h" className="font-semibold">
              {t("share.faceOne")}
            </h2>
            <p className="text-sm text-[var(--text-muted)]">{t(faceAsk.copy ? "share.facesNoteCopy" : "share.facesNote")}</p>
            <div className="flex flex-wrap gap-2">
              <Button autoFocus variant="ghost" onClick={faceNo}>
                {t("batch.cancel")}
              </Button>
              <Button
                variant="ghost"
                className="share-risky danger"
                onClick={() => {
                  const { go } = faceAsk;
                  setFaceAsk(null);
                  go();
                }}
              >
                {t(faceAsk.copy ? "share.copyAnyway" : "share.facesAnyway")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {toast && <Toast text={toast} onDone={() => setToast(null)} />}
      {folderDone ? (
        <p role="status" className="toast flex items-center gap-2 text-sm">
          <span>{t("share.savedTo", { n: "1", dir: folderDone.dir.split(/[\\/]/).filter(Boolean).pop() ?? folderDone.dir })}</span>
          {platform().openShared ? (
            <button type="button" className="chip" onClick={() => void platform().openShared!(folderDone.handle)}>
              {t("share.openFolder")}
            </button>
          ) : null}
          <button type="button" className="underline" aria-label={t("share.dismiss")} onClick={() => setFolderDone(null)}>
            ×
          </button>
        </p>
      ) : null}
      {editUndo ? (
        <p role="status" className="toast flex items-center gap-2 text-sm">
          <span>{editUndo.text}</span>
          <button
            type="button"
            className="chip"
            onClick={() => {
              const u = editUndo;
              setEditUndo(null);
              backToEdit();
              setEdits((m) => ({ ...m, [u.id]: u.prev }));
              void (u.prev ? api.setEdit(u.id, u.prev) : api.revertEdit(u.id)).then(() => {
                for (const q of ["timeline", "search", "on-this-day", "album", "asset-edit"]) void qcr.invalidateQueries({ queryKey: [q] });
              });
            }}
          >
            {t("edit.undo")}
          </button>
          <button type="button" className="underline" aria-label={t("share.dismiss")} onClick={() => (setEditUndo(null), backToEdit())}>
            ×
          </button>
        </p>
      ) : null}
    </div>
  );
}

/** What a key handler reads: React's event from inside the dialog, or the document's own when focus is on <body>. */
/** the most a photo is enlarged */
const MAX_ZOOM = 8;
/** how far a zoomed photo may be moved on an axis where it is still smaller than the stage */
const PAN_GIVE = 48;
/** how far sideways a finger goes before letting go changes the photo */
const SWIPE_PX = 48;
/** how long a swipe that was let go takes to finish, whatever is left of its way (VIEW-143) */
const CARRY_MS = 180;
/** between this photo and the one beside it while they slide (VIEW-138; the same 16 px as .lb-neighbour) */
const NEIGHBOUR_GAP = 16;
const NO_SWIPE = { x: 0, y: 0, k: 0 };
/** how far down, as a share of the stage's height, a finger goes before letting go closes the viewer */
const CLOSE_AT = 0.25;

/** a flick down closes too: faster than this (px/ms) over the FLICK_WINDOW_MS before the last move, having gone
 *  FLICK_PX (VIEW-147), let go within FLICK_PAUSE_MS of that move and FLICK_STEEP times further down than across
 *  (VIEW-154/155) */
const FLICK_SPEED = 0.4;
const FLICK_WINDOW_MS = 100;
/** a gesture this short is judged as a whole as well: its average speed counts (VIEW-164) */
const FLICK_WHOLE_MS = 300;
const FLICK_PAUSE_MS = 60;
const FLICK_PX = 60;
const FLICK_STEEP = 1.5;

type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "defaultPrevented"> & { target: EventTarget | null; currentTarget: EventTarget | null; preventDefault: () => void };

/** A modal dialog that is not this Lightbox, nor inside it, is open: the keyboard is that dialog's. */
function otherModal(self: HTMLElement | null): boolean {
  return [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].some((d) => d !== self && !self?.contains(d));
}

function trapFocus(e: Pick<KeyPress, "shiftKey" | "preventDefault">, root: HTMLElement | null) {
  if (!root) return;
  // hidden controls are not in the round: behind the end card, Tab from 關閉 went to the page (audit round 116, VIEW-071)
  const f = [...root.querySelectorAll<HTMLElement>("button, select, input, textarea, a[href], [tabindex='0']")].filter(
    (x) => !x.hasAttribute("disabled") && !x.closest("[style*='visibility: hidden']"),
  );
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  const at = document.activeElement as HTMLElement | null;
  if (!at || at === root || !root.contains(at)) {
    // on the dialog itself (as it opens) or outside it: Shift+Tab went to the page behind (A11Y-012)
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && at === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && at === last) {
    e.preventDefault();
    first.focus();
  }
}

function fmtExposure(s?: number): string | null {
  if (!s) return null;
  return s >= 1 ? `${s}s` : `1/${Math.round(1 / s)}s`;
}

export function InfoPanel({ id, onSaved, askTick, takeAskFocus }: { id: string; onSaved: () => void; askTick?: number; takeAskFocus?: () => boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["asset", id, i18n.language], queryFn: () => api.asset(id, i18n.language) });
  const preset = useQuery({ queryKey: ["preset", "by-content-12", i18n.language], queryFn: () => api.preset("by-content-12", i18n.language) });
  const names = new Map((preset.data?.categories ?? []).map((c) => [c.key, c.name]));
  const [pick, setPick] = useState("");
  const save = useMutation({
    mutationFn: () => api.correct(id, pick),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["asset", id] });
      onSaved();
    },
  });
  const a: AssetInfo | undefined = info.data;
  const p = platform();
  if (!a) return <aside className="info" aria-label={t("lightbox.info")}>{t("viewer.loading")}</aside>;
  const ex = a.exif ?? {};
  const camera = [ex.camera_make, ex.camera_model].filter(Boolean).join(" ");
  const exposure = [fmtExposure(ex.exposure_s), ex.f_number ? `f/${ex.f_number}` : null, ex.iso ? `ISO ${ex.iso}` : null, ex.focal_mm ? `${ex.focal_mm} mm` : null]
    .filter(Boolean)
    .join(" · ");
  const rows: Array<[string, string | null]> = [
    [t("lightbox.exif.date"), a.taken_at ? formatDate(a.taken_at, "dateTime", i18n.language) + (a.date_source === "mtime" ? ` (${t("viewer.dateFromMtime")})` : "") : null],
    [t("lightbox.exif.camera"), camera || null],
    [t("lightbox.exif.lens"), ex.lens ?? null],
    [t("lightbox.exif.exposure"), exposure || null],
    // as it is shown: a quarter turn swaps the sides (ROT-004)
    [t("lightbox.exif.size"), a.width && a.height ? (a.rotation === 90 || a.rotation === 270 ? `${a.height} × ${a.width}` : `${a.width} × ${a.height}`) : null],
  ];
  return (
    <aside className="info space-y-4" aria-label={t("lightbox.info")} data-testid="info-panel">
      <section aria-labelledby="ai-h">
        <h2 id="ai-h" className="mb-2 font-semibold">{t("lightbox.ai.title")}</h2>
        {a.human_label && (
          <p data-testid="human-label">
            {t("lightbox.ai.human")}: <strong>{names.get(a.human_label.category) ?? a.human_label.category}</strong>
          </p>
        )}
        {a.labels.length === 0 && <p className="text-[var(--text-muted)]">{t("lightbox.ai.none")}</p>}
        {a.labels[0]?.caption ? <p data-testid="ai-caption" className="mb-2">{a.labels[0].caption}</p> : null}
        {(a.labels[0]?.tags?.length ?? 0) > 0 ? (
          <ul aria-label={t("lightbox.ai.tags")} data-testid="ai-tags" className="mb-3 flex flex-wrap gap-1 text-xs">
            {a.labels[0].tags!.map((g) => (
              <li key={g} className="rounded-[var(--radius-sm)] bg-[var(--surface-2)] px-2 py-0.5">{a.labels[0].tag_names?.[g] ?? g}</li>
            ))}
          </ul>
        ) : null}
        {a.faces_state === "folder_off" ? (
          <p data-testid="faces-folder-off" className="mb-3 text-sm text-[var(--text-muted)]">
            {t("lightbox.facesFolderOff")}{" "}
            <Link to="/settings/faces" className="underline">{t("lightbox.facesSettings")}</Link>
          </p>
        ) : null}
        {(a.people?.length ?? 0) === 0 && (a.faces_found?.total ?? 0) > 0 ? (
          <details data-testid="faces-nobody" className="mb-3 text-sm text-[var(--text-muted)]">
            {/* one short line; why, for whoever asks (VIEW-031) */}
            <summary className="cursor-pointer">{t("lightbox.facesNobodyShort", { n: a.faces_found!.total })}</summary>
            {t(
              a.faces_found!.small === a.faces_found!.total
                ? "lightbox.facesNobodyAllSmall"
                : a.faces_found!.small
                  ? "lightbox.facesNobodySmall"
                  : "lightbox.facesNobody",
              {
                n: a.faces_found!.total,
                small: a.faces_found!.small,
              },
            )}
          </details>
        ) : null}
        <NameFaces
          assetId={id}
          faces={(a.unknown_faces ?? []).filter((u) => !u.small && u.id)}
          small={(a.unknown_faces ?? []).filter((u) => u.small).length}
        />
        {(a.people?.length ?? 0) > 0 ? (
          <div className="mb-3">
            <h3 className="mb-1 text-sm text-[var(--text-muted)]">{t("lightbox.people")}</h3>
            <ul data-testid="photo-people" className="flex flex-wrap gap-1 text-sm">
              {a.people!.map((p) => (
                <li key={p.id} className="flex items-center gap-1">
                  <Link to="/people/$personId" params={{ personId: p.id }} className="person-chip" translate="no">
                    {a.people_faces?.[p.id] ? (
                      <FaceCrop assetId={id} ch={a.people_faces[p.id].ch} bbox={a.people_faces[p.id].bbox} className="person-chip-face" />
                    ) : null}
                    <span>{p.name ?? t("faces.unnamed")}</span>
                  </Link>
                  <Link
                    to="/people/find"
                    search={{ person: p.id }}
                    className="face-find"
                    title={t("faces.find.fromFace")}
                    aria-label={p.name ? t("faces.find.fromPerson", { name: p.name }) : t("faces.find.fromFace")}
                  >
                    <StudioIcon name="search" size={14} /> <span>{t("faces.find.fromHere")}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {a.labels.slice(0, 1).map((l) => (
          <div key={l.result_id} className="text-sm" data-testid="ai-label">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-[var(--text-muted)]">{t("lightbox.ai.category")}</dt>
              <dd data-testid="ai-category">
                {names.get(l.category ?? "") ?? l.category} · {t(`lightbox.decision.${l.decision}`, { defaultValue: l.decision })}
              </dd>
            </dl>
            {/* how the AI decided is for the curious, collapsed (VIEW-030; the fingerprint is 08 §8.3's advanced detail) */}
            <details className="mt-1 text-xs text-[var(--text-muted)]">
              <summary className="cursor-pointer">{t("lightbox.ai.details")}</summary>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                {l.confidence !== null && (
                  <>
                    <dt>{t("lightbox.ai.confidence")}</dt>
                    <dd className="tnum">{t("common.percent", { n: Math.round(l.confidence * 100) })}</dd>
                  </>
                )}
                <dt>{t("lightbox.ai.layer")}</dt>
                <dd data-testid="ai-layer">{t(`lightbox.layer.${l.source}`, { defaultValue: l.source })}</dd>
                <dt>{t("lightbox.ai.model")}</dt>
                <dd className="break-all font-mono" data-testid="ai-model" translate="no">
                  {l.model_fingerprint}
                </dd>
              </dl>
            </details>
          </div>
        ))}
        {a.labels.length > 1 ? (
          /* earlier analyses (other models or settings) are history, not three opinions at once */
          <details data-testid="ai-history" className="mt-2 text-xs text-[var(--text-muted)]">
            <summary className="cursor-pointer">{t("lightbox.ai.history", { n: a.labels.length - 1 })}</summary>
            <ul className="mt-1 space-y-0.5">
              {a.labels.slice(1).map((l) => (
                <li key={l.result_id}>
                  {names.get(l.category ?? "") ?? l.category}
                  {l.confidence !== null ? ` · ${t("common.percent", { n: Math.round(l.confidence * 100) })}` : ""}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {/* a small 「修改…」 chip beside the category, not a form in the middle of the panel (audit round 27) */}
        <form
          className="mt-2 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) save.mutate();
          }}
        >
          <label className="text-sm">
            {/* the name on the control itself: a hidden span was measured as clipped text (I18N-004) */}
            <select aria-label={t("lightbox.correct")} value={pick} onChange={(e) => setPick(e.target.value)} className="facet-chip control-sm cursor-pointer text-xs">
              <option value="">{t("lightbox.correctShort")}</option>
              {(preset.data?.categories ?? []).map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {pick ? (
            <button type="submit" className="btn btn-sm rounded-full bg-[var(--accent)] px-3 text-xs text-[var(--accent-fg)]">{t("lightbox.correctSave")}</button>
          ) : null}
        </form>
      </section>
      <section aria-labelledby="exif-h">
        <h2 id="exif-h" className="mb-2 font-semibold">{t("lightbox.exif.title")}</h2>
        {/* one icon per fact, as photo apps show them; the label stays for screen readers */}
        <dl className="info-facts text-sm">
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="info-fact">
                {/* icon and a quiet label: a hidden label was measured as clipped (I18N-004) and is read by E2E-L-001 */}
                <dt className="flex items-center gap-2 text-[var(--text-muted)]">
                  <InfoIcon kind={FACT_ICONS[rows.findIndex((r) => r[0] === k)]} />
                  {k}
                </dt>
                <dd className="tnum">{v}</dd>
              </div>
            ))}
        </dl>
      </section>
      <Suspense fallback={null}>
        <AskPhoto assetId={id} focusTick={askTick} takeFocus={takeAskFocus} />
      </Suspense>
      {(a.locations ?? []).length > 0 && (
        <section aria-labelledby="loc-h">
          <h2 id="loc-h" className="mb-2 font-semibold">{t("lightbox.exif.locations")}</h2>
          <ul className="space-y-1 text-sm">
            {[...new Map((a.locations ?? []).map((l) => [`${l.root_alias}/${l.rel_path}`, l])).values()].map((l) => (
              <li key={`${l.source_id}:${l.rel_path}`} className="flex items-center gap-2">
                <span className="break-all font-mono text-xs">{`${l.root_alias}/${l.rel_path}`}</span>
                {p.kind === "desktop" && p.revealInFileManager && (
                  <button
                    type="button"
                    onClick={() => void p.revealInFileManager!(l.root_alias, l.rel_path)}
                    aria-label={t("lightbox.reveal")}
                    title={t("lightbox.reveal")}
                    className="icon-button shrink-0"
                  >
                    <InfoIcon kind="folder" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

/** Binds the F key to this photo's ★ (ADR-0041). */
/** F: ★ the photo on screen once its state is in (ADR-0041); a press during → waits for it (COL-013). */
function FavoriteHotkey({ assetId, wanted, done }: { assetId: string; wanted: boolean; done: () => void }) {
  const fav = useFavorite(assetId);
  useEffect(() => {
    if (!wanted || !fav.ready) return;
    fav.toggle();
    done();
  }, [wanted, fav, done]);
  return null;
}

const FACT_ICONS = ["calendar", "camera", "lens", "aperture", "size"] as const;
type IconKind = (typeof FACT_ICONS)[number] | "folder";

/** Line icons for the info panel (24-unit grid, currentColor), drawn inline: no icon font to load. */
function InfoIcon({ kind }: { kind: IconKind }) {
  const d: Record<IconKind, string> = {
    calendar: "M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
    camera: "M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
    lens: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    aperture: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 3l3 7M21 12l-7 3M12 21l-3-7M3 12l7-3",
    size: "M4 4h6M4 4v6M20 20h-6M20 20v-6M4 4l6 6M20 20l-6-6",
    folder: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  };
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
      <path d={d[kind]} />
    </svg>
  );
}

/** 「這是誰？」 for the recognisable faces no group took (VIEW-032): one name makes them findable. */
const NAME_ROWS = 4;

function hoverFace(id: string | null) {
  window.dispatchEvent(new CustomEvent("opa:face-hover", { detail: id })); // the box on the photo lights up (VIEW-033)
}

function NameFaces({
  assetId,
  faces,
  small,
}: {
  assetId: string;
  faces: Array<{ id?: string; bbox: number[]; ch?: string | null }>;
  small: number;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [all, setAll] = useState(false); // four rows first: the rest of the panel stays in view (VIEW-034)
  const save = useMutation({
    mutationFn: () => api.nameFace(open!, name.trim()),
    onSuccess: () => {
      setOpen(null);
      setName("");
      void qc.invalidateQueries({ queryKey: ["asset", assetId] });
      void qc.invalidateQueries({ queryKey: ["people"] });
    },
  });
  if (!faces.length) return null;
  return (
    <div className="mb-3">
    <ul className="name-faces" aria-label={t("lightbox.nameFaces")}>
      {(all ? faces : faces.slice(0, NAME_ROWS)).map((f) => (
        <li
          key={f.id}
          data-testid="name-face-row"
          className="name-face-row"
          onMouseEnter={() => hoverFace(f.id ?? null)}
          onMouseLeave={() => hoverFace(null)}
          onFocus={() => hoverFace(f.id ?? null)}
          onBlur={() => hoverFace(null)}
        >
          <FaceCrop assetId={assetId} ch={f.ch ?? null} bbox={f.bbox} className="name-face-crop" />
          {open === f.id ? (
            <form
              className="name-face-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) save.mutate();
              }}
            >
              <input
                aria-label={t("lightbox.faceName")}
                placeholder={t("lightbox.faceNamePlaceholder")}
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm"
              />
              <button type="submit" className="whitespace-nowrap text-sm underline">
                {t("lightbox.saveFaceName")}
              </button>
            </form>
          ) : (
            <span className="name-face-acts">
              <button type="button" className="whitespace-nowrap text-sm underline" onClick={() => setOpen(f.id ?? null)}>
                {t("lightbox.whoIsThis")}
              </button>
              <Link to="/people/find" search={{ face: f.id, photo: assetId }} className="text-sm underline">
                {t("faces.find.fromFace")}
              </Link>
            </span>
          )}
        </li>
      ))}
    </ul>
    {!all && faces.length > NAME_ROWS ? (
      <button type="button" className="mt-1 text-sm underline" onClick={() => setAll(true)}>
        {t("lightbox.showMoreFaces", { n: faces.length - NAME_ROWS })}
      </button>
    ) : null}
    {small ? (
      <p data-testid="name-faces-small" className="mt-1 text-xs text-[var(--text-muted)]">
        {t("lightbox.nameFacesSmall", { n: small })}
      </p>
    ) : null}
    </div>
  );
}

function JudgeBar({ judge, state, now, onAnswer }: { judge: Judge; state: ReturnType<Judge["state"]>; now: "yes" | "no" | null; onAnswer: (yes: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const who = judge.name ? shortName(judge.name) : t("faces.thisPerson");
  if (!state) return null;
  return (
    <div data-testid="lb-judge" className="lb-judge" role="group" aria-label={t("faces.find.isThis", { name: who })}>
      <p>
        <span role="status">{now ? t(now === "yes" ? "faces.find.saidYes" : "faces.find.saidNo") : null}</span>
        {judge.undo ? <button type="button" className="lb-judge-undo" onClick={judge.undo}>{t("faces.undoReview")}</button> : null}
        {judge.left ? <span className="tnum">{t("faces.find.possibleLeft", { n: judge.left.toLocaleString(i18n.language) })}</span> : null}
      </p>
      {state === "yes" || state === "no" ? (
        now ? null : <span>{t(state === "yes" ? "faces.find.saidYes" : "faces.find.saidNo")}</span>
      ) : state === "certain" ? (
        <button type="button" onClick={() => onAnswer(false)}>{t("faces.find.notName", { name: who })}</button>
      ) : (
        <>
          <span aria-hidden="true">{t("faces.find.isThis", { name: who })}</span>
          <button type="button" onClick={() => onAnswer(false)}>{t("faces.no")}</button>
          <button type="button" data-yes="" onClick={() => onAnswer(true)}>{t("faces.yes")}</button>
        </>
      )}
    </div>
  );
}

/** With the info panel open, the faces of the photo are marked where they are (VIEW-026). */
function PhotoFaces({ id, photo }: { id: string; photo: { w: number; h: number } }) {
  const { i18n } = useTranslation();
  const info = useQuery({ queryKey: ["asset", id, i18n.language], queryFn: () => api.asset(id, i18n.language) });
  const people = (info.data?.people ?? []).flatMap((p) => {
    const f = info.data?.people_faces?.[p.id];
    return f ? [{ id: p.id, name: p.name, bbox: f.bbox }] : [];
  });
  const unknown = info.data?.unknown_faces ?? [];
  return people.length || unknown.length ? <FaceBoxes photo={photo} people={people} unknown={unknown} /> : null;
}

const SLIDE_MS = 4000;
/** how long the photo before fades under the next (as long as its CSS animation) */
const PREV_FADE_MS = 950;
/** the longest the photo before waits for the next one to load */
const PREV_HOLD_MS = 3000;
/** up to this many photos, the progress is a segment each; more, one bar */
const STORY_SEGMENTS = 60;

/** The Lightbox's keys, from 「?」 or its button (VIEW-040). Esc closes the list, not the Lightbox. */
function KeyList({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const rows: Array<[string, string]> = [
    ["← → PgUp PgDn", t("lightbox.k.prevNext")],
    ["← ↑ → ↓", t("lightbox.k.pan")],
    [t("lightbox.k.space"), t("lightbox.k.play")],
    ["F", t("lightbox.k.fav")],
    ["R", t("lightbox.k.rotate")],
    ["Delete", t("trash.move")],
    ["I", t("lightbox.k.info")],
    ["+ − 0", t("lightbox.k.zoom")],
    ["?", t("lightbox.keys")],
    ["Esc", t("lightbox.k.close")],
  ];
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("lightbox.keys")}
      tabIndex={-1}
      className="key-list"
      onKeyDown={(e) => {
        e.stopPropagation(); // keys here are not the Lightbox's
        if (e.key === "Escape" || e.key === "?") onClose();
      }}
    >
      <div className="flex items-center">
        <h2 className="font-semibold">{t("lightbox.keys")}</h2>
        <button type="button" className="ml-auto underline text-sm" onClick={onClose}>
          {t("lightbox.close")}
        </button>
      </div>
      <dl>
        {rows.map(([k, what]) => (
          <div key={k} className="flex gap-3 py-1">
            <dt className="w-20 shrink-0">
              <kbd>{k}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

