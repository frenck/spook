import type { Webview } from "vscode";

import { locale, t } from "../../i18n.ts";
import { drawGhost } from "../../pages/ghost.ts";
import { styles } from "../../pages/styles.ts";
import { htmlText } from "../../webview-text.ts";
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
<html lang="${locale}"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data: ${ghost?.files ?? ""};">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Home Assistant · ${htmlText("Icons")}</title>
<style nonce="${nonce}">${styles}${iconStyles}</style>
</head><body>
<main id="app" data-messages="${messages}" class="${expanded ? "expanded" : ""}">${ghost?.html ?? ""}</main>
<script nonce="${nonce}" src="${script}"></script>
</body></html>`;
}
