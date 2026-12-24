import { useTranslation } from "react-i18next";
import type { SkippedWhy } from "../../lib/api";
import { shortName } from "./names";

/** Why some of the found photos were not added: 「2 張你確認過是小華」 (FACE-UI-105). */
export function WhyNot({ why, skipped, me }: { why?: SkippedWhy[]; skipped: number; me: string }) {
  const { t, i18n } = useTranslation();
  if (!why?.length) return skipped ? <span>{t("faces.find.savedSkipped", { n: skipped.toLocaleString(i18n.language) })}</span> : null;
  return why.map((w, i) => (
    <span key={i} className="tnum">
      {t([`faces.why.${w.reason}`, "faces.why.other"], { n: w.count.toLocaleString(i18n.language), name: w.name ? shortName(w.name) : t("faces.leftOut.someone"), me })}
    </span>
  ));
}
