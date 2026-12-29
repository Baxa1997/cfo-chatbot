import "@fontsource-variable/manrope";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App.tsx";
import { I18nProvider } from "./i18n.tsx";
import "./styles.css";
import { NotifyProvider } from "./ui.tsx";

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <I18nProvider>
      <NotifyProvider>
        <App />
      </NotifyProvider>
    </I18nProvider>
  </BrowserRouter>,
);
