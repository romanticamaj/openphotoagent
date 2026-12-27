import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { BuiltinPicks } from "./BuiltinPicks";
import { ApiError, api, type HubEntry, type HubSearch } from "../../lib/api";

const examples = [
  { repo: "mistralai/Mistral-Multimodal-Embed-1B", task: "video" },
  { repo: "Qwen/Qwen3-VL-Embedding-2B", task: "retrieve" },
  { repo: "google/siglip2-so400m-patch14-384", task: "classify" },
  { repo: "Qwen/Qwen4-35B-A3B", task: "vision" },
];
const media = /\.(?:jpe?g|png|heic|heif|webp|tiff?|gif|avif|bmp|dng|cr[23]|nef|arw|raf|orf|rw2|pef|srw|nrw|mp4|mov|m4v|webm|mkv|avi|mpg|mpeg|mts|m2ts|3gp|wmv|mxf|flv|3g2|raw|xmp|aae)(?:$|[ /])/i;
const pastedKey = /(?:^|[ /])(?:hf_|opagent_pat_|github_pat_|ghp_)[a-z0-9_-]{12,}/i;
const tasks: HubSearch["task"][] = ["all", "vision", "classify", "retrieve", "video", "video_qa"];
const orders: HubSearch["sort"][] = ["recommended", "newest", "downloads"];
const batch = 8;

function Result({ entry }: { entry: HubEntry }) {
  const { t, i18n } = useTranslation();
  const number = (n: number | null) => n === null ? "—" : n.toLocaleString(i18n.language);
  const [author, name] = entry.repo.split("/");
  const url = "https://huggingface.co/" + [author, name].map(encodeURIComponent).join("/");
  return (
    <li>
      <div className="model-repo">
        <a href={url} target="_blank" rel="noreferrer noopener" aria-label={entry.repo}>
          <span>{author}/</span><strong>{name}</strong><StudioIcon name="arrow" size={15} />
        </a>
        <div className="model-notes">
          <span>{entry.formats.length ? entry.formats.join(" · ") : t("modelHub.unknownFormat")}</span>
          <span>{entry.license ?? t("modelHub.unknownLicense")}</span>
          {entry.pipeline && <span>{entry.pipeline}</span>}
        </div>
      </div>
      <div className="model-stats tnum">
        <span>{entry.created ? t("modelHub.created", { date: entry.created }) : t("modelHub.unknownDate")}</span>
        <span>{t("modelHub.metrics", { downloads: number(entry.downloads), likes: number(entry.likes) })}</span>
      </div>
      <div className="model-rating">
        {entry.local_model ? (
          <Link className="model-action" to="/models/$modelId" params={{ modelId: entry.local_model }}>
            {t("modelHub.localVersion")}<StudioIcon name="next" size={14} />
          </Link>
        ) : <span>{t(`modelHub.priority.${entry.priority}`)}</span>}
        {entry.gated && <span>{t("modelHub.gated")}</span>}
        {entry.custom_code && <span>{t("modelHub.custom")}</span>}
      </div>
    </li>
  );
}

/** Only this form's submit handler goes online. Neither a refocus nor reconnection replays it. */
export function HubCatalog({ back }: { back: () => void }) {
  const { t } = useTranslation();
  const [form, setForm] = useState<HubSearch>({ online: true, query: "", task: "all", sort: "recommended" });
  const [limit, setLimit] = useState(batch);
  const search = useMutation({
    mutationFn: (params: HubSearch) => api.discoverModels(params),
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });
  const update = (change: Partial<HubSearch>) => {
    search.reset();
    setLimit(batch);
    setForm({ ...form, ...change });
  };
  const query = form.query.trim();
  const invalid = media.test(query) || pastedKey.test(query)
    || (query !== "" && !/^[a-zA-Z0-9_][a-zA-Z0-9 _.-]*(\/[a-zA-Z0-9_][a-zA-Z0-9 _.-]*)?$/.test(query));
  const status = search.error instanceof ApiError ? search.error.status : 0;
  const issue = status === 403 ? "permission" : status === 429 ? "rate" : status === 422 ? "invalid" : "offline";
  const items = search.data?.items;
  return (
    <section className="model-hub" aria-label={t("modelHub.explore")}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!search.isPending && !invalid) search.mutate({ ...form, query });
      }}>
        <div className="model-fields">
          <label>
            {t("modelHub.query")}
            <input type="search" value={form.query} maxLength={96} autoComplete="off" spellCheck={false}
              aria-invalid={invalid} aria-describedby="hub-privacy" placeholder={t("modelHub.placeholder")}
              onChange={(e) => update({ query: e.target.value })} />
          </label>
          <label>
            {t("modelHub.task")}
            <select value={form.task} onChange={(e) => update({ task: e.target.value as HubSearch["task"] })}>
              {tasks.map((key) => <option key={key} value={key}>{t(`modelHub.tasks.${key}`)}</option>)}
            </select>
          </label>
          <label>
            {t("modelHub.order")}
            <select value={form.sort} onChange={(e) => update({ sort: e.target.value as HubSearch["sort"] })}>
              {orders.map((key) => <option key={key} value={key}>{t(`modelHub.orders.${key}`)}</option>)}
            </select>
          </label>
          <Button type="submit" aria-describedby="hub-privacy"
            disabledReason={invalid ? { code: "VALIDATION_ERROR", message: t("modelHub.invalid") }
              : search.isPending ? { code: "BUSY", message: t("modelHub.loading") } : null}>
            <span className="model-inline"><StudioIcon name="search" size={16} />{t("modelHub.search")}</span>
          </Button>
        </div>
        <p id="hub-privacy" className="model-muted model-inline">
          <StudioIcon name="lock" size={15} />{t("modelHub.privacy")}
        </p>
        {/[^\x00-\x7f]/.test(query) && <p role="status" className="model-muted">{t("modelHub.onlyEnglish")}</p>}
        {!query && form.task === "all" && <p className="model-muted">{t("modelHub.browseScope")}</p>}
        {search.isError && (
          <div role="alert" className="model-fallback">
            <p>{t(`modelHub.${issue}`)}</p>
            {issue === "offline" && <Button type="submit" variant="ghost">{t("modelHub.retry")}</Button>}
            <button className="model-action" type="button" onClick={back}>{t("modelHub.back")}</button>
          </div>
        )}
      </form>
      <BuiltinPicks query={query} task={form.task} />
      {search.isIdle && (
        <div className="model-examples">
          <h2>{t("modelHub.examples")}</h2>
          <p className="model-muted">{t("modelHub.exampleHint")}</p>
          <div>
            {examples.map(({ repo, task }) => (
              <button type="button" key={repo} onClick={() => update({ query: repo, task: "all" })}>
                <span><strong>{repo}</strong><span className="model-muted">{t("modelHub.tasks." + task)}</span></span>
                <StudioIcon name="next" size={15} />
              </button>
            ))}
          </div>
        </div>
      )}
      {search.isPending && <div className="model-scanning" role="status" aria-label={t("modelHub.loading")} />}
      {items && (items.length ? (
        <div className="model-results">
          <p role="status">{t("modelHub.results", { n: items.length })}</p>
          <p className="model-muted">{t("modelHub.caution")}</p>
          {form.sort === "recommended" && <p className="model-muted">{t(query ? "modelHub.criteriaKeyword" : "modelHub.criteriaBrowse")}</p>}
          <ul>{items.slice(0, limit).map((item) => <Result key={item.repo} entry={item} />)}</ul>
          {items.length > limit && (
            <Button variant="ghost" onClick={() => setLimit(limit + batch)}>
              {t("modelHub.more", { n: Math.min(batch, items.length - limit) })}
            </Button>
          )}
        </div>
      ) : (
        <div className="model-fallback">
          <p role="status">{t("modelHub.empty")}</p>
          <button className="model-action" type="button" onClick={() => update({ query: "", task: "all" })}>
            {t("modelHub.reset")}
          </button>
        </div>
      ))}
    </section>
  );
}
