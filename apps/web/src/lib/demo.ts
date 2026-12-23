// Supplied only by the temporary loopback demo. The server enforces its own allowlist.
export function readOnlyDemo() {
  return typeof document !== "undefined" && document.documentElement.dataset.opaDemo === "readonly";
}

export function demoPage(path: string) {
  return ["/", "/videos", "/explore", "/search"].includes(path);
}

export function demoRequest(method: string, path: string, body: unknown) {
  if (method === "GET") return true;
  if (method !== "POST") return false;
  if (path === "/search" || path === "/search/visual-suggestions") return true;
  return path === "/preflight" && JSON.stringify(body) === JSON.stringify({ action: "search", params: {} });
}
