export const validDay = (d?: string) => {
  if (!d) return true;
  const n = Date.parse(d);
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === d && d >= "0001-01-01" && d < "9999-12-31";
};
// Input dates are local calendar days. Move the upper bound forward one calendar day without introducing DST.
export const nextDay = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
