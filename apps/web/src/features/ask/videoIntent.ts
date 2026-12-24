/** Parsed locally before a turn is sent to a provider. The only possible operation is a read. */
export type VideoRequest = { q: string; from?: string; to?: string };
export type VideoIntent = { query: VideoRequest } | { warning: "local" | "readOnly" | "long" };

const kind = /影片|短片|錄影檔?|錄像|视频|視頻|录像|录影档?|\b(?:videos?|clips?|movies?|footage)\b/iu;
const write = /刪|删|移動|移动|搬[到去移]|複製|复制|整理|分類|分类|重新命名|改名|丟棄|上傳|分享|寄給|剪輯|轉檔|匯出|下載|加入相簿|加到|\b(?:delete|trash|remove|move|rename|copy|send|post|upload|share|organize|sort|edit|export|download|tag)\b/iu;

/** Calendar dates are *file modification* dates. The UI displays an inclusive end day. */
export function videoIntent(message: string, local: boolean, today = new Date()): VideoIntent | null {
  const text = message.trim();
  if (!kind.test(text)) return null;
  if (!local) return { warning: "local" };
  if (write.test(text)) return { warning: "readOnly" };
  if (Array.from(text).length > 240) return { warning: "long" };
  let range: Pick<VideoRequest, "from" | "to"> = {};
  let q = text.replace(/[？?。！!]+$/u, "").trim();
  const marker = /去年|今年|前年|(?:19|20)\d\d\s*年|\b(?:from\s+|in\s+)?(?:last year|this year|(?:19|20)\d\d)\b(?![-_.])/giu;
  const years = q.match(marker);
  if (years?.length === 1) {
    const when = years[0];
    const year = Number(when.match(/\d{4}/)?.[0]) || today.getFullYear() -
      (/去年|last year/iu.test(when) ? 1 : when === "前年" ? 2 : 0);
    range = { from: year + "-01-01", to: year + "-12-31" };
    q = q.replace(when, " ");
  }
  q = q.replace(/^(?:請|请)?\s*(?:幫我|帮我|給我|給我看|我想看|我要)?\s*(?:找出|找找|找|搜尋|搜索|查詢|看看|顯示|列出)?\s*/u, "")
    .replace(/^(?:please\s+)?(?:find|search(?: for)?|show(?: me)?|list)\s+/iu, "")
    .replace(/(?:哪一秒|在哪一秒|出現在哪一秒|在哪個時間點)$/u, "")
    .replace(kind, " ").trim()
    .replace(/^(?:of|with|showing|about)\s+/iu, "")
    .replace(/^的\s*|\s*的$/gu, "").trim().replace(/\s+/gu, " ");
  if (Array.from(q).length > 200) return { warning: "long" };
  return { query: { q, ...range } };
}
