import { useTranslation } from "react-i18next";
import { useChangeText, type History } from "./history";
import type { Answers } from "./useAnswers";

/** What was just saved, with the way back; or that it was not. Where the answers are given, never at the page's top. */
export function AnswerNote({ answers, history, listed = false }: {
  answers: Answers;
  history?: History;
  /** the list of changes is open: its own 「復原」 is the one on screen */
  listed?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const { last, fresh } = answers;
  const text = useChangeText();
  // nothing answered on this visit: the last change there was, which a reload used to leave without its 「復原」
  const older = last || listed ? undefined : history?.items.find((c) => c.undoable);
  return (
    <>
      <div role="status" data-testid="answer-note" className="find-note empty:hidden">
        {last ? (
          <>
            <span>{last.yes && last.no ? t("faces.reviewSent", { yes: n(last.yes), no: n(last.no) }) : t(last.yes ? "faces.find.savedYes" : "faces.find.savedNo", { n: n(last.yes || last.no) })}</span>
            {fresh ? <span>{t("faces.find.fresh", { n: n(fresh) })}</span> : null}
            {listed ? null : <button type="button" className="underline" onClick={answers.undo}>{t("faces.undoReview")}</button>}
          </>
        ) : older || (history?.done && !listed) ? (
          <>
            {history!.done ? <span>{t("faces.history.back", { what: history!.done })}</span> : null}
            {older ? <>
            <span className="older-what text-[var(--text-muted)]">{t("faces.history.last", { what: text(older) })}</span>
            <button type="button" className="underline" onClick={() => void history!.undo(older)}>{t("faces.undoReview")}</button>
            </> : null}
            {history!.failed ? <span role="alert">{history!.failed}</span> : null}
          </>
        ) : null}
      </div>
      {answers.failed || answers.undoFailed ? (
        <p role="alert" className="find-note find-note-failed">
          <span>{t(answers.failed ? "faces.find.notSaved" : "faces.find.undoFailed")}</span>
          {answers.failed ? <button type="button" className="underline" onClick={answers.retry}>{t("faces.find.tryAgain")}</button> : null}
        </p>
      ) : null}
      {answers.already && !last ? <p role="alert" className="find-note">{t("faces.find.already")}</p> : null}
      {answers.searchFailed ? (
        <p role="alert" className="find-note find-note-failed">
          <span>{t("faces.find.againFailed")}</span>
          <button type="button" className="underline" onClick={answers.again}>{t("faces.find.searchAgain")}</button>
        </p>
      ) : null}
    </>
  );
}
