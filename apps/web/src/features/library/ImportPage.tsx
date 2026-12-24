// 匯入 (ADR-0029): see what a folder holds, add it, and it is analysed in the background. Nothing here touches a file;
// organizing into folders is a separate step that goes through a plan (invariant 3).
import { useMutation, useQuery } from "@tanstack/react-query";
import { StudioIcon } from "../../components/StudioIcon";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FolderPicker } from "../../components/FolderPicker";
import { LibraryFolders } from "../../components/LibraryFolders";
import { ProblemCard, type Problem } from "../../components/ProblemCard";
import { ApiError, api, type LibrarySource } from "../../lib/api";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";

export function ImportPage() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: () => api.capabilities(), enabled: false });
  const [blocked, setBlocked] = useState<{ source: string; problems: Problem[] } | null>(null);
  // the same answer the list below draws from (LibraryFolders): known empty, its heading goes too (IMP-043)
  const inLibrary = useQuery({ queryKey: ["sources"], queryFn: () => api.sources(), refetchInterval: 5000 });
  const add = useMutation({
    mutationFn: async ({ root, path }: { root: string; path: string }) => {
      const s = await api.createSource(root, path);
      try {
        await api.analyzeSource(s.id);
        void nav({ to: "/" });
      } catch (e) {
        const body = e instanceof ApiError ? (e.body as { blockers?: Problem[]; detail?: { blockers?: Problem[] } } | null) : null;
        const problems = body?.blockers ?? body?.detail?.blockers;
        if (!problems) throw e;
        setBlocked({ source: s.id, problems });
      }
    },
  });
  // a folder already in the library: analyse what is new, or everything again after a model or setting changed
  // stays here and says what happens: it used to jump to the timeline even when nothing was left (IMP-035)
  const [said, setSaid] = useState<string | null>(null);
  const again = useMutation({
    mutationFn: async (s: LibrarySource) => {
      await api.analyzeSource(s.id);
      const name = s.sub_path ? s.sub_path.split("/").at(-1)! : s.root_alias;
      setSaid(t(s.analysed >= s.photos ? "library.upToDate" : "library.analysing", { name }));
    },
  });
  // a folder of videos only: nothing for the photo analysis; the index is started on the video page, after its estimate
  const addVideos = useMutation({
    mutationFn: async ({ root, path }: { root: string; path: string }) => {
      const s = await api.createSource(root, path);
      void nav({ to: "/videos", search: { source: s.id } });
    },
  });
  const scanOnly = useMutation({
    mutationFn: async (source: string) => {
      await api.scanSource(source);
      void nav({ to: "/" });
    },
  });
  return (
    <PageShell width="narrow" as="div" className="studio-import space-y-6">
      <PageHeader>
        <PageTitle>{t("library.importTitle")}</PageTitle>
        <PageLede>{t("library.importLede")}</PageLede>
      </PageHeader>
      {caps.data?.single_user !== false ? <div className="import-video">
        <StudioIcon name="video" size={22} /><p>{t("film.notice")}</p>
        <Button variant="ghost" onClick={() => void nav({ to: "/videos" })}>{t("film.go")}</Button>
      </div> : null}
      {blocked ? (
        <div className="space-y-3" role="alert">
          {blocked.problems.map((p, i) => (
            <ProblemCard key={`${p.code}-${i}`} problem={p} />
          ))}
          <Button variant="ghost" disabledReason={scanOnly.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => scanOnly.mutate(blocked.source)}>
            {t("library.scanOnly")}
          </Button>
        </div>
      ) : null}
      {/* an empty library: no heading over nothing (IMP-043). Until the answer is in, the section stays as it was */}
      {inLibrary.isSuccess && inLibrary.data.length === 0 ? null : (
      <section className="space-y-2">
        {/* these two classes are pinned by IMP-041; studio.css draws the heading at the shared size (SHELL-011) */}
        <h2 className="text-lg font-semibold">{t("library.inLibrary")}</h2>
        <LibraryFolders
          action={(s) => t(s.analysed === 0 ? "library.analyse" : s.analysed < s.photos ? "library.analyseRest" : "library.reanalyse")}
          busy={again.isPending ? again.variables?.id : null}
          onAct={(s) => again.mutate(s)}
        />
        {said ? (
          <p role="status" className="text-sm text-[var(--text-muted)]">
            {said}
          </p>
        ) : null}
      </section>
      )}
      {/* the picker draws its own h2: it carries this section's name, instead of a second heading stacked on it (IMP-041) */}
      {/* 「或…」 only with something before it: over an empty library it is the page's one section (IMP-044) */}
      <FolderPicker title={t(inLibrary.isSuccess && inLibrary.data.length === 0 ? "library.addNew" : "library.orAddNew")} action={t("library.addAndAnalyze")} onPick={(root, path) => add.mutate({ root, path })}
        videosOnly={caps.data?.single_user === false ? undefined : { action: t("library.addVideos"), onPick: (root, path) => addVideos.mutate({ root, path }) }} />
    </PageShell>
  );
}
