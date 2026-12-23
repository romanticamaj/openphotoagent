const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Text somebody else wrote, on a page a person decides on: nothing invisible, no reversed order (MCP-UI-008). */
export const plain = (s: string | null | undefined) => (s ?? "").replace(UNSEEN, "");
