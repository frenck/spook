import { htmlText } from "../../webview-text.ts";
import { locale, t } from "../../i18n.ts";
export function iconPage(
  cspSource: string,
  resource: (file: string) => string,
  expanded: boolean,
) {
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src ${cspSource}; img-src data:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Home Assistant · ${htmlText("Icons")}</title>
<link rel="stylesheet" href="${resource("icons.css")}">
</head><body>
<main id="app" data-messages="${messages}" class="${expanded ? "expanded" : ""}"></main>
<script nonce="${nonce}" src="${resource("icons.js")}"></script>
</body></html>`;
}
