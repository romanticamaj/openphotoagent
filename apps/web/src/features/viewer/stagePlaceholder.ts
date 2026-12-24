// The Lightbox's blurred placeholder in the photo's own shape (VIEW-098). A ThumbHash is ~32 px on its long side, so
// its shape is only near the photo's: painted "contain" under the photo it stood out at both sides. Wrapped in an SVG
// of the photo's size and stretched to it, "contain" gives it exactly the photo's box.
export function shapedPlaceholder(ph: string | undefined, w: number | null | undefined, h: number | null | undefined): string | undefined {
  if (!ph || !w || !h || !(w > 0) || !(h > 0) || !/^data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+$/.test(ph)) return ph;
  const svg =
    `%3Csvg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'%3E` +
    `%3Cimage href='${ph}' width='${w}' height='${h}' preserveAspectRatio='none'/%3E%3C/svg%3E`;
  return `data:image/svg+xml;charset=utf-8,${svg}`;
}
