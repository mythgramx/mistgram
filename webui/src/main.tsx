import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { migrateLegacyStorage } from "./lib/legacyStorage.ts";
import "file-icons-js/css/style.css";
import "./styles/index.css";

migrateLegacyStorage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
