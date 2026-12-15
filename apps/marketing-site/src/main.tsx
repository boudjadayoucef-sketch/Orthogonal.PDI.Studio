import React from "react";
import { createRoot } from "react-dom/client";
import "./styles/marketing.css";
import { App } from "./App";

const mountNode = document.getElementById("marketing-root");
if (!mountNode) {
  throw new Error("Missing #marketing-root mount element for marketing-site.");
}

createRoot(mountNode).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
