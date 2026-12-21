import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { withLanguage } from "../../lib/i18n";
import { typingIn } from "../../lib/typing";
import { memoryGrid, OnThisDay } from "../memories/OnThisDay";
import type { Density } from "./timeline";
import "./photo-desk.css";
import { PhotoGrid, type GridApi } from "./PhotoGrid";
import { all, chosen, NONE, pick, span, type Selection } from "./selection";
import { tileOf, withCloseTransition, withTransition } from "./transition";
import { PageShell, PageTitle } from "../../components/PageShell";

const FaceOptInCard = lazy(() => import("../people/FaceOptInCard").then((m) => ({ default: m.FaceOptInCard })));
const TimelineBatch = lazy(() => withLanguage(import("./TimelineBatch")));
const Lightbox = lazy(() => withLanguage(import("./Lightbox")).then((m) => ({ default: m.Lightbox })));
const STORAGE = "opa.photoDensity";
const sizes = ["compact", "standard", "comfortable"] as const;
function storedDensity(): Density {
  try {
    const value = localStorage.getItem(STORAGE);
    if (value === "compact" || value === "comfortable") return value;
  } catch { /* use the default when storage is unavailable */ }
  return "standard";
}

export function PhotosPage() {
  const { t, i18n } = useTranslation();
  const [density, setDensity] = useState<Density>(storedDensity);
  const [picking, setPicking] = useState(false);
  const buckets = useQuery({ queryKey: ["timeline", "buckets"], queryFn: api.buckets });
  const total = buckets.data?.buckets.reduce((n, b) => n + b.count, 0);
  const resize = (size: Density) => {
    setDensity(size);
    try { localStorage.setItem(STORAGE, size); } catch { /* keep it for this session */ }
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
    <PageShell width="wide" as="div" className="photo-desk flex h-full flex-col">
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
        {!!total && <button type="button" className="desk-pick" aria-pressed={picking || choosing}
          onClick={() => { if (picking || choosing) clear(); else setPicking(true); }}>
          {t(picking || choosing ? "photoDesk.reset" : "photoDesk.choose")}
        </button>}
      </header>
      {picking && !choosing && <p role="status" className="desk-hint">{t("photoDesk.hint")}</p>}
      {/* here, not above the page: a card outside the grid's box pushed its bottom past the window */}
      <Suspense fallback={null}>
        {!choosing && !picking && !scrolledAway && <FaceOptInCard />}
      </Suspense>
      <OnThisDay away={scrolledAway || choosing || picking} onOpen={(ids, start) => setOpen({ ord: start, grid: memoryGrid(ids) })} />
      {choosing && <Suspense fallback={<p role="status" className="desk-hint">{t("common.loading")}</p>}><TimelineBatch sel={sel} onClear={clear} /></Suspense>}
      <div className="desk-scroll min-h-0 flex-1">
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
        onOpen={(pos, grid) => withTransition(() => setOpen({ ord: grid.ordinal(pos), grid }), document.activeElement)}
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
