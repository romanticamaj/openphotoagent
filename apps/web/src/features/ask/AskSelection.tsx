import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { askToCopy } from "../../lib/askBus";
import { readOnlyDemo } from "../../lib/demo";

/** A query-wide "select all" is not an explicit list. Never materialize it for the assistant. */
export function AskSelection({ ids }: { ids: string[] | null }) {
  const { t } = useTranslation();
  if (!ids?.length) return readOnlyDemo() ? <span className="text-sm">{t("studio.demoAll")}</span> : null;
  const reason = ids.length > 1000 ? { code: "SELECTION_LIMIT", message: t("askCopy.limit") } : null;
  return (
    <Button type="button" variant="ghost" className="inline-flex items-center gap-2" disabledReason={reason} onClick={() => askToCopy(ids)}>
      <StudioIcon name="spark" size={16} />{t(readOnlyDemo() ? "studio.demoPreview" : "askCopy.attach")}
    </Button>
  );
}
