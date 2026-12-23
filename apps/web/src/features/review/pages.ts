import { api, type Review } from "../../lib/api";

const PAGE = 200;

/** The first `most` photos that wait in this category and are wanted, from the front of the queue. What was seen is
 * never remembered as a place in it: photos come back into it, by an undo here or in another window (REV-107). */
export async function waitingOf(jobId: string, category: string, wanted: (r: Review) => boolean, most: number): Promise<Review[]> {
  const out: Review[] = [];
  let after: string | null = null;
  for (;;) {
    const { items } = await api.reviewBatch(jobId, category, PAGE, after);
    out.push(...items.filter(wanted));
    if (out.length >= most || items.length < PAGE) return out.slice(0, most);
    after = items[items.length - 1].id;
  }
}
