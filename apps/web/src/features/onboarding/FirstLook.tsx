import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import "./first-look.css";

// An offline contact sheet, bundled with the app. Never enters the database, the user's library or a real plan.
const groups = ["coast", "food", "nature", "daily"] as const;
type Group = (typeof groups)[number];
const tiles: [string, Group][] = [
  ["train", "coast"], ["orange", "food"], ["surf", "coast"], ["car", "daily"],
  ["coffee", "food"], ["hills", "nature"], ["cat", "daily"], ["street", "daily"],
  ["blossom", "nature"], ["sail", "coast"], ["noodles", "food"], ["woods", "nature"],
];
const collection = tiles.map(([subject, group], index) => ({ subject, group, index }));
function photoStyle(index: number) {
  return { backgroundPosition: `${(index % 4) * 100 / 3}% ${Math.floor(index / 4) * 50}%` };
}

export function ImportFirst() {
  const { t } = useTranslation();
  return <Link className="first-import" to="/import">{t("firstLook.skip")}<StudioIcon name="arrow" size={16} /></Link>;
}

export function FirstLook({ start }: { start: () => void }) {
  const { t } = useTranslation();
  const [category, setCategory] = useState<Group | "all" | "example">("all");
  const [tree, setTree] = useState(false);
  const shown = collection.filter(({ group, subject }) =>
    category === "example" ? subject === "coffee" : category === "all" || category === group);
  return (
    <div className="first-run">
      <section className="first-look" aria-labelledby="welcome-title">
        <div className="first-copy">
          <h1 id="welcome-title">{t("onboarding.welcome")}</h1>
          <p className="first-statement">{t("firstLook.headline")} <em>{t("firstLook.emphasis")}</em></p>
          <p className="first-body">{t("firstLook.body")}</p>
          <div className="first-steps">
            <Button onClick={start} className="first-start">{t("onboarding.start")}<StudioIcon name="arrow" size={18} /></Button>
            <ImportFirst />
          </div>
          <p className="first-hint">{t("firstLook.startHint")}</p>
        </div>
        <section className="sample" aria-labelledby="sample-heading" aria-describedby="sample-note">
          <header>
            <h2 id="sample-heading">{t("firstLook.sample")}</h2>
            <button type="button" className="sample-switch" aria-pressed={tree} onClick={() => setTree(!tree)}>
              <StudioIcon name={tree ? "grid" : "folder"} size={16} />
              {t(tree ? "firstLook.grid" : "firstLook.tree")}
            </button>
          </header>
          <p id="sample-note">{t("firstLook.sampleNote")}</p>
          <button type="button" className="sample-query" aria-pressed={category === "example"} aria-describedby="sample-note"
            onClick={() => setCategory(category === "example" ? "all" : "example")}>
            <StudioIcon name="search" size={17} />{t("firstLook.example")}<StudioIcon name={category === "example" ? "check" : "arrow"} size={16} />
          </button>
          <div className="sample-filters" role="group" aria-label={t("firstLook.categories")}>
            {(["all", ...groups] as const).map((key) => (
              <button key={key} type="button" aria-pressed={key === category} onClick={() => setCategory(key)}>
                {t(`firstLook.${key}`)}
              </button>
            ))}
          </div>
          <div className="sample-stage">
            {tree ? (
              <div className="sample-tree">
                <h3><StudioIcon name="folder" />{t("firstLook.folderRoot")}</h3>
                <ul aria-label={t("firstLook.folders")}>
                  {groups.map((key) => {
                    const files = shown.filter((photo) => photo.group === key);
                    return files.length === 0 ? null : (
                      <li key={key}>
                        <StudioIcon name="folder" />
                        <strong>{t(`firstLook.${key}`)}</strong>
                        <span className="sample-stack" aria-hidden="true">{files.map(({ index }) => <i key={index} style={photoStyle(index)} />)}</span>
                        <span className="tnum">{t("firstLook.count", { n: files.length })}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div key={category} className="sample-grid" data-count={shown.length}>
                {shown.map(({ index, subject }, order) => (
                  <div
                    role="img" key={subject} aria-label={t(`firstLook.photos.${subject}`)}
                    style={{ ...photoStyle(index), animationDelay: `${order * 22}ms` }}
                  />
                ))}
              </div>
            )}
          </div>
          <footer>
            <span role="status" aria-live="polite">{t(tree ? "firstLook.safe" : "firstLook.total", { n: shown.length })}</span>

          </footer>
        </section>
      </section>
    </div>
  );
}

export function SetupProgress({ step }: { step: number }) {
  const { t } = useTranslation();
  return (
    <ol className="first-progress" aria-label={t("firstLook.stage")}>
      {(["computer", "folder", "ready"] as const).map((key, i) => (
        <li key={key} aria-current={step === i ? "step" : undefined}>
          <span>{i < step ? <StudioIcon name="check" size={14} /> : i + 1}</span>{t(`firstLook.${key}`)}
        </li>
      ))}
    </ol>
  );
}
