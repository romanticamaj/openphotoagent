import { endpoint, platform } from "./platform";
import { demoRequest, readOnlyDemo } from "./demo";
import type { Edit } from "./editMath";
// Thin REST client for /api/v1 (replaced by the OpenAPI-generated ts-client in slice 9/10).
export type AnalysisStatus = {
  jobs: Array<{ job_id: string; folder: string; state: "queued" | "scanning" | "analysing"; done: number; total: number; failed: number }>;
  current: Array<{ asset_id: string; ch: string | null; rel: string }>;
  recent: Array<{ asset_id: string; ch: string | null; rel: string; caption: string | null; category: string | null; category_name: string | null }>;
};

export type FolderPreview = {
  photos: number;
  videos: number;
  others: number;
  bytes: number;
  truncated: boolean;
  subfolders: Array<{ name: string; photos: number; videos: number }>;
  samples: string[];
  taken_from: string | null;
  taken_to: string | null;
};

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) {
    super(`HTTP ${status}`);
  }
}

export type QuickReply = {
  items: Array<{ asset_id: string; category: string | null; uncertain: boolean; candidates: string[] }>;
  categories: Array<{ key: string; name: string }>;
};

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (readOnlyDemo() && !demoRequest(method, path, body)) throw new ApiError(403, { code: "DEMO_READ_ONLY" });
  const { url, headers } = await endpoint(`/api/v1${path}`);
  const form = body instanceof FormData; // the browser writes its own Content-Type, with the boundary
  const r = await fetch(url, {
    method,
    // only the app's own pages send this; a cross-site page cannot without a CORS preflight (MCP-APPR-002)
    headers: body === undefined || form ? { ...headers, "X-OPA-UI": "1" } : { ...headers, "X-OPA-UI": "1", "Content-Type": "application/json" },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  if (!r.ok) {
    const problem = await r.json().catch(() => null);
    // control plane: the session ended → sign in again and come back (02 §6.3)
    if (r.status === 401 && (problem as { code?: string } | null)?.code === "AUTH_REQUIRED" && platform().kind === "web") {
      const here = window.location.pathname + window.location.search;
      if (!window.location.pathname.startsWith("/login")) window.location.assign(`/login?next=${encodeURIComponent(here)}`);
    }
    throw new ApiError(r.status, problem);
  }
  // no content is a success too: 復原 (a 204) threw 「Unexpected end of JSON input」 (round 140, API-UI-001)
  if (r.status === 204) return undefined as T;
  return (await r.json()) as T;
}

export type McpToken = {
  id: string;
  number: number;
  name: string;
  client: string | null;
  scopes: string[];
  folders: Array<{ source: string; path: string }>;
  outputs?: Array<{ source: string; path: string }> | null;
  revoked: boolean;
  calls: number;
  images_returned: number;
  last_used_at: string | null;
};
export type McpSettings = { enabled: boolean; allow_apply_requests: boolean; faces_enabled: boolean; media_policy: string; exif_free_text: boolean };
export type McpClientProposal = {
  client: string; path: string; exists: boolean; before: unknown; after: { command: string; args: string[] };
  command_line: string | null; manual?: boolean; snippet?: string;
};
export type McpProposal = {
  id: string; created_at: string | null; name: string | null; grant: number | null; action: string;
  total: number; target: string; state: string; approval_id: string | null;
};
export type Approval = {
  id: string;
  plan_id: string;
  kind: "apply" | "undo";
  status: string;
  client: string | null;
  grant: { id: string; name: string; number: number } | null;
  requested_at: string;
  expires_at: string;
  note: string | null;
  counts: Record<string, number>;
};
export type FaceSettings = { enabled: boolean; prompt_dismissed: boolean; workspace_name: string; worker_purge_pending: boolean; space_id: number | null; /** photos looked at for faces so far; null while faces are off (FACE-BKL-003) */ progress?: { analysed: number; total: number } | null; model?: FaceModel };
/** what turns a face into numbers to compare (ADR-0085); PUT /faces/model downloads and switches by itself */
export type FaceModel = {
  id: string; name: string; license: string;
  choices: Array<{ id: string; name: string; installed: boolean; accepted: boolean; size_bytes: number; model_name?: string; source?: string; license_url?: string | null; /** computing every face again; null: nothing to go by */ estimate?: { photos: number; low_s: number; high_s: number } | null }>;
  /** bytes while downloading, faces while re-embedding */
  switching: { operation_id: string; phase: "downloading" | "reembedding"; done: number; total: number; paused: boolean } | null;
  /** the one before, which can come back at once until then */
  previous?: { id: string; until: string } | null;
};
export type PersonRow = { id: string; name: string | null; status: string; face_count: number; asset_count: number; cover?: { asset_id: string; ch: string | null; bbox?: number[] } | null };
export type FaceCandidate = { face_id: string; asset_id: string; ch: string | null; bbox: number[]; score: number; tier?: number; clear?: boolean; sure?: boolean; faint?: boolean; group: string | null };
/** one face of a photo given to 「找一個人」: `bbox` is 0..1 of the photo the right way up */
export type QueryFace = { index: number; bbox: number[]; quality_tier: number };
/** `person_id` beside a photo or a face: that person's faces and the one given, together */
export type FindBody = { query: string; index: number; face_ids?: string[]; person_id?: string } | { face_ids: string[]; person_id?: string } | { person_id: string };
/** `face_id`: the face of that photo which matched, the one to confirm (FACE-FIND-032) */
type FindHit = { asset_id: string; score: number; ch: string | null; face_id: string; bbox: number[]; taken_at: string | null };
export type FaceAt = { asset_id: string; ch: string | null; bbox: number[]; face_id?: string };
/** someone in the library this may be, best first; nobody has agreed yet */
export type LooksLike = { person_id: string; name: string | null; photos: number; /** null: whose the face asked with already is */ score: number | null; cover: FaceAt | null; faces: FaceAt[] };
/** what was searched with, and how alike each is to the closest of the others; `face_id` null: the photo given */
/** `with_most`: of the person most of them are of (FACE-FIND-048) */
type FindReference = { face_id: string | null; alike: number | null; with_most?: boolean };
/** one thing said or saved about a person, newest first */
export type PersonChange = { id: string; at: string; kind: "review" | "saved" | "merged" | "removed" | "split" | "same"; /** a split: who they were, and who some became */ from?: { id: string; name: string | null }; into?: { id: string; name: string | null }; /** who was split off belongs to them since: that merge is taken back first */ joined?: { id: string; name: string | null }; /** taking it back leaves someone with no faces: they go */ removes_person?: boolean; yes: number; no: number; assigned: number; undoable: boolean; undone?: boolean; /** a few of the faces it was about */ faces?: FaceAt[] };
/** FACES_DIFFER: the people the faces to save fall into; with a person, theirs are the first */
/** photos left out of someone's results: they are more like a person often beside them */
export type LeftOut = { person_id: string; name: string | null; photos: number; asset_ids?: string[]; /** the face of each that is more like them */ face_ids?: string[]; /** the person put them there by hand */ filed?: boolean };
/** why found faces are not added to someone; `reason` may be one this version does not know */
export type SkippedWhy = { reason: string; person_id: string | null; name: string | null; count: number };
type FoundBody = { name?: string; person_id?: string; face_ids: string[]; reference_face_ids: string[]; /** they were said to be one person, after FACES_DIFFER */ confirm_mixed?: boolean };
export type FaceGroup = { faces: number; cover: FaceAt };
/** why a photo has no face to search with (FACE-FIND-033) */
export type QueryReason = "no_face" | "too_small" | "unreadable" | "no_model" | "failed";
export type FaceSuggestion = { face_id: string; person_id: string; person: string | null; score: number | null; asset_id: string };
export type PurgeReport = { faces: number; embeddings: number; prototypes: number; persons: number; worker_pending: boolean };
export type TimelineAsset = { id: string; ch?: string | null; w: number | null; h: number | null; thumbhash: string | null; taken_at: string | null; flags: string[]; rot?: number; /** edited in the app (ADR-0057) */ ed?: Edit | null };
export type Label = {
  result_id: string;
  category: string | null;
  confidence: number | null;
  decision: string;
  source: string;
  model_fingerprint: string;
  caption: string | null;
  tags: string[] | null;
  tag_names?: Record<string, string>;
};
export type Album = { id: string; name: string; kind: "favorites" | "album"; count: number; cover: { asset_id: string; ch: string | null } | null };
export type AlbumDetail = { id: string; name: string; kind: "favorites" | "album"; photos: Array<{ asset_id: string; ch: string | null; taken_at: string | null; rot?: number }> };
export type AssetInfo = {
  /** turned in the app (ROT-001) */
  rotation?: number;
  /** ★ and the albums it is in (ADR-0041) */
  favorite?: boolean;
  albums?: Array<{ id: string; name: string }>;
  id: string;
  width: number | null;
  height: number | null;
  taken_at: string | null;
  date_source: string | null;
  size_bytes: number;
  exif: { camera_make?: string; camera_model?: string; lens?: string; iso?: number; exposure_s?: number; f_number?: number; focal_mm?: number; gps?: { lat: number; lon: number } };
  labels: Label[];
  human_label: { category: string; source: string } | null;
  locations?: Array<{ source_id: string; root_alias: string; rel_path: string; missing: boolean }>;
  people?: Array<{ id: string; name: string | null }>;
  people_faces?: Record<string, { bbox: number[]; ch: string | null }>;
  faces_state?: "off" | "folder_off" | "on";
  faces_found?: { total: number; small: number };
  unknown_faces?: Array<{ id?: string; bbox: number[]; small: boolean; ch?: string | null }>;
};
export type Variant = "t256" | "t512" | "p1024" | "p2048";

/** A photo's derived image. Desktop: straight from the local cache through the asset protocol, keyed by the
 *  content hash `ch` (10 §5.4); web: the API endpoint. */
const knownHash = new Map<string, string>(); // ids seen with their hash (e.g. dragged examples carry only the id)

/** Have the 2048 px preview made (VIEW-035): the worker writes it on first request; then mediaUrl finds it, on desktop
 * straight from the thumbnail cache. Resolves false when there is none (no worker, a video). */
export async function preparePreview(id: string): Promise<boolean> {
  const { url, headers } = await endpoint(`/api/v1/assets/${encodeURIComponent(id)}/media?variant=p2048`);
  try {
    const r = await fetch(url, { headers });
    return r.ok;
  } catch {
    return false;
  }
}

/** A photo's largest derived preview as a blob, for sharing (ADR-0050): 2048 px, or 1024 px when that is not made
 *  (a video, no worker). Derived images only: the API opens no original (invariant 1). */
export async function previewBlob(id: string): Promise<Blob> {
  for (const v of ["p2048", "p1024"] as const) {
    const { url, headers } = await endpoint(`/api/v1/assets/${encodeURIComponent(id)}/media?variant=${v}`);
    const r = await fetch(url, { headers }).catch(() => null);
    if (r?.ok) return r.blob();
  }
  throw new Error("THUMB_MISSING");
}

export function mediaUrl(id: string, variant: Variant, ch?: string | null): string {
  const p = platform();
  if (ch) knownHash.set(id, ch);
  else ch = knownHash.get(id);
  if (p.kind === "desktop" && ch && p.thumbsDir && p.assetUrl) {
    return p.assetUrl(`${p.thumbsDir}/${ch.slice(0, 2)}/${ch}.${variant}.webp`);
  }
  return `/api/v1/assets/${encodeURIComponent(id)}/media?variant=${variant}`;
}

export type Recommendation = {
  mode: "standard" | "fast" | "unsupported";
  hardware: { os: string; gpu: string | null; vram_gb: number | null; ram_gb: number };
  combo: {
    variants: string[]; packs: string[]; runtime?: string; download_bytes: number; download_minutes: number; estimated: boolean;
    installed?: string[]; in_progress?: string[]; blocked?: Array<{ variant: string; code: string }>;
  };
  per_1000_minutes: [number, number] | null;
  licenses: string[];
  requires_acceptance: boolean;
  warnings: Array<{ code: string; params: Record<string, unknown>; fixes: Array<{ type: string; url?: string; pack?: string }> }>;
};
export type VideoQuery = {
  q?: string; source_id?: string; from?: string; to?: string; visual?: boolean; offset: number; limit: number;
  date_basis?: "modified" | "created" | "best";
  suggest?: boolean;
};
export type VideoClip = {
  worker_id?: string; generation?: string; copy_ready?: boolean; play_ready?: boolean;
  id: string; source_id: string; root_alias: string; rel_path: string; name: string; size_bytes: number;
  modified_at: string; duration_ms: number | null; frames_ms: number[]; at_ms: number | null;
  created_at?: string | null;
  created_source?: "container" | "stream" | null;
  date_source?: "modified" | "created";
  match: "name" | "folder" | "date" | "visual" | "all" | "suggested";
  /** A matching frame. at_ms alone may only be the default cover. */
  matched_at_ms?: number | null;
  sample_target?: number;
  preview_issue?: "decoder_missing" | "decoder_unsupported" | "decode_timeout" | "decode_failed" | "cache_unavailable" | "partial" | null;
  visual_issue?: "model_unavailable" | "model_failed" | null;
};
export type VideoResults = {
  items: VideoClip[]; total: number; indexed: number; previewed: number; embedded: number;
  visual_status: "available" | "unavailable" | "unused";
  current_embedded?: number;
  suggested?: VideoClip[];
  suggestion_status?: "available" | "unavailable" | "unused";
};
export type VideoEstimate = {
  expected_files: number | null; estimated_seconds: number | null; ffmpeg: boolean; embedding: boolean;
  decoder_issue?: "decoder_missing" | "decoder_unsupported" | null;
  known_files?: number | null; skipped_files?: number;
};
export type VideosSkipped = { total: number; items: Array<{ rel: string; reason: "format" | "cloud" | "name" }> };
export type VideoSnapshot = { video_id: string; generation: string; at_ms: number; frame_hash: string; size_bytes: number };
export type VideoDraftRequest = {
  items: Array<Pick<VideoSnapshot, "video_id" | "generation" | "at_ms">>;
  target: { root_alias: string; sub_path: string };
  layout: "by-date" | "flat";
};
export type VideoDraftStatus = {
  status: "pending" | "running" | "paused" | "done" | "failed" | "cancelled";
  plan_id: string | null; error: string | null; done: number; total: number;
};
/** A copy the browser can play (ADR-0089). `url` opens that copy without headers: a <video> sends none. */
export type VideoPlayback = {
  status: "none" | "preparing" | "ready" | "failed";
  url: string | null; error: string | null; operation: Operation | null;
  estimate_s: number | null; duration_ms: number | null; mode?: "copy" | "convert" | null;
};
export async function videoFrame(id: string, at: number, signal: AbortSignal, snapshot?: VideoSnapshot): Promise<Blob> {
  const query = snapshot ? "?" + new URLSearchParams({ generation: snapshot.generation, frame_hash: snapshot.frame_hash }) : "";
  const { url, headers } = await endpoint(`/api/v1/videos/${encodeURIComponent(id)}/frames/${at}${query}`);
  const r = await fetch(url, { headers: { ...headers, "X-OPA-UI": "1" }, signal });
  if (!r.ok || r.headers.get("content-type")?.split(";")[0] !== "image/webp") throw new ApiError(r.status, null);
  return r.blob();
}

export type Operation = {
  id: string;
  type: string;
  status: string;
  subject: { id?: string; kind?: string; source_id?: string } | null;
  progress: { done?: number; total?: number; fraction?: number } | null;
  waiting_reason: string | null;
  worker_id?: string | null;
  error: { code: string; params?: Record<string, unknown>; fixes?: Array<{ id?: string; type: string; target?: string | null }> } | null;
};

export type SearchBody = {
  q?: string | null;
  plan?: boolean;
  soft_only?: boolean;
  filters?: { tags_all?: string[]; tags_any?: string[]; taken_from?: string; taken_to?: string; category?: string; persons_any?: string[]; persons_all?: string[]; month_day?: string; /** where it was taken, by name (ADR-0095) */ place?: string };
  /** a place in the words is only a word */
  place_as_words?: boolean;
  limit?: number;
  cursor?: string | null;
  facets?: string[];
  lang?: string;
  /** false: every copy counts (05 §2.1); search folds near-duplicates by default */
  collapse_duplicates?: boolean;
};
/** 「可能相關」 (ADR-0047): found by vectors only, unlike the photos the words found; never counted */
export type PossibleHit = { asset_id: string; ch?: string | null; caption: string | null; taken_at: string | null; matched_by: string[] };
export type SearchHit = { asset_id: string; ch?: string | null; rot?: number; ed?: Edit | null; score: number; matched_by: string[]; category: string | null; tags: string[]; caption: string | null; taken_at: string | null; /** copies folded into this one (05 §2.1) */ duplicates?: number };
export type VisualRequest = { q: string; filters: NonNullable<SearchBody["filters"]>; collapse_duplicates: boolean };
export type VisualResponse = { possible: PossibleHit[]; reason: "ok" | "no_match" | "not_visual" | "unavailable" };
export type Planner = {
  source: string;
  confidence: number;
  explain: string[];
  text: string;
  filters: { taken_at?: { from: string; to: string }; tags_any?: string[]; [k: string]: unknown };
  unapplied: string[];
  /** words that may be places where the library has photos; not applied (ADR-0095) */
  place_offers?: string[];
  /** 「不在台北」: a place to leave out, which search cannot do yet */
  place_not?: string;
};
export type SearchResult = {
  items: SearchHit[];
  facets: Record<string, Record<string, number>>;
  tag_names?: Record<string, string>;
  next_cursor: string | null;
  total: number;
  total_capped?: boolean;
  /** near misses, shown apart: outside `total`, facets and selections (ADR-0027) */
  related?: { asset_id: string; ch: string | null; caption: string | null }[];
  relaxed?: string[];
  /** no word was shown: the phrase's caption meaning answered (SRCH-CNC-016) */
  meaning_only?: boolean;
  /** expressions that rank without filtering, and how many photos show them (SRCH-CNC-007) */
  soft?: { word: string; key: string; shown: number; implied_by?: string }[];
  /** weak look-alikes, last: how many and from where (ADR-0040) */
  weak?: number;
  weak_from?: number | null;
  /** 「可能相關」 (ADR-0047): vector-only and unlike the confirmed hits; not counted */
  possible_total?: number;
  /** near-duplicates folded into their group's photo, when browsing (SRCH-DUP-010) */
  collapsed?: number;
  possible?: PossibleHit[];
  /** nothing found: words inside the query that find photos (SRCH-SUG-001) */
  suggest?: { q: string; n: number }[];
  /** a query of marks alone (「##」): the page asks for words (SRCH-TOK-047) */
  no_words?: boolean;
  /** the library's today, for memory titles (SRCH-UI-064) */
  today?: string;
  degraded: string[];
  /** the photos of a place: by position, by folder or caption, and how many have no position (ADR-0095) */
  place?: { name: string; label: string; by_position: number; by_words: number; unknown: number; /** the query has other words, which the photos without a position were not asked */ words_too?: boolean } | null;
  /** a well-known place the library has no photo of: the words were searched */
  place_none?: string | null;
  planner?: Planner;
};

export type HubSearch = {
  online: true;
  query: string;
  task: "all" | "vision" | "classify" | "retrieve" | "video" | "video_qa";
  sort: "recommended" | "newest" | "downloads";
};
export type HubEntry = {
  repo: string;
  created: string | null;
  pipeline: string | null;
  formats: string[];
  license: string | null;
  gated: boolean;
  custom_code: boolean;
  downloads: number | null;
  likes: number | null;
  local_model: string | null;
  priority: "catalog" | "documented" | "review";
};
export type ModelMode = "auto" | "cpu";
export type ModelSelection = {
  revision: string;
  checking: boolean;
  busy: boolean;
  issue: string | null;
  request: { id: string; status: "pending" | "selected" | "failed"; code: string | null; variant: string; mode: ModelMode } | null;
};
export type VariantView = {
  id: string;
  key: string;
  runtime: string;
  pin_state?: "pinned" | "unpinned";
  trust_remote_code?: boolean;
  size_bytes: number;
  size_estimated: boolean;
  vram_gb: { weights?: number; mmproj?: number; runtime_overhead?: number };
  ram_gb: number | null;
  compat: { level: string; reasons: Array<{ code: string; params?: Record<string, unknown> }>; vram?: { need_gb?: number | null } | null; prep?: { code: string }[] };
  installation: { id: string; status: string } | null;
  verification?: "unknown" | "checking" | "verified" | "corrupt";
  assignment?: { tasks: string[]; mode: ModelMode; device: string | null } | null;
  selection_modes?: ModelMode[];
  perf: { basis: string; prior: { items_per_s?: Record<string, [number, number]> } | null };
};
export type LibrarySource = { id: string; root_alias: string; sub_path: string; photos: number; analysed: number; tree_photos?: number; tree_analysed?: number };
export type ModelView = {
  id: string;
  display_name: string;
  kind: string;
  capabilities: string[];
  license: { spdx: string; requires_acceptance?: boolean };
  best_variant: string | null;
  variants: VariantView[];
};
export type Preflight = {
  ready: boolean;
  blockers: Array<{ code: string; params: Record<string, unknown>; fixes?: Array<{ id?: string; type: string }> }>;
  warnings: unknown[];
  models?: Array<{ role: string; key: string; compat: VariantView["compat"] }>;
  revalidate_on?: string[];
};

export type Root = { worker_id: string; alias: string; mode: "ro" | "rw" };
export type Job = {
  id: string;
  status: string;
  plan_id: string | null;
  params?: Record<string, unknown>;
  waiting_reason?: string | null;
  source_status?: string | null;
  reviews_pending?: number;
  /** what it is waited for right now: its scan, then its analysis (ORG-054) */
  operation?: Operation | null;
};
export type PlanAction = { id: string; asset_id: string | null; video?: VideoSnapshot; action: string; src_alias?: string; src_rel: string; dst_alias: string; dst_rel: string; status: string; conflict: string; error?: string | null;
  /** where the date in its path came from; `mtime`: the photo has none of its own */
  date_source?: string | null;
  /** a clean-up: the copy that stays for this one (TRASH-024) */
  payload?: { keep?: { alias: string; rel: string } } | null };
export type OutputSpaceRow = {
  root: string;
  required_bytes: number;
  shared_required_bytes?: number;
  queued_bytes: number;
  free_bytes: number | null;
  insufficient: boolean;
};
export type Plan = {
  /** the plan that took care of what this one left (ORG-058) */
  retried?: { plan_id: string; status: string };
  /** how many of its files can be tried again (ORG-058) */
  retryable?: number;
  /** a draft sorted by content: what decided it, and how many photos nobody has answered for (ORG-UI-103/104) */
  thresholds?: Thresholds & { from: "chosen" | "settings" | "default" };
  /** while it is carried out and a worker has it: what 暫停 and 繼續 act on */
  run?: { operation_id: string; status: string; /** why it stopped by itself: a full or unplugged drive (OUT-EXE-039) */ reason?: string };
  reviews_pending?: number;
  output_space?: OutputSpaceRow[];
  undo_progress?: {
    state: "running" | "blocked" | "complete";
    restored: number;
    total: number;
    conflicts: number;
    can_retry: boolean;
    blocker: string | null;
  };
  id: string;
  job_id: string;
  status: string;
  origin?: "mcp" | "assistant" | "video";
  read_only_moves?: number;
  approval_blocker?: "TOKEN_REVOKED" | "PLAN_STALE" | "APPROVAL_REQUIRED";
  /** 捨棄計畫 (ORG-018): a draft closed without output */
  discarded?: boolean;
  /** a local video copy: where it goes, to ask for what is left again */
  video_copy?: Pick<VideoDraftRequest, "target" | "layout">;
  summary: { copy: number; folders: number; total: number; same?: number; move?: number; trash?: number; kind?: string; /** in 「其他」 because nobody settled what they are (COL-034) */ unsure?: number };
  outcome: { done: number; renamed: number; same_skipped: number; skipped: number; failed: number } | null;
  actions?: PlanAction[];
};
export type PreviewItem = { asset_id: string; ch?: string | null; rel: string; category_key: string; /** the model's guess, also while the photo would go to 「其他」 */ suggested?: string | null; decision: string; confidence: number; source: string; dst_rel: string };
export type Thresholds = { accept: number; review: number };
export type Preview = {
  /** the library's own: where the sliders start */
  thresholds?: Thresholds;
  progress?: { done: number; total: number; elapsed_s: number };
  id: string;
  status: "running" | "ready";
  items: PreviewItem[];
  estimate: { total: number; distribution: Record<string, number>; time: { p50_s: number } } | null;
};
export type Category = { key: string; name: string; description: string; examples?: string[] };
export type Review = {
  id: string;
  asset_id: string;
  ch?: string | null;
  job_id: string;
  status: string;
  reason?: string | null;
  suggested: { category: string; confidence: number; candidates: Array<string | { id?: string; key?: string }> };
  final: { category: string } | null;
};

export type DuplicateMember = {
  root_alias?: string; width?: number | null; height?: number | null; size_bytes?: number; asset_id: string; ch?: string | null; rel_path?: string | null; source_id?: string;
  /** a near copy: every file it is in, the ones a clean-up would move (SRCH-DUP-016) */
  locations?: Array<{ root_alias: string; rel_path: string }>;
  /** the others of the group it is itself a near copy of: only those are extra when it stays (SRCH-DUP-025) */
  near?: string[];
  /** an earlier clean-up kept it for a copy that is in the trash now: it stays (SRCH-DUP-026) */
  held?: boolean };
export type DuplicateGroup = {
  group_id: string;
  reason: "hash" | "near";
  members: DuplicateMember[];
  representative: { asset_id: string };
  reclaimable_bytes: number;
};

export type Capabilities = {
  deployment: string;
  single_user: boolean;
  login?: { password: boolean; oidc: boolean };
  features: Record<string, boolean>;
};
export type Me = { id: string; email: string; roles: Record<string, string>; csrf: string };
export type Workspace = { id: string; name: string };

export type AssistantSettings = {
  cloud_people?: boolean;
  provider: "local" | "openai_compat";
  endpoint_url: string | null;
  media_policy: string;
  retention_days: number;
  local_capable: boolean;
  advice: "external_or_slow_local" | null;
  loop_enabled: boolean;
};
export type AskSuggestion = { kind: string; text: string };

export type CaptionIndexState = {
  active: { id: number; model_key: string; count: number; missing?: number } | null;
  building: { id: number; model_key: string; done: number; total: number; ready: boolean; operation_id: string | null } | null;
};

/** The vector paths that could not answer; empty when search ran in full (05 §2.6). */
export const isDegraded = (r?: { degraded: string[] }) => (r?.degraded.length ?? 0) > 0;

export const api = {
  captionIndex: () => req<CaptionIndexState>("GET", "/search/caption-index"),
  buildCaptionIndex: (model_key: string) => req<unknown>("POST", "/search/caption-index", { model_key }),
  switchCaptionIndex: () => req<CaptionIndexState>("POST", "/search/caption-index/switch"),
  topupCaptionIndex: () => req<{ queued: number }>("POST", "/search/caption-index/topup"),
  assistantSettings: () => req<AssistantSettings>("GET", "/assistant-settings"),
  putAssistantSettings: (patch: Partial<AssistantSettings>) => req<AssistantSettings>("PATCH", "/assistant-settings", patch),
  askSuggestions: (photoId?: string) =>
    req<{ suggestions: AskSuggestion[] }>("GET", `/ask/suggestions${photoId ? `?photo_id=${encodeURIComponent(photoId)}` : ""}`),
  cancelAsk: (turnId: string) => req<unknown>("POST", `/ask/turns/${encodeURIComponent(turnId)}/cancel`),
  faceSettings: () => req<FaceSettings>("GET", "/faces/settings"),
  chooseFaceModel: (model_id: string, accept_license: boolean) => req<{ operation_id: string | null }>("PUT", "/faces/model", { model_id, accept_license }),
  enableFaces: (sources: string[] | null = null) => req<FaceSettings>("POST", "/faces/enable", { consent: true, consent_text_version: "faces-v1", sources }),
  dismissFacePrompt: () => req<FaceSettings>("POST", "/faces/prompt/dismiss"),
  disableFaces: (del: boolean, confirm: string) => req<{ purged: PurgeReport | null }>("POST", "/faces/disable", { delete: del, confirm }),
  people: () => req<{ people: PersonRow[]; others: number; merge_suggestions?: Array<{ a: string; b: string; score: number }> }>("GET", "/people"),
  person: (pid: string) =>
    req<PersonRow & { faces: Array<{ id: string; asset_id: string; ch: string | null; state: string; tier: number; bbox: number[] }> }>(
      "GET",
      `/people/${encodeURIComponent(pid)}`,
    ),
  basemap: () => req<{ region: string; available: boolean; bytes: number; operation_id: string | null }>("GET", "/map/basemap"),
  downloadBasemap: () => req<{ operation_id: string }>("POST", "/map/basemap/download", {}),
  nameFace: (fid: string, name: string) =>
    req<{ person_id: string; name: string }>("POST", `/faces/${encodeURIComponent(fid)}/name`, { name }),
  /** 「找一個人」 (07 §2.5): the photo's faces, kept by the API in memory for 10 minutes and never stored */
  faceQueryImage: (file: File) => {
    const form = new FormData();
    form.append("file", file, "photo"); // its name stays here: nothing needs it
    return req<{ handle: string; faces: QueryFace[]; reason?: QueryReason; found?: number }>("POST", "/faces/query-image", form);
  },
  findFaces: (body: FindBody) => req<{ sure: FindHit[]; maybe: FindHit[]; left_out?: LeftOut[]; references?: FindReference[]; looks_like?: LooksLike[] }>("POST", "/faces/find", body),
  /** 「存成人物」: every certain face of a search, for a new person or one already here (FACE-FIND-039) */
  saveFound: (body: FoundBody) =>
    req<{ person_id: string; assigned: number; skipped: number; skipped_why?: SkippedWhy[]; undo_token: string }>("POST", "/people/from-find", body),
  /** the same counts, and nothing saved: what the button may promise (FACE-UI-105) */
  previewFound: (body: FoundBody) => req<{ assigned: number; skipped: number; skipped_why?: SkippedWhy[] }>("POST", "/people/from-find/preview", body),
  undoSaveFound: (token: string) => req<{ restored: number }>("POST", `/people/from-find/${encodeURIComponent(token)}/undo`, {}),
  personHistory: (id: string) => req<{ items: PersonChange[] }>("GET", `/people/${encodeURIComponent(id)}/history`),
  undoPersonChange: (id: string, item: string) => req<{ restored: number }>("POST", `/people/${encodeURIComponent(id)}/history/${encodeURIComponent(item)}/undo`, {}),
  /** two people grouped as one, if it looks like that */
  splitSuggestion: (id: string, force = false) => req<{ groups: Array<{ face_ids: string[]; photos?: number; cover: FaceAt; faces: FaceAt[] }> } | null>("GET", `/people/${encodeURIComponent(id)}/split-suggestion${force ? "?force=true" : ""}`),
  /** `suggested`: the groups of splitSuggestion as they came; changed by hand, they are the person's own word */
  splitPerson: (id: string, face_ids: string[], suggested: boolean) => req<{ person_id: string }>("POST", `/people/${encodeURIComponent(id)}/split`, { face_ids, suggested }),
  dismissSplit: (id: string) => req<unknown>("POST", `/people/${encodeURIComponent(id)}/split-suggestion/dismiss`, {}),
  /** people whose name has these words in it */
  peopleNamed: (q: string) => req<{ people: PersonRow[] }>("GET", `/people?q=${encodeURIComponent(q)}`),
  /** `id`: the change to take back; without one, the newest. 404 when it was taken back already */
  undoReview: (pid: string, id?: string) => req<{ restored: number }>("POST", `/people/${encodeURIComponent(pid)}/review/undo`, id ? { id } : {}),
  mergePeople: (from: string, into: string) => req<{ undo_token: string; moved: number }>("POST", `/people/${encodeURIComponent(from)}/merge`, { into }),
  dismissMerge: (a: string, b: string) => req<unknown>("POST", "/people/merge-suggestions/dismiss", { a, b }),
  namePerson: (id: string, name: string) => req<unknown>("POST", `/people/${encodeURIComponent(id)}/name`, { name }),
  personCandidates: (id: string) => req<{ items: FaceCandidate[]; references: number }>("GET", `/people/${encodeURIComponent(id)}/candidates`),
  reviewPerson: (id: string, body: { yes: string[]; no: string[] }) =>
    req<{ id?: string; confirmed: number; rejected: number }>("POST", `/people/${encodeURIComponent(id)}/review`, body),
  faceReview: () => req<FaceSuggestion[]>("GET", "/faces/review"),
  confirmFace: (faceId: string, personId: string) => req<unknown>("POST", `/faces/${encodeURIComponent(faceId)}/confirm`, { person_id: personId }),
  rejectFace: (faceId: string, personId: string) => req<unknown>("POST", `/faces/${encodeURIComponent(faceId)}/reject`, { person_id: personId }),
  mcpTokens: () => req<McpToken[]>("GET", "/mcp/tokens"),
  revokeMcpToken: (id: string) => req<{ revoked: boolean }>("DELETE", `/mcp/tokens/${encodeURIComponent(id)}`),
  mcpSettings: () => req<McpSettings>("GET", "/mcp/settings"),
  putMcpSettings: (patch: Record<string, unknown>) => req<McpSettings>("PUT", "/mcp/settings", patch),
  connectMcpClient: (client: string, scopes: string[], folders: McpToken["folders"] = [], outputs?: McpToken["folders"]) =>
    req<McpToken & { credential: { store: string; warning: string | null } }>("POST", `/mcp/clients/${client}/connect`, { scopes, folders, outputs }),
  mcpClientProposal: (client: string, id: string) =>
    req<McpClientProposal>("GET", `/mcp/clients/${client}/proposal?connection_id=${encodeURIComponent(id)}`),
  installMcpClient: (client: string, id: string) =>
    req<{ path: string; backup: string | null }>("POST", `/mcp/clients/${client}/install?connection_id=${encodeURIComponent(id)}`),
  mcpProposals: () => req<McpProposal[]>("GET", "/mcp/proposals"),
  approvals: (status = "pending") => req<Approval[]>("GET", `/approvals?status=${status}`),
  approval: (id: string) => req<Approval>("GET", `/approvals/${encodeURIComponent(id)}`),
  decideApproval: (id: string, body: { decision: string; move_confirmed: boolean; confirm_text: string | null }) =>
    req<{ status: string; job_id?: string }>("POST", `/approvals/${encodeURIComponent(id)}/decision`, body),
  capabilities: () => req<Capabilities>("GET", "/capabilities"),
  login: (email: string, password: string) => req<{ ok: boolean; csrf: string }>("POST", "/auth/login", { email, password }),
  logout: () => req<{ ok: boolean }>("POST", "/auth/logout"),
  me: () => req<Me>("GET", "/auth/me"),
  workspaces: () => req<Workspace[]>("GET", "/workspaces"),
  roots: () => req<Root[]>("GET", "/roots"),
  browse: (root: string, path: string) =>
    req<{ dirs: string[] }>("GET", `/fs/browse?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  folderPreview: (root: string, path: string) =>
    req<FolderPreview>("GET", `/fs/preview?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  folderThumb: (root: string, path: string) =>
    req<{ thumbnail_b64: string }>("GET", `/fs/thumb?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  memoryEvents: (lang: string) =>
    req<{ today?: string; events: Array<{ day: string; last?: string | null; key: string | null; name: string | null; count: number; photos: Array<{ asset_id: string; ch: string | null; rot?: number; taken_at?: string | null }> }> }>("GET", `/memories/events?lang=${encodeURIComponent(lang)}`),
  /** which chosen photos have a face, only when faces are on; never who (FACE-SHR-001) */
  facesPresent: (ids: string[]) => req<{ enabled: boolean; with_faces?: string[] }>("POST", "/faces/present", { asset_ids: ids.slice(0, 200) }),
  /** 隱藏這個回憶 / 少一點「X」 (MEM-041) */
  memoryFeedback: (kind: "hide" | "fewer", ref: string) => req<{ id: string; kind: string; ref: string }>("POST", "/memories/feedback", { kind, ref }),
  memoryFeedbackList: () => req<{ today?: string; items: Array<{ id: string; kind: string; ref: string; name?: string | null; at: string | null }> }>("GET", `/memories/feedback?lang=${encodeURIComponent(document.documentElement.lang || "zh-TW")}`),
  memoryFeedbackRemove: (id: string) => req<void>("DELETE", `/memories/feedback/${encodeURIComponent(id)}`),
  memoryThemes: (lang: string) =>
    req<{ today?: string; themes: Array<{ year: number; key: string; name: string; count: number; photos: Array<{ asset_id: string; ch: string | null; taken_at: string | null; rot?: number }> }> }>("GET", `/memories/themes?lang=${encodeURIComponent(lang)}`),
  onThisDay: () => req<{ today: string; scope?: "days" | "month"; groups: Array<{ year: number; years_ago: number; total?: number; photos: Array<{ asset_id: string; ch: string | null; taken_at: string | null; rot?: number }> }> }>("GET", "/memories/on-this-day"),
  albums: () => req<{ albums: Album[] }>("GET", "/albums"),
  album: (id: string) => req<AlbumDetail>("GET", `/albums/${encodeURIComponent(id)}`),
  createAlbum: (name: string) => req<{ id: string; name: string }>("POST", "/albums", { name }),
  renameAlbum: (id: string, name: string) => req<{ id: string; name: string }>("PATCH", `/albums/${encodeURIComponent(id)}`, { name }),
  deleteAlbum: (id: string) => req<unknown>("DELETE", `/albums/${encodeURIComponent(id)}`),
  addToAlbum: (id: string, asset_ids: string[]) => req<{ count: number }>("POST", `/albums/${encodeURIComponent(id)}/photos`, { asset_ids }),
  /** several out at once: undoing a batch add (COL-017) */
  removeManyFromAlbum: (id: string, asset_ids: string[]) => req<{ count: number }>("POST", `/albums/${encodeURIComponent(id)}/photos/remove`, { asset_ids }),
  removeFromAlbum: (id: string, assetId: string) => req<{ count: number }>("DELETE", `/albums/${encodeURIComponent(id)}/photos/${encodeURIComponent(assetId)}`),
  setRotation: (assetId: string, degrees: number) => req<{ rotation: number }>("PUT", `/assets/${encodeURIComponent(assetId)}/rotation`, { degrees }),
  /** an edit kept in the library, never written to the file (ADR-0057) */
  setEdit: (assetId: string, edit: Edit) => req<{ edit: Edit }>("PUT", `/assets/${encodeURIComponent(assetId)}/edit`, edit),
  revertEdit: (assetId: string) => req<{ edit: null }>("DELETE", `/assets/${encodeURIComponent(assetId)}/edit`),
  setFavorite: (assetId: string, on: boolean) => req<{ favorite: boolean }>(on ? "PUT" : "DELETE", `/assets/${encodeURIComponent(assetId)}/favorite`),
  analysisStatus: (lang: string) => req<AnalysisStatus>("GET", `/analysis/status?lang=${encodeURIComponent(lang)}`),
  analyzeSource: (id: string) => req<{ job_id: string }>("POST", `/sources/${encodeURIComponent(id)}/analyze`),
  createSource: (root_alias: string, sub_path: string) => req<{ id: string }>("POST", "/sources", { root_alias, sub_path }),
  createJob: (source_id: string, preset: string, target: { root_alias: string; sub_path: string }, extra: Record<string, unknown> = {}) =>
    req<Job>("POST", "/jobs", { kind: "organize", source_id, preset, target, ...extra }),
  cancelJob: (id: string) => req<Job>("POST", `/jobs/${id}/cancel`),
  reapply: (id: string, thresholds: Record<string, number>) => req<{ plan_id: string }>("POST", `/jobs/${id}/reapply`, { thresholds }),
  createPreview: (source_id: string, preset: string, categories?: Category[]) =>
    req<{ id: string }>("POST", "/previews", { source_id, preset, categories, k: 10 }),
  preview: (id: string) => req<Preview>("GET", `/previews/${id}`),
  rerender: (id: string, thresholds: Thresholds) => req<{ items: PreviewItem[] }>("POST", `/previews/${id}/rerender`, { thresholds }),
  reviewCount: async () => (await req<{ count: number }>("GET", "/reviews?limit=0")).count,
  reviews: (job: string, status = "pending") => req<{ count: number; items: Review[] }>("GET", `/reviews?job_id=${job}&status=${status}`),
  /** how many wait for each suggested category (REV-094) */
  reviewGroups: (job: string) => req<{ count: number; groups?: Array<{ category: string; count: number }> }>("GET", `/reviews?${job ? `job_id=${job}&` : ""}groups=true&limit=1`),
  reviewBatch: (job: string, category: string, limit: number, after: string | null) => req<{ count: number; items: Review[] }>("GET", `/reviews?${job ? `job_id=${job}&` : ""}category=${encodeURIComponent(category)}&limit=${limit}${after ? `&after=${after}` : ""}`),
  confirmReviews: (category: string, review_ids: string[]) => req<{ confirmed: string[] }>("POST", "/reviews/confirm", { category, review_ids }),
  waitingReviews: (review_ids: string[]) => req<{ waiting: string[] }>("POST", "/reviews/waiting", { review_ids }),
  reopenReviews: (review_ids: string[]) => req<{ reopened: string[] }>("POST", "/reviews/reopen", { review_ids }),
  actReview: (id: string, action: "accept" | "correct" | "skip" | "undo", category?: string) => req<unknown>("POST", `/reviews/${id}`, { action, category }),
  skipRest: (job: string) => req<unknown>("POST", `/jobs/${job}/reviews/skip-rest`),
  job: (id: string) => req<Job>("GET", `/jobs/${id}`),
  plan: (id: string) => req<Plan>("GET", `/output-plans/${id}`),
  /** 捨棄計畫 (ORG-018): closed without output; files untouched */
  discardPlan: (id: string) => req<{ id: string; discarded: boolean }>("POST", `/output-plans/${id}/discard`),
  approve: (id: string, body: { move_confirmed?: boolean; confirm_text?: string } = {}) => req<Plan>("POST", `/output-plans/${id}/approve`, body),
  /** what a plan could not organise, as a new plan to approve (ORG-058) */
  retryPlan: (id: string) => req<{ plan_id: string; job_id: string; count: number }>("POST", `/output-plans/${encodeURIComponent(id)}/retry`),
  undo: (id: string) => req<Plan>("POST", `/output-plans/${id}/undo`),
  retryUndo: (id: string) => req<Plan>("POST", `/output-plans/${encodeURIComponent(id)}/undo/retry`, {}),
  duplicates: () => req<{ groups: DuplicateGroup[] }>("GET", "/duplicates"),
  /** a photo's near-duplicate group, its kept photo first (SRCH-DUP-011) */
  assetDuplicates: (id: string) =>
    req<{ photos: Array<{ asset_id: string; ch: string | null; rot?: number; taken_at?: string | null }> }>("GET", `/assets/${encodeURIComponent(id)}/duplicates`),
  /** `keep`: the copy that stays, for the groups where it is not the representative (SRCH-DUP-015) */
  cleanupPlan: (group_ids: string[], keep: Record<string, string> = {}) => req<{ plan_id: string; trash: number }>("POST", "/duplicates/cleanup-plan", { group_ids, keep }),
  recommendation: (worker_id: string) => req<Recommendation>("GET", `/onboarding/recommendation?worker_id=${encodeURIComponent(worker_id)}`),
  removeInstallation: (worker_id: string, id: string) =>
    req<{ operation_id: string; freed_bytes: number }>("DELETE", `/workers/${encodeURIComponent(worker_id)}/installations/${encodeURIComponent(id)}`),
  installCombo: (worker_id: string, variants: string[]) =>
    req<{
      operations: string[]; blocked: Array<{ variant: string; code: string }>; order?: string[];
      installed?: string[]; in_progress?: string[];
    }>("POST", "/onboarding/install", { worker_id, variants }),
  operations: (params = "status=all") => req<Operation[]>("GET", `/operations?${params}`),
  preflight: (action: string, params: Record<string, unknown> = {}) =>
    req<{ blockers: Array<{ code: string; params: Record<string, unknown> }>; warnings: unknown[] }>("POST", "/preflight", { action, params }),
  sources: () => req<LibrarySource[]>("GET", "/sources"),
  videos: (options: VideoQuery) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    return req<VideoResults>("GET", `/videos?${params}`);
  },
  videoEstimate: (id: string) => req<VideoEstimate>("GET", `/sources/${encodeURIComponent(id)}/videos/estimate`),
  videosSkipped: (id: string) => req<VideosSkipped>("GET", `/sources/${encodeURIComponent(id)}/videos/skipped`),
  videoPlayback: (id: string) => req<VideoPlayback>("GET", `/videos/${encodeURIComponent(id)}/playback`),
  playVideo: (id: string) => req<VideoPlayback>("POST", `/videos/${encodeURIComponent(id)}/playback`),
  prepareVideoCopy: (body: VideoDraftRequest) => req<{ operation_id: string }>("POST", "/videos/copy-drafts", body),
  videoCopyStatus: (id: string) => req<VideoDraftStatus>("GET", `/videos/copy-drafts/${encodeURIComponent(id)}`),
  indexVideos: (id: string) => req<{ operation_id: string; task_id: string }>("POST", `/sources/${encodeURIComponent(id)}/videos/index`),
  scanSource: (id: string) => req<{ task_id: string }>("POST", `/sources/${encodeURIComponent(id)}/scan`),
  scanPreview: (source: string, task: string) =>
    req<{ status: "running" | "error" | "done"; photo_count: number; video_count: number; assets: Array<{ id: string; ch: string | null }> }>(
      "GET", `/sources/${encodeURIComponent(source)}/scan-preview?task_id=${encodeURIComponent(task)}`,
    ),
  search: (body: SearchBody) => req<SearchResult>("POST", "/search", body),
  visualSuggestions: (body: VisualRequest) => req<VisualResponse>("POST", "/search/visual-suggestions", body),
  searchIndex: () => req<{ searchable: number; total: number }>("GET", "/search-index"),
  createSelection: (body: { query?: Partial<SearchBody> & { collapse_duplicates?: boolean }; asset_ids?: string[]; exclude?: string[] }) => req<{ id: string; count: number }>("POST", "/selections", body),
  /** 移到垃圾桶 (TRASH-011): a draft plan to approve; nothing moves until then */
  selectionTrash: (id: string) => req<{ plan_id: string; job_id: string; trash: number }>("POST", `/selections/${id}/trash`),
  /** a selection into an album or 收藏 at once (COL-014) */
  selectionAlbum: (id: string, albumId: string) => req<{ id: string; count: number; added: string[] }>("POST", `/selections/${id}/album`, { album_id: albumId }),
  selectionLabels: (id: string, body: { category?: string; tags?: string[] }) => req<{ updated: number }>("POST", `/selections/${id}/labels`, body),
  quickAvailable: () => req<{ available: boolean }>("GET", "/quick-suggestions"),
  quickSuggestions: (asset_ids: string[], lang: string) =>
    req<QuickReply>("POST", "/quick-suggestions", { asset_ids, lang: lang === "en" ? "en" : "zh-TW" }),
  /** in folders by year and month (COL-033) or by content (COL-034) under the target, not all in it */
  selectionOrganize: (id: string, target: { root_alias: string; sub_path: string }, layout?: "date" | "content") =>
    req<{ plan_id: string; job_id: string }>("POST", `/selections/${id}/organize`, { target, ...(layout ? { layout } : {}) }),
  models: (worker_id: string) => req<{ items: ModelView[] }>("GET", `/models?worker_id=${encodeURIComponent(worker_id)}`),
  discoverModels: (body: HubSearch) => req<{ items: HubEntry[] }>("POST", "/models/discover", body),
  modelSelection: (wid: string, requestId?: string) => req<ModelSelection>("GET",
    `/workers/${encodeURIComponent(wid)}/model-selection${requestId ? "?request_id=" + encodeURIComponent(requestId) : ""}`),
  selectModel: (wid: string, body: { variant: string; mode: ModelMode; expected: string }) =>
    req<{ request_id: string }>("POST", `/workers/${encodeURIComponent(wid)}/model-selection`, body),
  installVariant: (worker_id: string, variant: string) =>
    req<{ operation_id: string; status: string }>("POST", `/workers/${encodeURIComponent(worker_id)}/installs`, { variant }),
  model: (id: string, worker_id: string) => req<ModelView>("GET", `/models/${encodeURIComponent(id)}?worker_id=${encodeURIComponent(worker_id)}`),
  preflightFull: (action: string, params: Record<string, unknown>) => req<Preflight>("POST", "/preflight", { action, params }),
  pauseOp: (id: string) => req<unknown>("POST", `/operations/${encodeURIComponent(id)}/pause`),
  resumeOp: (id: string) => req<unknown>("POST", `/operations/${encodeURIComponent(id)}/resume`),
  cancelOp: (id: string) => req<unknown>("POST", `/operations/${encodeURIComponent(id)}/cancel`),
  cancelJobMode: (id: string, mode: "graceful" | "immediate", confirm = false) => req<Job>("POST", `/jobs/${id}/cancel`, { mode, confirm }),
  doctor: (worker_id: string) =>
    req<{ results: Array<{ check_id: string; status: string; code: string | null; params: Record<string, unknown>; fixes: Array<{ id?: string; type: string }> }> }>(
      "GET",
      `/system/doctor?worker_id=${encodeURIComponent(worker_id)}`,
    ),
  buckets: () => req<{ buckets: Array<{ month: string; count: number }> }>("GET", "/timeline/buckets"),
  bucket: (month: string) => req<{ month: string; assets: TimelineAsset[] }>("GET", `/timeline/buckets/${month}`),
  asset: (id: string, lang = "zh-TW") => req<AssetInfo>("GET", `/assets/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`),
  correct: (id: string, category: string) => req<unknown>("PATCH", `/assets/${encodeURIComponent(id)}/labels`, { category }),
  preset: (key: string, lang: string) =>
    req<{ key: string; categories: Category[] }>("GET", `/presets/${encodeURIComponent(key)}?lang=${encodeURIComponent(lang)}`),
};
