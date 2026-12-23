import { useQuery } from "@tanstack/react-query";
import { MOTION, useCountUp } from "../../lib/motion";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { AddToAlbum, FavoriteSelection } from "../albums/AlbumButtons";
import { CopyToFolderButton } from "../../components/CopyToFolder";
import { ShareSelection } from "../../components/ShareSelection";
import { AskSelection } from "../ask/AskSelection";
import { readOnlyDemo } from "../../lib/demo";
import { QuickSuggestions } from "../explore/QuickSuggestions";
import { TrashButton } from "../../components/TrashButton";
import type { FromPerson } from "../organize/fromPerson";
import { countOf, type Selection } from "./selection";

/** What chosen photos can do (VIEW-038): ★ and 加入相簿 at once, as on the search page (COL-015). */
export default function TimelineBatch({ sel, person, onClear }: { sel: Selection; /** whose photos these are */ person?: FromPerson; onClear: () => void }) {
  const { t, i18n } = useTranslation();
  // the library's size, from the timeline's own months (already loaded): what 「全選」 counts
  const buckets = useQuery({ queryKey: ["timeline", "buckets"], queryFn: api.buckets });
  const total = (buckets.data?.buckets ?? []).reduce((n, b) => n + b.count, 0);
  const n = countOf(sel, total);
  const rolled = useCountUp(n, MOTION.fast); // the count rolls to its new number (MOTION-007)
  const select = () =>
    sel.all
      ? api.createSelection({ query: { collapse_duplicates: false }, exclude: [...sel.ids] }) // every photo, as shown
      : api.createSelection({ asset_ids: [...sel.ids] });
  const put = async (albumId: string) => api.selectionAlbum((await select()).id, albumId);
  return (
    <div data-testid="timeline-batch" className="timeline-batch toolbar">
      <strong className="tnum">{t("batch.selected", { n: rolled.toLocaleString(i18n.language) })}</strong>
      {!readOnlyDemo() && <><FavoriteSelection put={put} /><AddToAlbum put={put} /></>}
      <AskSelection ids={sel.all ? null : [...sel.ids]} />
      <QuickSuggestions ids={sel.all ? null : [...sel.ids]} />
      {!readOnlyDemo() && <>
        <ShareSelection ids={sel.all ? null : [...sel.ids]} count={n} check={api.facesPresent} />
        <CopyToFolderButton select={select} person={person} />
        <TrashButton select={select} />
      </>}
      <button type="button" className="ml-auto text-sm underline" onClick={onClear}>
        {t("batch.clear")} <kbd className="text-xs text-[var(--text-muted)]">Esc</kbd>
      </button>
    </div>
  );
}
