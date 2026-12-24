import type { Webview } from "vscode";
import { locale } from "../../../i18n.ts";
import { htmlText } from "../../../webview-text.ts";
import { homeAssistantLogo } from "../../../home-assistant-logo.ts";
import { drawGhost } from "../../../pages/ghost.ts";
import { styles } from "../../../pages/styles.ts";
import type { Leaf } from "../tree/inventory.ts";
import { chartScript, chartStyles } from "./chart.ts";
import { interactions, inspectionStyles } from "./page-ui.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function page(
  home: string,
  title: string,
  id: string,
  leaves: Leaf[],
  device: boolean,
  folders: boolean,
  location: string,
  webview?: Webview,
) {
  const nonce = crypto.randomUUID();
  const leaf = leaves[0];
  const copy = device ? htmlText("Copy device ID") : htmlText("Copy entity ID");
  const description = htmlText(
    "Direct references in saved Home Assistant items. Files and unpublished drafts are excluded.",
  );
  const definition =
    !device &&
    (/^(automation|script)\./.test(id) ||
      (leaf.source && folders && leaf.source !== "helper"));
  // A device without entities has nothing to show, and that is fine.
  const ghost =
    device && !leaves.length
      ? drawGhost(webview, ["asleep"], "asleep")
      : undefined;
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';${ghost?.policy ?? ""}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style nonce="${nonce}">${styles}${inspectionStyles}${chartStyles}</style></head>
<body><main>
<header><div class="kicker">${device ? htmlText("Device") : htmlText("Entity")} · <span id="home-name">${escape(home)}</span></div><div role="status" id="status">${htmlText("Connecting…")}</div></header>
<div class="hero"><div class="identity"><h1>${escape(title)}</h1>
${location ? `<div class="location">${escape(location)}</div>` : ""}
<div class="id"><code>${escape(id)}</code>
<button class="copy link" data-action="copy" title="${copy}" aria-label="${copy}"><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="7" y="7" width="10" height="11" rx="2"/><path d="M4.5 13h-1A1.5 1.5 0 0 1 2 11.5v-8A1.5 1.5 0 0 1 3.5 2h8A1.5 1.5 0 0 1 13 3.5V5"/></svg></button></div></div>
${device ? "" : '<strong id="state"></strong>'}</div>
<nav class="tabs"><div role="tablist" aria-label="${device ? htmlText("Inspect device") : htmlText("Inspect entity")}">
<button class="tab" role="tab" id="overview-tab" aria-controls="overview" aria-selected="true">${htmlText("Overview")}</button>
<button class="tab" role="tab" id="usage-tab" title="${description}" aria-controls="usage" aria-selected="false" tabindex="-1">${htmlText("Used in")} <span id="usage-count" hidden></span></button></div>
<span></span>
${device ? "" : `<button data-action="watch" id="watch">${htmlText("Watch")}</button>`}
<button data-action="home">Home Assistant</button></nav>
<template id="logo">${homeAssistantLogo}</template><template id="fallback"><svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12" fill-rule="evenodd"/></svg></template>
<section id="overview" role="tabpanel" aria-labelledby="overview-tab">
${
  device
    ? `<h2>${htmlText("Entities")} · ${leaves.length}</h2>
${leaves.map((item, i) => `<button class="row member" data-index="${i}"><i class="symbol" aria-hidden="true"><svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12" fill-rule="evenodd"/></svg></i><span>${escape(item.name)}<small>${escape(item.id)}</small></span><b></b></button>`).join("") || `<div class="nothing"><p>${htmlText("No entities registered.")}</p>${ghost?.html}</div>`}`
    : `
<header><h2>${htmlText("History")}</h2><div class="range" role="group" aria-label="${htmlText("History period")}">
${[1, 3, 24].map((h) => `<button class="small pick" data-hours="${h}" aria-pressed="${h === 3}">${h}h</button>`).join("")}</div></header>
<div id="chart">${htmlText("Loading history…")}</div><small id="limit" role="status"></small>
<div class="columns"><section><h2>${htmlText("Details")}</h2><dl id="facts"></dl></section>
<section><header><h2>${htmlText("Attributes")}</h2><input id="filter" type="search" placeholder="${htmlText("Filter")}" aria-label="${htmlText("Filter attributes")}"></header>
<dl id="attributes"></dl><p id="empty" role="status"></p></section></div>
<nav aria-label="${htmlText("Entity tools")}">
${definition ? `<button data-action="definition">${htmlText("Open definition")}</button>` : ""}
${leaf.source === "helper" ? `<button id="manage-helper" data-action="helper" hidden>${htmlText("Manage helper")}</button>${folders ? `<button id="helper-definition" data-action="definition" hidden>${htmlText("Open definition")}</button>` : ""}` : ""}
<button data-action="graph">${htmlText("X-ray graph")}</button>
<button data-action="reveal">${htmlText("Reveal in sidebar")}</button>
<button data-action="state" id="copy-state" disabled>${htmlText("Copy state")}</button>
<button data-action="template">${htmlText("Copy state template")}</button>
</nav>`
}
</section>
<section id="usage" role="tabpanel" aria-labelledby="usage-tab" hidden>
<header><h2>${htmlText("Saved references")}</h2><button data-action="usage">${htmlText("Refresh")}</button></header>
<p>${description}</p>
<p id="summary" role="status">${htmlText("Finding references…")}</p><div id="matches"></div>
${device ? "" : `<nav>${folders ? `<button data-action="local">${htmlText("Find references in folder…")}</button>` : ""}<button data-action="runs">${htmlText("Find runs that used this entity…")}</button></nav>`}
</section>
</main>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();
${device ? "" : chartScript()}
${interactions()}
</script></body></html>`;
}
