import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@fontsource-variable/inter";
import "@fontsource-variable/noto-sans-tc";
import { i18nReady } from "./lib/i18n";
import { applyTheme } from "./lib/theme";
import { applyTileSize, storedTileSize } from "./lib/tiles";
import "./styles.css";
import "./studio.css";

try {
  applyTheme(localStorage.getItem("opa.theme") ?? "dark");
} catch {
  /* storage unavailable: follow the system */
}

// the size of photo tiles chosen on this device, for every grid (VIEW-124)
applyTileSize(storedTileSize());

await i18nReady;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
