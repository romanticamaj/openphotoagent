// An address the router does not know (VIEW-100): what happened and the way back, in the shape of the app's empty
// states. Its heading is the page's h1, so the window title and arriving focus follow it (lib/pageTitle).
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { StudioIcon } from "./StudioIcon";

export function NotFound() {
  const { t } = useTranslation();
  return (
    <div data-testid="not-found" className="not-found">
      <StudioIcon name="search" size={48} />
      <h1>{t("notFound.title")}</h1>
      <p>{t("notFound.body")}</p>
      <Link to="/" className="not-found-home">{t("notFound.home")}</Link>
    </div>
  );
}
