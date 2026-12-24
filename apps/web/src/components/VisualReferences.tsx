import { useMutation } from "@tanstack/react-query";
import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StudioIcon } from "./StudioIcon";
import "./visual-references.css";

type Suggestions<T> = { status: "available" | "unused" | "unavailable"; items: T[] };
type Props<T> = {
  video?: boolean;
  /** the results already hold what looks alike: this asks for looser ones (VID-UI-034) */
  more?: boolean;
  request: () => Promise<Suggestions<T>>;
  itemId: (item: T) => string;
  exclude: Set<string>;
  children: (items: T[]) => ReactNode;
};

/** Only a click sends this query. Key by the complete request to discard late replies after a filter change. */
export function VisualReferences<T>({ request, video, more, itemId, exclude, children }: Props<T>) {
  const { t } = useTranslation();
  const id = useId();
  const lookup = useMutation({ mutationFn: request, retry: false, gcTime: 0 });
  const { data, isPending, isIdle, isError, isSuccess } = lookup;
  const unique = new Map<string, T>();
  if (data?.status === "available") {
    for (const row of data.items) if (!exclude.has(itemId(row))) unique.set(itemId(row), row);
  }
  const message = isPending ? "waiting" : isError ? "failed" : data?.status === "unused" ? "unused" :
    data?.status === "unavailable" ? "unavailable" : unique.size === 0 ? "empty" : null;
  return (
    <section className="visual-references" aria-label={t("visualReference.title")}>
      <button type="button" className="visual-trigger" aria-expanded={!isIdle} aria-controls={id} aria-disabled={isPending || undefined}
        onClick={() => { if (!isPending) { if (isSuccess) lookup.reset(); else lookup.mutate(); } }}>
        <StudioIcon name={isError ? "refresh" : isSuccess ? "x" : "spark"} size={16} />
        {t(isError ? "visualReference.retry" : isSuccess ? "visualReference.hide" : more ? "visualReference.more" : "visualReference.ask")}
      </button>
      <div id={id} hidden={isIdle}>
        {!isIdle && <>
          <h2>{t("visualReference.title")}</h2>
          <p>{t(video ? "visualReference.clipNote" : "visualReference.note")}</p>
          <div role="status" className={isPending ? "search-progress" : undefined} aria-busy={isPending}>
            {message && t(`visualReference.${message}`)}
          </div>
          {unique.size > 0 && children([...unique.values()])}
        </>}
      </div>
    </section>
  );
}
