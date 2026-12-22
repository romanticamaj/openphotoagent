import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { shortName } from "./names";

export function PersonLink({ id, name }: { id: string; name: string | null }) {
  const { t } = useTranslation();
  return (
    <Link to="/people/$personId" params={{ personId: id }} className="underline">
      {name ? <bdi translate="no" title={name}>{shortName(name)}</bdi> : t("faces.leftOut.someone")}
    </Link>
  );
}
