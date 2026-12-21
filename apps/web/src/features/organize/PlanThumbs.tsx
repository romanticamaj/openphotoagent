// A few of the photos a plan row is about (UX audit 155): the folder names alone asked for trust, the pictures show
// what goes where. Decorative: the row already states its count in words. Thumbnails come from the same derived-image
// helper as every grid (never a file path); the box has a fixed size, so a slow or missing thumbnail moves nothing.
import { mediaUrl, type PlanAction } from "../../lib/api";

export const THUMBS_SHOWN = 6;
const SIZE = 36;

/** The first photos of these lists, each once; an action without a photo id (a video copy) has no thumbnail. */
export function sampleIds(lists: Iterable<PlanAction[]>, most = THUMBS_SHOWN): string[] {
  const ids = new Set<string>();
  for (const list of lists) {
    for (const a of list) {
      if (ids.size >= most) return [...ids];
      if (a.asset_id) ids.add(a.asset_id);
    }
  }
  return [...ids];
}

export function PlanThumbs({ ids }: { ids: string[] }) {
  if (!ids.length) return null;
  return (
    <span data-testid="plan-thumbs" className="org-thumbs" aria-hidden="true">
      {ids.map((id) => (
        <img key={id} src={mediaUrl(id, "t256")} alt="" loading="lazy" decoding="async" width={SIZE} height={SIZE}
          onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
      ))}
    </span>
  );
}
