/** Where this tab keeps the videos that are ticked, until they are copied. */
export const CHOSEN = "opa.videos.chosen";

export function forgetChosen() {
  try {
    sessionStorage.removeItem(CHOSEN);
  } catch { /* private mode: nothing was kept */ }
}
