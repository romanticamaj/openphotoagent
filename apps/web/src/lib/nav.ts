import { demoPage, readOnlyDemo } from "./demo";

// Left navigation (ADR-0029): what you have, what you are doing with it, and the machinery.
/** `hint`: one line under the name, where two pages looked alike (IMP-040: 匯入 and 整理) */
export type NavItem = { to: string; label: string; hint?: string };
export type NavSection = { key: string; items: NavItem[] };

export function navSections(faces: boolean): NavSection[] {
  const sections: NavSection[] = [
    {
      key: "nav.groupLibrary",
      items: [
        { to: "/", label: "nav.photos" },
        { to: "/videos", label: "nav.videos" },
        { to: "/albums", label: "nav.albums" }, // ★ and albums (ADR-0041)
        { to: "/explore", label: "nav.explore" },
        ...(faces ? [{ to: "/people", label: "nav.people" }] : []), // appears only once faces are on (07 §4.1; FACE-GATE-001)
        { to: "/map", label: "nav.map" },
      ],
    },
    {
      key: "nav.groupWork",
      items: [
        { to: "/import", label: "nav.import", hint: "nav.importHint" },
        { to: "/organize", label: "nav.organize", hint: "nav.organizeHint" },
        { to: "/review", label: "nav.review" },
        { to: "/duplicates", label: "nav.duplicates" },
      ],
    },
    {
      key: "nav.groupSystem",
      items: [
        { to: "/models", label: "nav.models" },
        { to: "/settings/integrations", label: "nav.integrations" },
        { to: "/system/doctor", label: "nav.doctor" },
        { to: "/settings", label: "nav.settings" },
      ],
    },
  ];
  if (!readOnlyDemo()) return sections;
  return sections.map((g) => ({ ...g, items: g.items.filter((i) => demoPage(i.to)) })).filter((g) => g.items.length);
}
