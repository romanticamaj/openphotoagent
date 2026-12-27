import { PageIcon, StudioIcon, StudioMark } from "./components/StudioIcon";
import { NotFound } from "./components/NotFound";
import { takePendingAsk, useAskRequest } from "./lib/askBus";
import { useAskShortcut } from "./features/ask/shortcut";
import { useNavDrawer } from "./lib/navDrawer";
import { usePageArrival } from "./lib/pageTitle";
import { visitKey } from "./features/people/findVisit";
import { parseSearch, stringifySearch } from "./lib/searchUrl";
import { Link, Outlet, createRootRoute, createRoute, createRouter, redirect, useRouterState } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { ActivityButton, ActivityDrawer, RecoveryCard } from "./features/activity/ActivityHost";
import { useTranslation } from "react-i18next";
import { SearchBar } from "./features/search/SearchBar";
import { SearchLoading } from "./features/search/SearchLoading";
import { searchParams } from "./features/search/searchPlan";
import { demoPage, readOnlyDemo } from "./lib/demo";
import { PhotosPage } from "./features/viewer/PhotosPage";
import { ProgressDock } from "./features/activity/ProgressDock";
import { api } from "./lib/api";
import { useServerEvent } from "./lib/events";
import { lazyPage, shownPath, warmWhenIdle } from "./lib/lazyPage";
import { MOTION, usePresence, useRouteFade } from "./lib/motion";
import { navSections } from "./lib/nav";
import { notificationFor, type OpStatusEvent } from "./lib/notify";
import { currentWorkspace, platform, setCsrf, setWorkspace } from "./lib/platform";

import { withLanguage } from "./lib/i18n";

// Fetched where the person is headed (hover, focus), and the rest one at a time once the app has been idle: a first
// visit then has its code already (MOTION-049). Never the map's: a background sweep used to load even that after 3 s.
const pages = {
  "/videos": () => import("./features/videos/VideosPage"),
  "/organize": () => import("./features/organize/OrganizeWizard"),
  "/import": () => import("./features/library/ImportPage"),
  "/explore": () => import("./features/library/ExplorePage"),
  "/system/doctor": () => import("./features/system/DoctorPage"),
  "/settings": () => import("./features/system/SettingsPage"),
  "/review": () => import("./features/review/ReviewPage"),
  "/models": () => import("./features/models/ModelsPage"),
  "/duplicates": () => import("./features/duplicates/DuplicatesPage"),
  "/settings/integrations": () => import("./features/mcp/IntegrationsPage"),
  "/people": () => import("./features/people/PeoplePage"),
  "/map": () => import("./features/map/MapPage"),
  "/albums": () => import("./features/albums/AlbumsPage"),
} satisfies Record<string, () => Promise<unknown>>;

function warmPage(path: string) {
  const load: (() => Promise<unknown>) | undefined = pages[path as keyof typeof pages];
  if (load) void withLanguage(load()).catch(() => undefined);
}

const warmRest = () => warmWhenIdle(Object.entries(pages).filter(([path]) => path !== "/map").map(([, load]) => () => withLanguage((load as () => Promise<unknown>)())));

const OrganizeWizard = lazyPage(() => withLanguage(pages["/organize"]()), (m) => m.OrganizeWizard);
const ImportPage = lazyPage(() => withLanguage(pages["/import"]()), (m) => m.ImportPage);
const ExplorePage = lazyPage(() => withLanguage(pages["/explore"]()), (m) => m.ExplorePage);
const Welcome = lazyPage(() => withLanguage(import("./features/onboarding/Welcome")), (m) => m.Welcome);
const DoctorPage = lazyPage(() => withLanguage(pages["/system/doctor"]()), (m) => m.DoctorPage);
const SettingsPage = lazyPage(() => withLanguage(pages["/settings"]()), (m) => m.SettingsPage);
const PlanPage = lazyPage(() => withLanguage(import("./features/organize/PlanPage")), (m) => m.PlanPage);
const ReviewPage = lazyPage(() => withLanguage(pages["/review"]()), (m) => m.ReviewPage);
const SearchPage = lazy(() => withLanguage(import("./features/search/SearchPage")).then((m) => ({ default: m.SearchPage })));
const DuplicatesPage = lazyPage(() => withLanguage(pages["/duplicates"]()), (m) => m.DuplicatesPage);
const IntegrationsPage = lazyPage(() => withLanguage(pages["/settings/integrations"]()), (m) => m.IntegrationsPage);
const ApprovalPage = lazyPage(() => withLanguage(import("./features/mcp/ApprovalPage")), (m) => m.ApprovalPage);
const ApprovalInbox = lazy(() => import("./features/mcp/ApprovalPage").then((m) => ({ default: m.ApprovalInbox })));
const PeoplePage = lazyPage(() => withLanguage(pages["/people"]()), (m) => m.PeoplePage);
const FaceReview = lazyPage(() => withLanguage(pages["/people"]()), (m) => m.FaceReview);
const FaceSettingsPage = lazyPage(() => withLanguage(pages["/people"]()), (m) => m.FaceSettingsPage);
const FindPersonPage = lazyPage(() => withLanguage(import("./features/people/FindPersonPage")), (m) => m.FindPersonPage);
const AskPanel = lazy(() => withLanguage(import("./features/ask/AskPanel")).then((m) => ({ default: m.AskPanel })));
const AssistantSettingsPage = lazyPage(() => withLanguage(import("./features/ask/AssistantSettingsPage")), (m) => m.AssistantSettingsPage);
const MapPage = lazyPage(() => withLanguage(pages["/map"]()), (m) => m.MapPage);
const AlbumsPage = lazyPage(() => withLanguage(pages["/albums"]()), (m) => m.AlbumsPage);
const AlbumPage = lazyPage(() => withLanguage(pages["/albums"]()), (m) => m.AlbumPage);
const ModelsPage = lazyPage(() => withLanguage(pages["/models"]()), (m) => m.ModelsPage);
const LoginPage = lazy(() => withLanguage(import("./features/auth/LoginPage")).then((m) => ({ default: m.LoginPage })));
const ModelCard = lazyPage(() => withLanguage(pages["/models"]()), (m) => m.ModelCard);

/** Control plane only (v0.5): which workspace this window works in; others look like they do not exist. */
function WorkspaceSwitcher() {
  const { t } = useTranslation();
  const list = useQuery({ queryKey: ["workspaces"], queryFn: api.workspaces, staleTime: 60_000 });
  if (!list.data || list.data.length < 2) return null;
  return (
    <label className="text-xs">
      <span className="sr-only">{t("auth.workspace")}</span>
      <select
        value={currentWorkspace() ?? "default"}
        onChange={(e) => {
          setWorkspace(e.target.value);
          window.location.assign("/"); // every page, query and stream belongs to the chosen workspace
        }}
        className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-1)] px-1"
      >
        {list.data.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Root() {
  // the sign-in page stands alone: nothing in the shell may call the API before there is a session
  if (typeof window !== "undefined" && window.location.pathname === "/login") {
    return (
      <Suspense fallback={null}>
        <LoginPage />
      </Suspense>
    );
  }
  return <Shell />;
}

function Shell() {
  const { t } = useTranslation();
  const [activity, setActivity] = useState(false);
  const [asking, setAskingRaw] = useState(false);
  const askOpener = useRef<HTMLElement | null>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  // 問 AI and the Activity Center share the right-hand slot: opening one closes the other (ADR-0013)
  const setAsking = (v: boolean) => {
    if (v) {
      askOpener.current = document.activeElement as HTMLElement | null;
      setActivity(false);
    } else {
      takePendingAsk(); // closing while the panel is still loading must drop the selection
      // focus goes back to whatever opened the panel, or to the 問 AI button when that is gone (a closed drawer)
      window.setTimeout(() => (askOpener.current?.isConnected && askOpener.current !== document.body ? askOpener.current : askButton.current)?.focus(), 0);
    }
    setAskingRaw(v);
  };
  const setActivityOpen = (v: boolean) => {
    if (v) {
      takePendingAsk();
      setAskingRaw(false);
    }
    setActivity(v);
  };
  // ⌘I / Ctrl+I toggles 問 AI; ⌘J stays with the Activity Center (06 §6.1, ACT-005; ADR-0013)
  useAskRequest(() => setAsking(true), false); // a page hands over a question; the panel takes it (ASK-UI-020/021)
  useAskShortcut(() => setAsking(!asking)); // never behind a modal dialog (ASK-UI-071)
  // single-user desktop/all-in-one: no organisation, workspace or worker management in the UI (08 §8, DESK-032)
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: api.capabilities, staleTime: Infinity });
  const multi = caps.data ? !caps.data.single_user : false;
  // control plane: after a reload the CSRF token comes back from the session (02 §6.3)
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, enabled: multi, staleTime: Infinity });
  useEffect(() => {
    if (me.data) setCsrf(me.data.csrf);
  }, [me.data]);

  useServerEvent("operation.status", (d) => {
    const n = platform().notify && notificationFor(d as OpStatusEvent);
    if (n) platform().notify!(t(n.key), n.route);
  });
  const faces = useQuery({ queryKey: ["face-settings"], queryFn: api.faceSettings, staleTime: 30_000 });
  const pending = useQuery({ queryKey: ["reviews", "count"], queryFn: () => api.reviewCount(), refetchInterval: 10_000 });
  const path = useRouterState({ select: (st) => st.location.pathname });
  const demo = readOnlyDemo();
  // a string each: the selector's result is compared by identity
  const searchQ = useRouterState({ select: (st) => { const q = (st.location.search as { q?: unknown }).q; return typeof q === "string" ? q : ""; } });
  const searchTitle = useRouterState({ select: (st) => { const x = (st.location.search as { title?: unknown }).title; return typeof x === "string" ? x.slice(0, 80) : undefined; } });
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLDivElement>(null);
  const drawer = useNavDrawer(path, { toggle: menuButton, panel: sidebar }); // a drawer in a narrow window (VIEW-049/050)
  const askShown = usePresence(asking, MOTION.base); // 問 AI leaves as it came (MOTION-032)
  const main = useRef<HTMLElement>(null);
  // the page on screen: a page whose code is still arriving leaves the old one in place (MOTION-047)
  const shown = useRouterState({ select: shownPath });
  const shownHref = useRouterState({ select: (st) => { const at = st.resolvedLocation ?? st.location; return at.pathname + at.searchStr; } });
  useRouteFade(shown, main); // another page arrives in a 120 ms fade, once it is drawn (MOTION-038)
  useEffect(warmRest, []);
  usePageArrival(shownHref, t); // the window title and focus follow the page, its query too (VIEW-054/059)
  return (
    <div className="shell" data-single-user={caps.data ? String(caps.data.single_user) : undefined} data-nav-open={drawer.open ? "true" : undefined}>
      {/* the first Tab: past the search box and the sidebar, to the page's photos (A11Y-013) */}
      <a
        href="#main"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          const main = document.getElementById("main");
          const target = main?.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]') ?? main;
          target?.focus();
        }}
      >
        {t("app.skipToMain")}
      </a>
      <header className="topbar">
        <button ref={menuButton} type="button" className="nav-toggle" aria-expanded={drawer.open} aria-controls="app-sidebar" onClick={drawer.toggle}>
          <StudioIcon name="menu" size={20} /><span className="sr-only">{t("nav.menu")}</span>
        </button>
        <strong className="app-name"><StudioMark />{t("app.title")}</strong>
        <SearchBar local={!multi} />
        {multi ? (
          <>
            <WorkspaceSwitcher />
            <button
              type="button"
              onClick={() => void api.logout().finally(() => window.location.assign("/login"))}
              className="rounded-[var(--radius-sm)] px-2 py-1 text-xs hover:bg-[var(--surface-2)]"
            >
              {t("auth.signOut")}
            </button>
          </>
        ) : (
          <span className="local-badge"><StudioIcon name="lock" size={15} />{t(demo ? "studio.demo" : "studio.status")}</span>
        )}
        <button ref={askButton} type="button" aria-label={t("ask.open")} aria-keyshortcuts="Control+i Meta+i" aria-expanded={asking} onClick={() => setAsking(!asking)} className="studio-ask">
          <StudioIcon name="spark" /><span>{t("nav.ask")}</span>
        </button>
        {!demo && <ActivityButton expanded={activity} onToggle={() => setActivityOpen(!activity)} />}
      </header>
      {/* the nav and the progress card share the sidebar column: the card never covers 設定 (ACT-010) */}
      {drawer.open ? <div className="nav-scrim" aria-hidden="true" onClick={drawer.close} /> : null}
      <div
        className="sidebar"
        id="app-sidebar"
        ref={sidebar}
        {...(drawer.open ? { role: "dialog", "aria-modal": true, "aria-label": t("nav.label") } : {})}
      >
      <nav className="sidenav" aria-label={t("nav.label")}>
        {navSections(Boolean(faces.data?.enabled)).map((g) => (
          <div key={g.key} className="sidenav-group">
            <p aria-hidden="true">{t(g.key)}</p>
            {g.items.filter((i) => !multi || i.to !== "/videos").map(({ to, label, hint }) => (
              <Link key={to} to={to}
                onPointerEnter={() => warmPage(to)} onFocus={() => warmPage(to)}
                activeOptions={{ exact: to === "/" || (to === "/settings" && path === "/settings/integrations") }} activeProps={{ "aria-current": "page" }} aria-description={hint ? t(hint) : undefined}>
                <PageIcon path={to} />
                {hint ? (
                  // the name stays the link's name; the line under it says what the page does (IMP-040)
                  <span className="nav-two-line">
                    <span>{t(label)}</span>
                    <span aria-hidden="true" className="nav-hint">{t(hint)}</span>
                  </span>
                ) : (
                  t(label)
                )}
                {to === "/review" && pending.data ? <span className="nav-badge tnum">{pending.data.toLocaleString()}</span> : null}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <ProgressDock />
      </div>
      {/* behind the open drawer the page is out of reach for a screen reader too (VIEW-051, audit round 86) */}
      <main ref={main} className="page" id="main" tabIndex={-1} inert={drawer.open || undefined}>
        {!demo && <RecoveryCard onReview={() => setActivityOpen(true)} />}
        <Suspense fallback={null}>
          {!demo && <ApprovalInbox />}
        </Suspense>
        {/* the search page's code may still be on its way: its title and placeholder are already here (SRCH-UI-079) */}
        <Suspense fallback={path === "/search" ? <SearchLoading q={searchQ} title={searchTitle} /> : <div aria-busy="true" />}>
          {demo && !demoPage(path) ? (
            <p className="p-6">{t("studio.demo")} · <Link className="underline" to="/">{t("nav.photos")}</Link></p>
          ) : <Outlet />}
        </Suspense>
      </main>
      {askShown.mounted ? (
        <Suspense fallback={null}>
          <AskPanel open closing={askShown.exiting} local={caps.data?.single_user === true} onClose={() => setAsking(false)} />
        </Suspense>
      ) : null}
      {!demo && <ActivityDrawer open={activity} setOpen={setActivityOpen} />}
    </div>
  );
}

// an address that is no page says so, with the way back (VIEW-100)
const root = createRootRoute({ component: Root, notFoundComponent: NotFound });
const photos = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: PhotosPage,
  // an empty library (no folder added yet) starts with onboarding (04 §8.2)
  beforeLoad: async () => {
    const sources = await api.sources().catch(() => null);
    if (sources !== null && sources.length === 0) throw redirect({ to: "/welcome" });
  },
});
const plan = createRoute({
  getParentRoute: () => root,
  path: "/plans/$planId",
  loader: () => PlanPage.ready(),
  component: function PlanRoute() {
    const { planId } = plan.useParams();
    return <PlanPage planId={planId} />;
  },
});
const reviewRoute = createRoute({
  getParentRoute: () => root,
  path: "/review",
  loader: () => ReviewPage.ready(),
  validateSearch: (s: Record<string, unknown>) => ({ job: typeof s.job === "string" ? s.job : "" }),
  component: function ReviewRoute() {
    const { job } = reviewRoute.useSearch();
    return <ReviewPage jobId={job} />;
  },
});
const duplicatesRoute = createRoute({ getParentRoute: () => root, path: "/duplicates", component: DuplicatesPage, loader: () => DuplicatesPage.ready() });
const modelsRoute = createRoute({ getParentRoute: () => root, path: "/models", component: ModelsPage, loader: () => ModelsPage.ready() });
const modelRoute = createRoute({
  getParentRoute: () => root,
  path: "/models/$modelId",
  loader: () => ModelCard.ready(),
  component: function ModelRoute() {
    const { modelId } = modelRoute.useParams();
    return <ModelCard modelId={modelId} />;
  },
});
const doctorRoute = createRoute({ getParentRoute: () => root, path: "/system/doctor", component: DoctorPage, loader: () => DoctorPage.ready() });
const settingsRoute = createRoute({ getParentRoute: () => root, path: "/settings", component: SettingsPage, loader: () => SettingsPage.ready() });
const integrationsRoute = createRoute({ getParentRoute: () => root, path: "/settings/integrations", component: IntegrationsPage, loader: () => IntegrationsPage.ready() });
const peopleRoute = createRoute({
  getParentRoute: () => root,
  path: "/people",
  loader: async () => void (await Promise.all([PeoplePage.ready(), FindPersonPage.ready()])),
  // ?person= opens that person (from 「照片中的人物」 in the Lightbox, VIEW-021)
  validateSearch: (s: Record<string, unknown>) => ({ person: typeof s.person === "string" ? s.person : undefined }),
  component: function People() {
    const { person } = peopleRoute.useSearch();
    return person ? <FindPersonPage key={person} person={person} /> : <PeoplePage />;
  },
});
const faceReviewRoute = createRoute({ getParentRoute: () => root, path: "/people/review", component: FaceReview, loader: () => FaceReview.ready() });
// one person in the whole library, from a photo, a face on a photo or a known person (07 §4.5)
const findPersonRoute = createRoute({
  getParentRoute: () => root,
  path: "/people/find",
  loader: () => FindPersonPage.ready(),
  validateSearch: (s: Record<string, unknown>): { face?: string; photo?: string; person?: string } => ({
    face: typeof s.face === "string" ? s.face : undefined,
    photo: typeof s.photo === "string" ? s.photo : undefined,
    person: typeof s.person === "string" ? s.person : undefined,
  }),
  component: function FindPerson() {
    const { face, photo, person } = findPersonRoute.useSearch();
    // another face is another search: the page starts again, its viewer closed
    return <FindPersonPage key={visitKey({ face, person })} face={face} photo={photo} person={person} />;
  },
});
// a person's own page (FACE-UI-023): every photo of them, with 「← 人物」 back to the wall
const personRoute = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId",
  loader: () => FindPersonPage.ready(),
  component: function Person() {
    const { personId } = personRoute.useParams();
    return <FindPersonPage key={personId} person={personId} />; // the same page a search ends at (FACE-UI-070)
  },
});
const mapRoute = createRoute({ getParentRoute: () => root, path: "/map", component: MapPage, loader: () => MapPage.ready() });
const albumsRoute = createRoute({ getParentRoute: () => root, path: "/albums", component: AlbumsPage, loader: () => AlbumsPage.ready() });
const albumRoute = createRoute({
  getParentRoute: () => root,
  path: "/albums/$albumId",
  loader: () => AlbumPage.ready(),
  component: function AlbumRoute() {
    const { albumId } = albumRoute.useParams();
    return <AlbumPage albumId={albumId} />;
  },
});
const assistantRoute = createRoute({ getParentRoute: () => root, path: "/settings/assistant", component: AssistantSettingsPage, loader: () => AssistantSettingsPage.ready() });
const faceSettingsRoute = createRoute({ getParentRoute: () => root, path: "/settings/faces", component: FaceSettingsPage, loader: () => FaceSettingsPage.ready() });
const approvalRoute = createRoute({ getParentRoute: () => root, path: "/approvals/$approvalId", component: ApprovalPage, loader: () => ApprovalPage.ready() });
const welcome = createRoute({ getParentRoute: () => root, path: "/welcome", component: Welcome, loader: () => Welcome.ready() });
const VideosPage = lazyPage(() => withLanguage(pages["/videos"]()), (m) => m.VideosPage);
const videos = createRoute({
  getParentRoute: () => root,
  path: "/videos",
  loader: () => VideosPage.ready(),
  validateSearch: (s: Record<string, unknown>): { q?: string; source?: string; from?: string; to?: string; visual?: boolean; date_basis?: string; prepare?: string } => ({
    prepare: typeof s.prepare === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(s.prepare) ? s.prepare : undefined,
    q: typeof s.q === "string" || typeof s.q === "number" ? String(s.q) : undefined,
    source: typeof s.source === "string" ? s.source : undefined,
    from: typeof s.from === "string" ? s.from : undefined,
    to: typeof s.to === "string" ? s.to : undefined,
    date_basis: s.date_basis === undefined ? undefined : typeof s.date_basis === "string" ? s.date_basis : "invalid",
    visual: s.visual === false || s.visual === "false" ? false : undefined,
  }),
  component: function VideosRoute() {
    return <VideosPage {...videos.useSearch()} />;
  },
});
const search = createRoute({
  getParentRoute: () => root,
  path: "/search",
  validateSearch: searchParams,
  component: function SearchRoute() {
    const { q, tag, year, name, title, tags, words } = search.useSearch();
    return <SearchPage q={q} tag={tag} year={year} name={name} title={title} tags={tags} words={words} />;
  },
});
const importRoute = createRoute({ getParentRoute: () => root, path: "/import", component: ImportPage, loader: () => ImportPage.ready() });
const exploreRoute = createRoute({
  getParentRoute: () => root,
  path: "/explore",
  loader: () => ExplorePage.ready(),
  validateSearch: (s: Record<string, unknown>) => ({
    category: typeof s.category === "string" ? s.category : undefined,
    tag: typeof s.tag === "string" ? s.tag : undefined,
  }),
  component: function Explore() {
    const { category, tag } = exploreRoute.useSearch();
    const nav = exploreRoute.useNavigate();
    const initial = category ? { kind: "category" as const, value: category, tag } : tag ? { kind: "tag" as const, value: tag } : null;
    return (
      <ExplorePage
        initial={initial}
        onPick={(p) => void nav({ search: { category: p?.kind === "category" ? p.value : undefined, tag: p?.kind === "tag" ? p.value : p?.tag }, replace: true })}
      />
    );
  },
});
const organize = createRoute({
  getParentRoute: () => root,
  path: "/organize",
  loader: () => OrganizeWizard.ready(),
  component: OrganizeWizard, // the page brings its own frame (SHELL-001)
});

export const router = createRouter({ routeTree: root.addChildren([photos, welcome, importRoute, exploreRoute, organize, plan, reviewRoute, search, videos, duplicatesRoute, modelsRoute, modelRoute, doctorRoute, settingsRoute, integrationsRoute, approvalRoute, peopleRoute, faceReviewRoute, findPersonRoute, personRoute, faceSettingsRoute, assistantRoute, mapRoute, albumsRoute, albumRoute]), parseSearch, stringifySearch });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
