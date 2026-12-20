import "@ankotti/admin-ui/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AdminProvider, NotificationProvider } from "@ankotti/admin-ui";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount element");
}

createRoot(rootEl).render(
  <StrictMode>
    <AdminProvider
      storageKey="airsend-diy:console"
      palette="ocean"
      pointer="fine"
      nav={{ collapsed: false, hoverExpand: true }}
      defaults={{
        timeZone: "Asia/Shanghai",
        currency: "CNY",
        phoneCountry: "+86",
      }}
    >
      <NotificationProvider>
        <App />
      </NotificationProvider>
    </AdminProvider>
  </StrictMode>,
);
