import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";

export function DecoderHelp() {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const command = "winget install --id Gyan.FFmpeg -e --source winget";
  const copy = useMutation({ mutationFn: async () => navigator.clipboard.writeText(command) });
  return (
    <details className="film-decoder" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{t("visualReference.how")}</summary>
      {expanded && <>
        <p>{t("visualReference.requirement")}</p>
        <p>{t("visualReference.instructions")}</p>
        <code dir="ltr">{command}</code>
        <Button variant="ghost" onClick={() => copy.mutate()}>{t("visualReference.copy")}</Button>
        {copy.isError || copy.isSuccess ? <p role="status">{t(copy.isError ? "visualReference.copyFailed" : "visualReference.copied")}</p> : null}
        <p>{t("visualReference.restart")}</p>
      </>}
    </details>
  );
}
