import { useTranslation } from "react-i18next";
import type { Answers } from "./useAnswers";

/** What was just saved, with the way back; or that it was not. Where the answers are given, never at the page's top. */
export function AnswerNote({ answers }: { answers: Answers }) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const { last, fresh } = answers;
  return (
    <>
      <div role="status" data-testid="answer-note" className="find-note empty:hidden">
        {last ? (
          <>
            <span>{last.yes && last.no ? t("faces.reviewSent", { yes: n(last.yes), no: n(last.no) }) : t(last.yes ? "faces.find.savedYes" : "faces.find.savedNo", { n: n(last.yes || last.no) })}</span>
            {fresh ? <span>{t("faces.find.fresh", { n: n(fresh) })}</span> : null}
            <button type="button" className="underline" onClick={answers.undo}>{t("faces.undoReview")}</button>
          </>
        ) : null}
      </div>
      {answers.failed || answers.undoFailed ? (
        <p role="alert" className="find-note find-note-failed">
          <span>{t(answers.failed ? "faces.find.notSaved" : "faces.find.undoFailed")}</span>
          {answers.failed ? <button type="button" className="underline" onClick={answers.retry}>{t("faces.find.tryAgain")}</button> : null}
        </p>
      ) : null}
    </>
  );
}
