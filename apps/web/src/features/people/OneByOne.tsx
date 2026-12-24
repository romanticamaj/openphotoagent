// 「一張一張確認」 (FACE-UI-044): one possible face at a time, enlarged, beside the face it is compared with. A thumbnail
// of a group photo cannot be judged. Every answer is one press and is saved at once (useAnswers).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FaceCrop } from "../../components/FaceCrop";
import { StudioIcon } from "../../components/StudioIcon";
import { mediaUrl } from "../../lib/api";
import { AnswerNote } from "./AnswerNote";
import type { Found } from "./findMerge";
import type { Answers } from "./useAnswers";

/** 「其餘 N 張都不是」 asks first above this many */
const ASK_OVER = 20;

export function OneByOne({ name, reference, list, certain = false, answers, onClose }: {
  name: string | null;
  reference: ReactNode;
  list: Found[];
  /** looking through the certain ones: a yes leaves the photo where it is, so it is counted here */
  certain?: boolean;
  answers: Answers;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const box = useRef<HTMLDivElement>(null);
  // the photos there were when this opened: ones found meanwhile do not move the end away
  const [all, setAll] = useState(() => list.map((f) => f.asset_id));
  const [skipped, setSkipped] = useState<string[]>([]);
  const [asking, setAsking] = useState(false); // 「其餘都不是」 for many: once more
  const open = all.flatMap((id) => list.find((f) => f.asset_id === id && f.bbox && f.face_id) ?? []);
  const left = open.filter((f) => !skipped.includes(f.asset_id));
  const now = left[0];
  // found since, by an answer given here: offered at the end (FACE-UI-115)
  const since = certain ? [] : list.filter((f) => f.bbox && f.face_id && !all.includes(f.asset_id)).map((f) => f.asset_id);
  const at = all.length - left.length + 1;
  useEffect(() => box.current?.focus(), []);
  // the button that gave the last answer is gone: the keys stay in here, or Esc went nowhere (FACE-UI-118)
  useEffect(() => {
    if (!now && !box.current?.contains(document.activeElement)) box.current?.focus();
  }, [now]);
  const who = name ?? t("faces.thisPerson");
  const act = {
    y: () => {
      if (!now) return;
      answers.answer([now], []);
      if (certain) setSkipped((x) => [...x, now.asset_id]);
    },
    n: () => now && answers.answer([], [now]),
    s: () => now && setSkipped((x) => [...x, now.asset_id]),
  };
  return (
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={t("faces.find.isThis", { name: who })}
      tabIndex={-1}
      className="one-by-one"
      onKeyDown={(e) => {
        e.stopPropagation(); // the results under it have the same keys
        if (e.key === "Escape") return onClose();
        if (e.key === "Tab") {
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
          const end = e.shiftKey ? all[0] : all[all.length - 1];
          if (document.activeElement !== end && !(e.shiftKey && document.activeElement === e.currentTarget)) return;
          e.preventDefault();
          (e.shiftKey ? all[all.length - 1] : all[0])?.focus();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
          e.preventDefault();
          if (answers.last) answers.undo();
          return;
        }
        const key = e.key.toLowerCase() as keyof typeof act;
        if (e.ctrlKey || e.metaKey || e.altKey || !(key in act)) return;
        e.preventDefault();
        act[key]();
      }}
    >
      <div className="one-head">
        <h2 className="section-heading">{t("faces.find.isThis", { name: who })}</h2>
        <span data-testid="one-progress" className="tnum">{now ? t("faces.find.progressOf", { n: n(at), total: n(all.length) }) : null}</span>
        <button type="button" className="icon-button" aria-label={t("faces.find.oneClose")} onClick={onClose}><StudioIcon name="x" /></button>
      </div>
      {now ? (
        <>
          <div className="one-faces">
            <figure>
              <div className="one-face">{reference}</div>
              <figcaption translate={name ? "no" : undefined}>{who}</figcaption>
            </figure>
            <figure>
              <div className="one-face"><FaceCrop key={now.asset_id} assetId={now.asset_id} ch={now.ch ?? null} bbox={now.bbox!} /></div>
              <figcaption>{now.taken_at?.slice(0, 10) ?? t("viewer.unknownDate")}</figcaption>
            </figure>
            {/* where it was taken helps as much as the face does */}
            <img key={`w${now.asset_id}`} className="one-whole" src={mediaUrl(now.asset_id, "t512", now.ch)} alt="" />
          </div>
          <div className="one-acts">
            <Button size="lg" variant="ghost" onClick={act.n}>{t("faces.no")} <kbd aria-hidden="true" className="find-for-mouse">N</kbd></Button>
            <Button size="lg" onClick={act.y}>{t("faces.yes")} <kbd aria-hidden="true" className="find-for-mouse">Y</kbd></Button>
            <Button size="lg" variant="ghost" onClick={act.s}>{t("faces.skip")} <kbd aria-hidden="true" className="find-for-mouse">S</kbd></Button>
          </div>
          {certain || (left.length === 1 && !asking) ? null : asking ? (
            <div className="one-acts" role="group" aria-label={t("faces.find.restNo", { n: n(left.length) })}>
              <Button autoFocus size="lg" variant="ghost" onClick={() => setAsking(false)}>{t("faces.find.restNotYet")}</Button>
              <Button
                size="lg"
                onClick={() => {
                  setAsking(false);
                  answers.answer([], left, true);
                }}
              >
                {t("faces.find.restSure", { n: n(left.length) })}
              </Button>
            </div>
          ) : (
            <Button size="lg" variant="ghost" onClick={() => (left.length > ASK_OVER ? setAsking(true) : answers.answer([], left))}>{t("faces.find.restNo", { n: n(left.length) })}</Button>
          )}
        </>
      ) : (
        <div className="one-done">
          <p>{t("faces.find.allSeen")}</p>
          {since.length ? (
            <Button
              size="lg"
              onClick={() => {
                setAll((x) => [...x, ...since]);
                box.current?.focus(); // this button goes; the keys go on
              }}
            >
              {t("faces.find.seeNew", { n: n(since.length) })}
            </Button>
          ) : null}
          <Button size="lg" variant={since.length ? "ghost" : undefined} onClick={onClose}>{t("faces.find.oneClose")}</Button>
        </div>
      )}
      <AnswerNote answers={answers} />
    </div>
  );
}
