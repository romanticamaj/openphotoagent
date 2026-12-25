// Which countries the photos were taken in (MAP-023). Without the street map there is no name anywhere on the page: an
// outline and two circles do not say 日本. Worked out here from the borders the map draws, so nothing leaves the machine.
type Point = { lat: number; lon: number };
export type CountryPhotos = { name: string; count: number; bbox: [number, number, number, number] };

const NEAR = 0.35; // degrees: harbours and beaches fall outside the simplified coast
const CELL = 20; // photos within 1/20 of a degree share an answer

type Shape = { name: string; rings: number[][][]; box: [number, number, number, number] };

function shapes(fc: GeoJSON.FeatureCollection): Shape[] {
  return fc.features.flatMap((f) => {
    const g = f.geometry;
    const polys = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [];
    const name = String((f.properties as { name?: string } | null)?.name ?? "");
    return polys.map((rings) => {
      const box: Shape["box"] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of rings[0]) {
        if (x < box[0]) box[0] = x;
        if (y < box[1]) box[1] = y;
        if (x > box[2]) box[2] = x;
        if (y > box[3]) box[3] = y;
      }
      return { name, rings, box };
    });
  });
}

function inside(ring: number[][], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
  }
  return hit;
}

function toEdge(ring: number[][], x: number, y: number): number {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1];
    const dx = ring[i][0] - ax;
    const dy = ring[i][1] - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx - x, ay + t * dy - y));
  }
  return best;
}

export function photosByCountry(fc: GeoJSON.FeatureCollection, points: Point[]): CountryPhotos[] {
  const all = shapes(fc);
  const known = new Map<string, string | null>();
  const where = (x: number, y: number): string | null => {
    const near = all.filter(({ box: [w, s, e, n] }) => x >= w - NEAR && x <= e + NEAR && y >= s - NEAR && y <= n + NEAR);
    const home = near.find((c) => inside(c.rings[0], x, y) && !c.rings.slice(1).some((hole) => inside(hole, x, y)));
    if (home) return home.name;
    let best: [number, string | null] = [NEAR, null];
    for (const c of near) {
      const d = toEdge(c.rings[0], x, y);
      if (d < best[0]) best = [d, c.name];
    }
    return best[1];
  };
  const out = new Map<string, CountryPhotos>();
  for (const { lat, lon } of points) {
    const key = `${Math.round(lat * CELL)}:${Math.round(lon * CELL)}`;
    if (!known.has(key)) known.set(key, where(lon, lat));
    const name = known.get(key);
    if (!name) continue;
    const c = out.get(name);
    if (!c) out.set(name, { name, count: 1, bbox: [lon, lat, lon, lat] });
    else {
      c.count += 1;
      c.bbox = [Math.min(c.bbox[0], lon), Math.min(c.bbox[1], lat), Math.max(c.bbox[2], lon), Math.max(c.bbox[3], lat)];
    }
  }
  return [...out.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// the borders name countries in English; the browser knows the names in every language, by code
const LONG: Record<string, string> = { "United States of America": "US" };
let codes: Map<string, string> | null = null;

function codeOf(english: string): string | undefined {
  if (!codes) {
    codes = new Map(Object.entries(LONG));
    const names = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const a of letters) for (const b of letters) {
      const n = names.of(a + b);
      if (n && !codes.has(n)) codes.set(n, a + b);
    }
  }
  return codes.get(english);
}

export function countryName(english: string, lang: string): string {
  const code = codeOf(english);
  return (code && new Intl.DisplayNames(lang, { type: "region" }).of(code)) || english;
}
