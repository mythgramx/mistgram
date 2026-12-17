import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { migrateLegacyStorage } from "./lib/legacyStorage.ts";
import "file-icons-js/css/style.css";
import "./styles/index.css";

// OpenUI's inspect widget auto-mounts itself on the document in development builds.
// Mistgram has its own devtools, so claim the flag before the renderer is ever imported.
(globalThis as Record<symbol, unknown>)[Symbol.for("openui.devtools.autoMount")] = true;

migrateLegacyStorage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
