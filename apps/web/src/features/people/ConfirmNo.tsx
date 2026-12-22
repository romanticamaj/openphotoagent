// What cannot be seen from where it was pressed is asked about first: 「不是」 about many photos at once or about the
// only one a person has (FACE-UI-076, FACE-UI-077), and an undo that takes a person away (FACE-UI-098).
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { listed } from "./Listed";
import { shortName } from "./names";

/** A small window over whatever it was asked from. Tab stays inside, Esc closes, and focus goes back. */
export function Asked({ label, alert, onClose, children }: { label: string; alert?: boolean; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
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
      role={alert ? "alertdialog" : "dialog"}
      aria-modal="true"
      aria-label={label}
      className="confirm-no"
      onKeyDown={(e) => {
        e.stopPropagation(); // the page and the viewer under it have keys of their own
        if (e.key === "Escape") return onClose();
        if (e.key !== "Tab") return;
        const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
        e.preventDefault();
        all[(all.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
      }}
    >
      <div>{children}</div>
    </div>
  );
}

export function ConfirmNo({ n, last, name, onAnswer }: { n: number; last: boolean; name: string | null; onAnswer: (yes: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const who = name ? shortName(name) : t("faces.thisPerson");
  const count = n.toLocaleString(i18n.language);
  const title = t(!last ? "faces.find.manyNo" : n > 1 ? "faces.find.allPhotos" : "faces.find.lastPhoto", { n: count, name: who });
  return (
    <Asked alert label={title} onClose={() => onAnswer(false)}>
      <h2 className="section-heading">{title}</h2>
      {last ? <p>{t("faces.find.lastPhotoBody", { name: who })}</p> : null}
      <div className="one-acts">
        <Button size="lg" variant="ghost" onClick={() => onAnswer(false)}>{t("faces.find.restNotYet")}</Button>
        <Button size="lg" onClick={() => onAnswer(true)}>{last ? t("faces.find.takeOut") : t("faces.find.restSure", { n: count })}</Button>
      </div>
    </Asked>
  );
}

/** `gone`: whose page the undo takes away; `into`: whose they become again. */
export function ConfirmUndo({ gone, into, onAnswer }: { gone: string[]; into: string | null; onAnswer: (yes: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const title = t("faces.undoSplit.title", { name: listed(gone.map(shortName), i18n.language) });
  return (
    <Asked alert label={title} onClose={() => onAnswer(false)}>
      <h2 className="section-heading">{title}</h2>
      <p>{into ? t("faces.undoSplit.body", { name: shortName(into) }) : t("faces.undoSplit.bodyPlain")}</p>
      <div className="one-acts">
        <Button size="lg" variant="ghost" onClick={() => onAnswer(false)}>{t("faces.find.restNotYet")}</Button>
        <Button size="lg" onClick={() => onAnswer(true)}>{t("faces.undoReview")}</Button>
      </div>
    </Asked>
  );
}
