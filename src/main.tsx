import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fortawesome/fontawesome-free/css/all.min.css";
import "./styles/index.css";
import App from "./app/App";
import { AppErrorBoundary } from "./app/providers";
import { ProductivitySuiteWindow } from "./features/apps/ProductivitySuiteWindow";

window.addEventListener("error", (event) => {
  console.error("Unhandled window error", event.error ?? event.message);
});

window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection", event.reason);
});

const windowKind = new URLSearchParams(window.location.search).get("window");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      {windowKind === "studio" ? <ProductivitySuiteWindow /> : <App />}
    </AppErrorBoundary>
  </React.StrictMode>,
);
