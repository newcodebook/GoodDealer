import "@gooddealer/ui/tokens.css";
import type { Locale } from "@gooddealer/i18n/admin";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import { AdminApp } from "./app/admin-app";
import { AdminController } from "./app/admin-controller";
import { parseAdminWebEnvironment } from "./app/admin-environment";
import { initialAdminLocale, rememberAdminLocale } from "./app/admin-locale";

const environment = parseAdminWebEnvironment(__GOODDEALER_ADMIN_WEB_ENVIRONMENT__);
const root = document.getElementById("root");
if (root === null) throw new Error("Admin Web root element is missing");

const controller = new AdminController((path, init) => fetch(path, init));

function Root() {
  const [locale, setLocale] = useState<Locale>(() => initialAdminLocale(localStorage, navigator.languages));
  return (
    <AdminApp
      controller={controller}
      locale={locale}
      onLocaleChange={(next) => { rememberAdminLocale(localStorage, next); setLocale(next); }}
      environment={environment}
    />
  );
}

createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
void controller.start();
