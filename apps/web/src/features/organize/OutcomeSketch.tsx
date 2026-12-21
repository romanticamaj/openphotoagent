// What the chosen method will produce, drawn before anything runs (UX audit 155, ORG-UI-088): a small folder tree
// built from the method's layout, the output position and the category names already on the page. An example, and
// labelled as one: the real folders come from the plan, which is made from the photos' own dates and categories.
import { useTranslation } from "react-i18next";
import { FolderIcon } from "./Destination";

type Node = { name: string; inside?: Node[]; file?: boolean };

// example dates, not read from the clock: the sketch is the same every day
const YEAR = "2024";
const MONTHS = ["2024-06", "2024-07"];
const EARLIER = { year: "2023", month: "2023-12" };
const CATEGORIES_SHOWN = 3;

function Branch({ nodes }: { nodes: Node[] }) {
  return (
    <ul>
      {nodes.map((n) => (
        <li key={n.name} data-file={n.file || undefined}>
          {n.file ? <span>{n.name}</span> : <><FolderIcon /><bdi>{n.name}</bdi></>}
          {n.inside && <Branch nodes={n.inside} />}
        </li>
      ))}
    </ul>
  );
}

export function OutcomeSketch({ method, destination, categories }: {
  method: "by-date" | "by-content-12" | "custom" | null;
  /** the output root and subfolder as written on the page; empty while there is none */
  destination: string;
  categories: string[];
}) {
  const { t } = useTranslation();
  if (!method) return <p data-testid="outcome-sketch-hint" className="org-sketch-hint">{t("organize.sketchHint")}</p>;
  const file: Node = { name: t("organize.sketchFile"), file: true };
  const inside: Node[] = method === "by-date"
    ? [
        { name: YEAR, inside: [{ name: MONTHS[0], inside: [file] }, { name: MONTHS[1] }] },
        { name: EARLIER.year, inside: [{ name: EARLIER.month }] },
      ]
    : categories.filter(Boolean).slice(0, CATEGORIES_SHOWN).map((name, i) => ({ name, inside: [{ name: YEAR, inside: i ? undefined : [file] }] }));
  const more = method === "by-date" ? 0 : categories.filter(Boolean).length - inside.length;
  return (
    <figure data-testid="outcome-sketch" className="org-sketch">
      <figcaption><span className="org-sketch-tag">{t("organize.sketchTag")}</span>{t("organize.sketchTitle")}</figcaption>
      <Branch nodes={[{ name: destination || t("organize.sketchRoot"), inside }]} />
      {more > 0 && <p className="org-sketch-more tnum">{t("organize.sketchMore", { n: more })}</p>}
    </figure>
  );
}
