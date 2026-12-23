import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { mediaUrl } from "../../lib/api";
import { readOnlyDemo } from "../../lib/demo";

// This UI checks the assistant's one-level grammar. The API and Worker still validate every path.
function validFolder(name: string): boolean {
  return /^[\p{L}\p{N}_ -]{1,100}$/u.test(name) && name.trim() === name &&
    !/^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])$/iu.test(name);
}

export function CopyDraft({ ids, busy, cancel, submit }: {
  ids: string[]; busy: boolean; cancel: () => void; submit: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const valid = validFolder(name);
  const demo = readOnlyDemo();
  const reason = busy ? { code: "BUSY", message: t("common.working") }
    : valid ? null : { code: "INVALID_FOLDER", message: t("askCopy.valid") };
  return (
    <form className="ask-draft grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      if (!demo && !reason) submit(t("askCopy.request", { name }));
    }}>
      <strong className="flex items-center gap-2"><StudioIcon name="photo" size={17} />{t("askCopy.count", { n: ids.length })}</strong>
      <div className="draft-photos">
        {ids.slice(0, 6).map((id) => <img key={id} src={mediaUrl(id, "t256")} alt="" />)}
        {ids.length > 6 && <span>{t("askCopy.extra", { n: ids.length - 6 })}</span>}
      </div>
      <p className="text-sm">{t(demo ? "studio.demoDraft" : "askCopy.hint")}</p>
      <label className="grid gap-1 text-sm">
        {t("askCopy.folder")}
        <input autoFocus value={name} placeholder={t("askCopy.example")} aria-invalid={name && !valid ? true : undefined}
          autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </label>
      {valid && <p className="flex items-center gap-2 break-all text-sm" dir="auto"><StudioIcon name="folder" size={16} />{t("askCopy.path", { name })}</p>}
      <div className="flex flex-wrap items-start gap-3">
        {!demo && <Button type="submit" disabledReason={reason}>{t("askCopy.submit")}</Button>}
        {demo && name && !valid && <p role="status" className="text-sm">{t("askCopy.valid")}</p>}
        <button type="button" className="btn btn-md text-sm underline" onClick={cancel}>{t("askCopy.cancel")}</button>
      </div>
    </form>
  );
}

export function targetName(target: unknown): string {
  if (typeof target === "string") return target;
  if (!target || typeof target !== "object") return "";
  const { source, path } = target as Record<string, unknown>;
  if (typeof source !== "string" || typeof path !== "string") return "";
  return path ? source + "/" + path : source;
}
