// One line weight and coordinate system across WebView2, WebKit and the browser.
// The surrounding button/link supplies the accessible name.
const paths = {
  photo: "M5 3.5h14A2.5 2.5 0 0 1 21.5 6v12a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 18V6A2.5 2.5 0 0 1 5 3.5ZM3 17l5-5 3 3 5-6 5 6M8 7.3a1.4 1.4 0 1 0 .01 0",
  video: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 5v6l5-3Z",
  albums: "M5 6h14M8 3h8M4 9h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 21H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 9Z",
  grid: "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z",
  people: "M9 4a4 4 0 1 0 0 8 4 4 0 1 0 0-8M2 20a7 5 0 0 1 14 0M16 5a3.5 3.5 0 0 1 0 7m1.5 3a5 5 0 0 1 4.5 5",
  map: "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6 2V5",
  import: "M12 15V3m-4 4 4-4 4 4M4 12l-1 7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2l-1-7",
  folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
  review: "M8 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6M8 12l3 3L21 4",
  copies: "M9 3h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 7v12a2 2 0 0 0 2 2h12",
  model: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
  connect: "m9 15 6-6m-5-2 2-2a5 5 0 1 1 7 7l-2 2M7 10l-2 2a5 5 0 1 0 7 7l2-2",
  heart: "M2 12h5l3-9 4 18 3-9h5",
  settings: "M3 6h3m4 0h11M3 17h11m4 0h3M6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m8 11a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  search: "M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 1 0 0-15ZM16 16l5 5",
  lock: "M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3m-4 4v3",
  spark: "M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9Zm9-2q.5 4 4 4-3.5.5-4 4-.5-3.5-4-4 3.5 0 4-4Z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  check: "m4 12 5 5L20 6",
  x: "M6 6l12 12M6 18 18 6",
  menu: "M3 5h18M3 12h18M3 19h18",
  refresh: "M20 5v6h-6M20 11a8 8 0 1 0-1 5",
  prev: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
  play: "M6 3v18l15-9Z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Zm0 4v5l4 2",
  calendar: "M3 5h18v16H3ZM7 3v4m10-4v4M3 10h18",
  pause: "M8 5v14m8-14v14",
  alert: "M12 3 2 21h20ZM12 10v4m0 3v.5",
  eye: "M2 12q10-15 20 0-10 15-20 0ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
};
export type IconName = keyof typeof paths;
const routes: Record<string, IconName> = {
  "/": "photo", "/videos": "video", "/albums": "albums", "/explore": "grid",
  "/people": "people", "/map": "map", "/import": "import", "/organize": "folder",
  "/review": "review", "/duplicates": "copies", "/models": "model",
  "/settings/integrations": "connect", "/system/doctor": "heart", "/settings": "settings",
};
export function StudioIcon({ name, size = 18, title }: { name: IconName; size?: number; title?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" className="studio-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {title && <title>{title}</title>}
      <path d={paths[name]} />
    </svg>
  );
}
export function PageIcon({ path }: { path: string }) {
  return <StudioIcon name={routes[path] ?? "grid"} />;
}
export function StudioMark() {
  return (
    <svg aria-hidden="true" width="30" height="30" viewBox="0 0 32 32" fill="currentColor" className="studio-mark">
      {[0, 60, 120, 180, 240, 300].map((angle) => (
        <path key={angle} transform={`rotate(${angle} 16 16)`} d="M16 1a15 15 0 0 1 11.9 5.86H15.3l-3 5.18-5.5-7.9A14.94 14.94 0 0 1 16 1Z" />
      ))}
    </svg>
  );
}
