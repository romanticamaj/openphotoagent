import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** Things one after another, joined as the language joins them: 「A、B和C」, "A, B, and C". */
export function Listed({ items }: { items: ReactNode[] }) {
  const { i18n } = useTranslation();
  const parts = new Intl.ListFormat(i18n.language, { type: "conjunction" }).formatToParts(items.map((_, i) => String(i)));
  return parts.map((p, i) => <Fragment key={i}>{p.type === "element" ? items[Number(p.value)] : p.value}</Fragment>);
}

export const listed = (names: string[], language: string) => new Intl.ListFormat(language, { type: "conjunction" }).format(names);
