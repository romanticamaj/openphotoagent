// A square tile cut out of a photo towards the face that matched (FACE-UI-047): a centred square cut people at the edge
// of a wide photo in half, and a small face in a group could not be made out at all.
export type Crop = { width: number; height: number; left: number; top: number; box: { left: number; top: number; width: number; height: number } };

/** a face is drawn at least this share of the tile, the photo enlarged at most this much for it */
const SEEN = 0.22;
const MOST = 2;

export function cropToFace([x, y, w, h]: number[], [W, H]: [number, number], side: number): Crop {
  const cover = Math.max(side / W, side / H);
  const face = Math.max(w * W, h * H) * cover;
  const zoom = Math.min(MOST, Math.max(1, face > 0 ? (SEEN * side) / face : 1));
  const width = W * cover * zoom;
  const height = H * cover * zoom;
  const place = (centre: number, size: number) => Math.min(0, Math.max(side - size, side / 2 - centre * size));
  const left = place(x + w / 2, width);
  const top = place(y + h / 2, height);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { width, height, left, top, box: { left: round(left + x * width), top: round(top + y * height), width: round(w * width), height: round(h * height) } };
}
