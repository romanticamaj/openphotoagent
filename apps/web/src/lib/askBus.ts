// A page can open the assistant before its chunk has loaded (ASK-UI-020/021).
// Keep IDs in memory, attached to this one request. A later request always replaces them.
import { useEffect, useRef } from "react";

const EVENT = "opa:ask";
export type AskRequest = string | { photoIds: string[] };
let pending: AskRequest | null = null;

function send(request: AskRequest) {
  pending = request;
  window.dispatchEvent(new CustomEvent<AskRequest>(EVENT, { detail: request }));
}

export function askAbout(question: string) { send(question); }

export function askToCopy(ids: string[]) {
  if (ids.length && ids.length <= 1000) send({ photoIds: [...ids] });
}

export function takePendingAsk(): AskRequest | null {
  const q = pending;
  pending = null;
  return q;
}

export function useAskRequest(on: (request: AskRequest) => void, take = true): void {
  const ref = useRef(on);
  ref.current = on;
  useEffect(() => {
    const h = (e: Event) => {
      if (take) pending = null;
      ref.current((e as CustomEvent<AskRequest>).detail);
    };
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, [take]);
}
