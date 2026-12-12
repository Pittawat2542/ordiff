import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadRoute } from "./routes";
import { installVisibilityHandling } from "./lib/visibility";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./style.css";
import "./feedback.css";
import "./motion.css";

const stopVisibilityHandling = installVisibilityHandling();
if (import.meta.hot) import.meta.hot.dispose(stopVisibilityHandling);

const root = createRoot(document.getElementById("root")!);
void loadRoute(window.location.pathname).then(
  (Page) =>
    root.render(
      <StrictMode>
        <Page />
      </StrictMode>,
    ),
  () =>
    root.render(
      <p role="alert">
        Could not load Ordiff. <a href="">Reload</a>
      </p>,
    ),
);
