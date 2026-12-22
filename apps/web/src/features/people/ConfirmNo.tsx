// 「不是」 about many photos at once, or about the only one a person has, is asked about first (FACE-UI-076, FACE-UI-077),
// wherever it was said: the selection, the viewer, one at a time or a key.
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { shortName } from "./names";

export function ConfirmNo({ n, last, name, onAnswer }: { n: number; last: boolean; name: string | null; onAnswer: (yes: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const who = name ? shortName(name) : t("faces.thisPerson");
  const count = n.toLocaleString(i18n.language);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    box.current?.querySelector("button")?.focus(); // the choice that changes nothing
    return () => {
      if (from?.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      ref={box}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-no-h"
      className="confirm-no"
      onKeyDown={(e) => {
        e.stopPropagation(); // the page and the viewer under it have keys of their own
        if (e.key === "Escape") return onAnswer(false);
        if (e.key !== "Tab") return;
        const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
        e.preventDefault();
        all[(all.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
      }}
    >
      <div>
        <h2 id="confirm-no-h" className="section-heading">{t(!last ? "faces.find.manyNo" : n > 1 ? "faces.find.allPhotos" : "faces.find.lastPhoto", { n: count, name: who })}</h2>
        {last ? <p>{t("faces.find.lastPhotoBody", { name: who })}</p> : null}
        <div className="one-acts">
          <Button size="lg" variant="ghost" onClick={() => onAnswer(false)}>{t("faces.find.restNotYet")}</Button>
          <Button size="lg" onClick={() => onAnswer(true)}>{last ? t("faces.find.takeOut") : t("faces.find.restSure", { n: count })}</Button>
        </div>
      </div>
    </div>
  );
}
