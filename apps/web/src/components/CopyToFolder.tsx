// 「複製到資料夾…」 (audit rounds 58-63): the chosen photos become a plan that copies them into a folder you pick, with
// the originals untouched; you approve it on the plan page. The search bar and the timeline bar share it.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import { MOTION, usePresence } from "../lib/motion";
import { Button } from "./Button";
import { folderProblem, useDestination } from "../features/organize/destinationRules";
import { folderFor, rememberPerson, type FromPerson } from "../features/organize/fromPerson";

export function CopyToFolderButton({ select, count, person }: { count?: number; /** whose photos these are: the folder is named after them */ person?: FromPerson; select: () => Promise<{ id: string }> }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [moving, setMoving] = useState(false);
  const moveRef = useRef<HTMLSpanElement>(null);
  const shown = usePresence(moving, MOTION.fast); // it leaves as the other questions do (MOTION-072)
  return (
    <>
      <span ref={moveRef}>
        <Button variant="ghost" onClick={() => setMoving(true)}>
          {t("batch.moveToFolder")}
        </Button>
      </span>
      {shown.mounted && (
        <MoveToFolder
          closing={shown.exiting}
          count={count}
          folder={person ? folderFor(person.name) : ""}
          onCancel={() => {
            setMoving(false);
            requestAnimationFrame(() => moveRef.current?.querySelector("button")?.focus()); // back where it opened
          }}
          onCreate={async ({ layout, ...target }) => {
            const s = await select();
            const r = await (layout === "one" ? api.selectionOrganize(s.id, target) : api.selectionOrganize(s.id, target, layout));
            if (person) rememberPerson(r.plan_id, person);
            void nav({ to: "/plans/$planId", params: { planId: r.plan_id } });
          }}
        />
      )}
    </>
  );
}

type Layout = "one" | "date" | "content";
const LAYOUTS: Array<[Layout, string]> = [["one", "batch.layoutOne"], ["date", "batch.layoutDate"], ["content", "batch.layoutContent"]];
const EXAMPLE = { one: "", date: "/2024/2024-05", content: "/動物/2024" };

function MoveToFolder({ closing, onCancel, onCreate, count, folder }: { /** leaving: still drawn, out of reach */ closing: boolean; count?: number; folder: string; onCancel: () => void; onCreate: (t: { root_alias: string; sub_path: string; layout: Layout }) => Promise<void> }) {
  const { t } = useTranslation();
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots });
  const { writable, alias, setChosen } = useDestination(roots.data);
  const [sub, setSub] = useState(folder);
  const [layout, setLayout] = useState<Layout>("one");
  const problem = folderProblem(sub);
  const submitting = useRef(false);
  const create = useMutation({
    mutationFn: onCreate,
    onSettled: () => { submitting.current = false; },
  });
  const busy = create.isPending ? { code: "BUSY", message: t("common.working") } : null;
  const destination = create.isPending ? create.variables : { root_alias: alias, sub_path: sub, layout };
  const why = !alias ? (writable.length ? "chooseTarget" : "noWritableTarget") : problem;
  // the dialog takes the keyboard as it opens (audit round 58: focus stayed on the button behind it)
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div role="dialog" data-exiting={closing || undefined} inert={closing || undefined} aria-busy={create.isPending} aria-modal="true" aria-labelledby="mtf-h" className="fixed inset-0 z-40 grid place-items-center bg-black/50" onKeyDown={(e) => {
        if (e.key === "Enter" && e.repeat) e.preventDefault();
        if (e.key === "Tab") {
          const controls = e.currentTarget.querySelectorAll<HTMLElement>("input,select,button");
          const last = controls[controls.length - 1];
          if (e.shiftKey && document.activeElement === first.current) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.current?.focus(); }
        }
        if (e.key !== "Escape") return;
        e.stopPropagation(); // its own: on the timeline Esc also cleared the selection (audit round 130, COL-032)
        if (!submitting.current) onCancel();
      }}
    >
      <div className="max-h-[90vh] w-[min(24rem,94vw)] overflow-y-auto space-y-3 rounded-[var(--radius-lg)] bg-[var(--surface)] p-6">
        <h2 id="mtf-h" className="section-heading">{t("batch.moveTitle")}</h2>
        {count !== undefined && <strong className="tnum">{t("batch.selected", { n: count })}</strong>}
        <p className="text-sm text-[var(--text-muted)]">{t("batch.copyNote")}</p>
        <label className="flex flex-col text-sm">
          {t("batch.root")}
          <select ref={first} aria-disabled={create.isPending} value={destination.root_alias} onChange={(e) => { if (!submitting.current) setChosen(e.target.value); }} className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1">
            <option value="">{t("organize.chooseTarget")}</option>
            {writable.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-sm">
          {t("batch.subPath")}
          <input aria-invalid={Boolean(problem)} aria-describedby="copy-sub-hint" readOnly={create.isPending} value={destination.sub_path} onChange={(e) => { if (!submitting.current) setSub(e.target.value); }} className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1" />
        </label>
        <p id="copy-sub-hint" className="text-xs text-[var(--text-muted)]">{t("organize.subHint")}</p>
        <fieldset className="space-y-1 text-sm">
          <legend className="sr-only">{t("batch.layout")}</legend>
          {LAYOUTS.map(([v, label]) => (
            <label key={v} className="flex min-h-8 items-center gap-2">
              <input type="radio" name="copy-layout" style={{ minHeight: 0 }} checked={destination.layout === v} onChange={() => { if (!submitting.current) setLayout(v); }} />
              {t(label)}
            </label>
          ))}
        </fieldset>
        {destination.root_alias && !problem && (
          <p dir="auto" aria-live="polite" className="break-all text-sm font-medium">
            <bdi>{[destination.root_alias, destination.sub_path].filter(Boolean).join("/")}{EXAMPLE[destination.layout]}</bdi>
            {destination.layout === "one" ? null : <span className="block font-normal text-[var(--text-muted)]">{t(destination.layout === "date" ? "batch.layoutExample" : "batch.layoutContentExample")}</span>}
          </p>
        )}
        {create.isError && <p role="alert">{t("organize.draftError")}</p>}
        {!writable.length && <button type="button" className="underline" onClick={() => void roots.refetch()}>{t("organize.checkAgain")}</button>}
        <div className="flex flex-wrap gap-2">
          <Button
            disabledReason={busy ?? (why ? { code: "FS_NOT_WRITABLE", message: t("organize." + why) } : null)}
            onClick={() => {
              if (submitting.current || why) return;
              submitting.current = true;
              create.mutate({ root_alias: alias, sub_path: sub, layout });
            }}
          >
            {t("batch.createPlan")}
          </Button>
          <Button variant="ghost" disabledReason={busy} onClick={() => { if (!submitting.current) onCancel(); }}>
            {t("batch.cancel")}
          </Button>
        </div>
      </div>
    </div>
  );
}
