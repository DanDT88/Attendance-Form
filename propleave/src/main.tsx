import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root")!;

async function start() {
  if (import.meta.env.VITE_DEMO) {
    // The demo builds its database in the browser first (a few seconds).
    root.innerHTML =
      '<div class="login"><div class="login-card"><h1>Prop Leave</h1><p class="muted">Starting the demo…</p></div></div>';
    const { demoReady } = await import("./demo/client");
    await demoReady.catch((error) => {
      root.innerHTML = "";
      throw error;
    });
    root.innerHTML = "";
  }
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start().catch((error: Error) => {
  root.textContent = `Could not start: ${error.message}`;
});

if (!import.meta.env.VITE_DEMO && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
