import type { Webview } from "vscode";

import { locale, t } from "../../i18n.ts";
import { drawGhost } from "../../pages/ghost.ts";
import { pageHead } from "../../pages/head.ts";
import { iconStyles } from "./styles.ts";
export function iconPage(script: string, expanded: boolean, webview?: Webview) {
  // The side bar has no room to spare for him.
  const ghost = expanded
    ? drawGhost(webview, ["puzzled"], "puzzled")
    : undefined;
  const nonce = crypto.randomUUID();
  const labels = {
    Icons: t("Icons"),
    "Search icons": t("Search icons"),
    "Icon set": t("Icon set"),
    "Loading icons…": t("Loading icons…"),
    "Load more icons": t("Load more icons"),
    Insert: t("Insert"),
    "Copy ID": t("Copy ID"),
    "Searching…": t("Searching…"),
    "No icons found. Try another name or set.": t(
      "No icons found. Try another name or set.",
    ),
    "All sets": t("All sets"),
    "Connect to Home Assistant to browse icons.": t(
      "Connect to Home Assistant to browse icons.",
    ),
    "Loading…": t("Loading…"),
  };
  const messages = encodeURIComponent(JSON.stringify(labels));
  return `<!doctype html>
<html lang="${locale}">${pageHead({ nonce, title: "Home Assistant · " + t("Icons"), style: iconStyles, policy: ` img-src data: ${ghost?.files ?? ""};` })}<body>
<main id="app" data-messages="${messages}" class="${expanded ? "expanded" : ""}">${ghost?.html ?? ""}</main>
<script nonce="${nonce}" src="${script}"></script>
</body></html>`;
}
