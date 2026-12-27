// One model download, wherever it is shown (MDL-UI-020 to 022): how far it is, what holds it up, and pause, resume,
// try again now and cancel. Cancelling deletes what was downloaded, so it asks first.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, type Operation } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { fromApi, opModelId } from "../activity/model";
import { OperationProgress } from "../activity/OperationProgress";
import "./models.css";

const RETRY_WAIT_MS = 10_000;

/** A new attempt at once: the waiting one is stopped, and as soon as it says so, started again. */
async function retryNow(id: string): Promise<void> {
  await api.pauseOp(id);
  const until = Date.now() + RETRY_WAIT_MS;
  while (Date.now() < until) {
    const op = (await api.operations("status=all&type=model.download")).find((o) => o.id === id);
    if (!op || op.status === "paused") break;
    await new Promise((r) => setTimeout(r, 300));
  }
  await api.resumeOp(id);
}

/** `bare`: only the buttons, where the progress is already drawn (活動). */
export function DownloadControl({ op, name: known, bare = false }: { op: Operation; name?: string; bare?: boolean }) {
  const { t, i18n } = useTranslation();
  const model = opModelId(op) ?? op.type;
  const name = known ?? t(`models.names.${model}`, { defaultValue: model });
  const cache = useQueryClient();
  const [asking, setAsking] = useState(false);
  const act = useMutation({
    mutationFn: (what: "pause" | "resume" | "cancel" | "retry") =>
      what === "pause" ? api.pauseOp(op.id) : what === "resume" ? api.resumeOp(op.id) : what === "cancel" ? api.cancelOp(op.id) : retryNow(op.id),
    retry: false,
    // not waited for: until the lists were read again, 「繼續」 right after 「暫停」 did nothing (MDL-UI-028)
    onSettled: () => {
      for (const key of ["operations", "recommendation", "models", "model"]) void cache.invalidateQueries({ queryKey: [key] });
    },
  });
  const { done = 0, total = 0 } = op.progress ?? {};
  const size = (n: number) => formatBytes(n, i18n.language);
  const held = ["paused", "interrupted"].includes(op.status);
  const stuck = op.status === "waiting" && op.error;
  const live = ["running", "queued", "waiting"].includes(op.status);
  const busy = act.isPending ? { code: "BUSY", message: t("common.working") } : null;
  return (
    <div className="download-control">
      {bare ? null : (
        <>
          <OperationProgress op={fromApi(op)} />
          {total ? <p data-testid="download-amount" className="model-muted tnum">{size(done)} / {size(total)}</p> : null}
        </>
      )}
      {stuck && !bare ? (
        <p role="status" className="download-stuck">
          {t(`errors.${op.error!.code}.title`, { ...op.error!.params, defaultValue: t("modelHub.checkError") })} · {t("modelHub.autoRetry")}
        </p>
      ) : null}
      {act.isError ? <p role="alert">{t("modelHub.actionFailed")}</p> : null}
      {asking && (live || held) ? (
        <div role="group" aria-label={t("modelHub.cancelAsk", { name })} className="download-ask">
          <p>{done ? t("modelHub.cancelLoses", { size: size(done) }) : t("modelHub.cancelNothing")}</p>
          <Button disabledReason={busy} onClick={() => { setAsking(false); act.mutate("cancel"); }}>{t("modelHub.cancelYes")}</Button>
          <Button variant="ghost" autoFocus onClick={() => setAsking(false)}>{t("modelHub.cancelNo")}</Button>
        </div>
      ) : live || held ? (
        <div className="download-actions">
          {stuck ? <button type="button" className="model-action" aria-busy={act.isPending} aria-label={t("modelHub.retryOf", { name })} onClick={() => { if (!busy) act.mutate("retry"); }}>{t("modelHub.retryNow")}</button> : null}
          {stuck ? <Link to="/system/doctor" className="model-action">{t("nav.doctor")}</Link> : null}
          {live && !stuck ? <button type="button" className="model-action" aria-label={t("modelHub.pauseOf", { name })} onClick={() => { if (!busy) act.mutate("pause"); }}>{t("modelHub.pause")}</button> : null}
          {held ? <button type="button" className="model-action" aria-label={t("modelHub.resumeOf", { name })} onClick={() => { if (!busy) act.mutate("resume"); }}>{t("activity.resume")}</button> : null}
          <button type="button" className="model-action" aria-label={t("modelHub.cancelOf", { name })} onClick={() => setAsking(true)}>{t("modelHub.cancel")}</button>
        </div>
      ) : null}
    </div>
  );
}
