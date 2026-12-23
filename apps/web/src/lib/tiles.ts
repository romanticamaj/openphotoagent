// The photo grids' shared numbers (UX round 156-7, VIEW-123/124): the library, search and 分類 each had a gap, a
// corner and a tile size of their own. The gap and the target heights are here for the grids laid out in script;
// studio.css carries the same values as --tile-gap and --tile-h for the grids laid out in CSS (a test compares them).

/** px between two tiles of one grid; --tile-gap in studio.css */
export const TILE_GAP = 4;
/** the height a tile aims for at each size setting; --tile-h in studio.css */
export const TILE_TARGETS = { comfortable: 240, standard: 180, compact: 120 } as const;
export type TileSize = keyof typeof TILE_TARGETS;

const STORAGE = "opa.photoDensity";

/** The size chosen on this device; anything else in storage is not a size. */
export function storedTileSize(): TileSize {
  try {
    const value = localStorage.getItem(STORAGE);
    if (value === "compact" || value === "comfortable") return value;
  } catch {
    /* use the default when storage is unavailable */
  }
  return "standard";
}

/** The size for every grid of the app: on <html>, where the stylesheet reads it, and kept for the next visit. */
export function applyTileSize(size: TileSize): void {
  document.documentElement.dataset.tileSize = size;
  try {
    localStorage.setItem(STORAGE, size);
  } catch {
    /* keep it for this session */
  }
}
