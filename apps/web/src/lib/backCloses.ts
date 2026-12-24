// Something opened over a page (the viewer, one-at-a-time confirming) is one step of the browser's history: Back closes
// it and the page under it is still there, with what it held (FACE-UI-048: Back from the viewer went to /people and a
// dropped photo's search was gone). The address does not change, so nothing is searched or drawn again.
import { useEffect, useRef } from "react";

type State = { opaOver?: string } | null;
const over = () => (window.history.state as State)?.opaOver;

export function useBackCloses(open: boolean, name: string, close: () => void): void {
  const now = useRef({ open, close });
  now.current = { open, close };
  useEffect(() => {
    if (!open) return;
    // the router's own keys stay in the state: it reads them on the way back
    if (over() !== name) window.history.pushState({ ...(window.history.state as object | null), opaOver: name }, "");
    const back = () => {
      if (over() !== name && now.current.open) now.current.close();
    };
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      // closed by its own button: the step goes too, or the next Back would do nothing. Not when a link led on from
      // here (the state is the new page's), nor when the effect only ran twice (StrictMode)
      window.setTimeout(() => {
        if (!now.current.open && over() === name) window.history.back();
      }, 0);
    };
  }, [open, name]);
}
