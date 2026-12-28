// 「略過，全部放到其他」 answers for many photos at once: asked first wherever it is offered (ORG-UI-122).
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { Asked } from "../people/ConfirmNo";
import "../people/find-person.css"; // the small window's look

export function SkipRest({ n, busy, failed, onSkip, onClose }: { n: number; busy: boolean; failed: boolean; onSkip: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const reason = busy ? { code: "BUSY", message: t("common.working") } : null;
  return (
    <Asked label={t("review.skipRestTitle")} onClose={() => { if (!busy) onClose(); }}>
      <h2 className="section-heading">{t("review.skipRestTitle")}</h2>
      <p>{t("review.skipRestBody", { n })}</p>
      {failed && <p role="alert">{t("review.saveError")}</p>}
      <div className="one-acts">
        <Button variant="ghost" disabledReason={reason} onClick={onClose}>{t("organize.close")}</Button>
        <Button disabledReason={reason} onClick={onSkip}>{t("organize.skipAllToOther")}</Button>
      </div>
    </Asked>
  );
}
