// 「存成人物」 (FACE-UI-042): a search is worth keeping when its answer is a person. Every 「確定」 face is saved in one
// step, under a new name or for someone already here, and can be taken back in one step. 「可能」 is never saved by it.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, ApiError, type SkippedWhy } from "../../lib/api";
import { fitName, NAME_MAX, shortName } from "./names";
import { WhyNot } from "./WhyNot";

export type SaveTo = { person_id: string; name: string } | { name: string };

export function SaveAsPerson({ faces, save, would }: { /** every certain face of the search */ faces: string[]; /** how many of them a save would really take */ would: (to: string | null) => Promise<{ assigned: number; skipped?: number; skipped_why?: SkippedWhy[] }>; save: (to: SaveTo) => Promise<unknown> }) {
  const count = faces.length;
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const [name, setName] = useState("");
  const [cut, setCut] = useState(false);
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "failed" | "taken">("idle");
  const typed = name.trim();
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setAsked(typed), 150);
    return () => window.clearTimeout(id);
  }, [typed]);
  const people = useQuery({ queryKey: ["people-named", asked], queryFn: () => api.peopleNamed(asked), enabled: Boolean(asked) });
  const named = (people.data?.people ?? []).flatMap((p) => (p.name ? [{ id: p.id, name: p.name, count: p.asset_count }] : []));
  // a name someone here already has is that person, picked or typed in full
  const to = picked ?? named.find((p) => p.name === typed) ?? null;
  // how many would be new to them: what is theirs already is no reason to press (FACE-UI-081)
  const them = useQuery({ queryKey: ["person", to?.id], queryFn: () => api.person(to!.id), enabled: Boolean(to) });
  const has = new Set((them.data?.faces ?? []).map((f) => f.id));
  // some may be someone else's: only the API knows, and the button promises what it says (FACE-UI-105)
  const told = useQuery({ queryKey: ["find-preview", to?.id ?? null, faces], queryFn: () => would(to?.id ?? null), retry: false });
  const theirs = faces.filter((f) => has.has(f)).length;
  const all = faces.length - theirs;
  const fresh = to && !them.data ? null : told.data ? Math.max(0, told.data.assigned - theirs) : all;
  const why = told.data?.skipped_why ?? [];
  const most = told.isError ? "Most" : ""; // it cannot be known: no more than this
  const choices = picked || !typed ? [] : named.filter((p) => p.name.toLowerCase().includes(typed.toLowerCase()) && p.name !== typed).slice(0, 5);
  const submit = async () => {
    if (!typed || state === "busy") return;
    setState("busy");
    try {
      await save(to ? { person_id: to.id, name: to.name } : { name: typed });
      setState("idle");
    } catch (e) {
      const raw = e instanceof ApiError ? (e.body as { code?: string; person_id?: string; detail?: { code?: string; person_id?: string } } | null) : null;
      const body = raw?.detail ?? raw;
      if (body?.code === "PERSON_NAME_TAKEN" && body.person_id) {
        setPicked({ id: body.person_id, name: typed });
        setState("taken");
      } else setState("failed");
    }
  };
  return (
    <form
      className="find-save"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        {t("faces.whoIsThis")}
        <input
          value={name}
          autoComplete="off"
          onChange={(e) => {
            const fit = fitName(e.target.value);
            setName(fit.name);
            setCut(fit.cut);
            setPicked(null);
            setState("idle");
          }}
          className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2"
        />
      </label>
      <Button type="submit" disabledReason={state === "busy" ? { code: "BUSY", message: t("common.working") } : fresh === 0 && (to || told.data) ? { code: "ALL_THEIRS", message: t(!all ? "faces.find.allTheirs" : theirs ? "faces.find.noneNew" : "faces.find.noneFree") } : typed ? null : { code: "NAME_REQUIRED", message: t("faces.nameFirst") }}>
        {to ? t(`faces.find.saveTo${most}`, { name: shortName(to.name), n: n(fresh ?? count) }) : t(`faces.find.save${most}`, { n: n(fresh ?? count) })}
      </Button>
      {/* said before it is pressed: the number on the button is less than what was found (FACE-UI-113) */}
      {why.length && fresh !== null ? (
        <p data-testid="save-why" className="find-note">
          {to && theirs ? <span className="tnum">{t("faces.find.theirsAlready", { n: n(theirs), name: shortName(to.name) })}</span> : null}
          <WhyNot why={why} skipped={told.data?.skipped ?? 0} me={to ? shortName(to.name) : t("faces.thisPerson")} />
        </p>
      ) : null}
      {choices.length ? (
        <ul aria-label={t("faces.find.someoneHere")}>
          {choices.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="facet-chip"
                onClick={() => {
                  setName(p.name);
                  setPicked({ id: p.id, name: p.name });
                }}
              >
                {t("faces.find.personChoice", { name: shortName(p.name), n: n(p.count) })}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {cut ? <p role="status">{t("faces.find.nameCut", { n: NAME_MAX })}</p> : null}
      {state === "failed" || state === "taken" ? <p role="alert">{t(state === "taken" ? "faces.find.nameTaken" : "faces.find.saveFailed")}</p> : null}
    </form>
  );
}
