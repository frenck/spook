import type { Webview } from "vscode";

import { locale, t } from "../../../../i18n.ts";
import { drawGhost } from "../../../../pages/ghost.ts";
import { styles } from "../../../../pages/styles.ts";
import { htmlText, scriptValue } from "../../../../webview-text.ts";
import type { SideName } from "../relationships.ts";
import type { GraphModel, GraphRow, GraphSide } from "./model.ts";

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function card(row: GraphRow) {
  const name = escape(row.name);
  const key = escape(row.key);
  const action = row.missing
    ? "disabled"
    : `data-action="open" data-key="${key}"`;
  return `<li>
    <div class="card">
      <button class="node" ${action}>
        <span class="kind">${htmlText(row.kind)}${row.missing ? ` <strong>${htmlText("Missing")}</strong>` : ""}</span>
        <b>${name}</b>
        ${row.id === row.name ? "" : `<code>${escape(row.id)}</code>`}
        ${row.evidence ? `<span class="detail">${escape(row.evidence)}</span>` : ""}
      </button>
      ${row.source ? `<button class="source link" data-action="source" data-key="${key}" aria-label="${htmlText("Show in YAML for {0}", row.name)}">${htmlText("Show in YAML")}</button>` : ""}
    </div>
  </li>`;
}

// A side with one group of the same name needs no second heading.
function group(
  { label, rows }: GraphSide["groups"][number],
  heading: { id: string; repeated: boolean },
) {
  return `<div class="group" data-label="${escape(label)}">
    ${heading.repeated ? "" : `<h3><span id="${heading.id}">${escape(label)}</span> <small>${rows.length}</small></h3>`}
    <ul role="list" aria-labelledby="${heading.id}">${rows.map(card).join("")}</ul>
  </div>`;
}

// Nothing there, nothing readable and no answer are three different things.
function nothing(coverage: GraphSide["coverage"]) {
  if (coverage === "failed") return "";
  const text =
    coverage === "read"
      ? htmlText("No relationships found.")
      : htmlText("Nothing found in what Spook could read.");
  return `<p>${text}</p>`;
}

function column(name: SideName, title: string, side: GraphSide) {
  const groups = side.groups.filter(({ rows }) => rows.length);
  const count = groups.reduce((total, { rows }) => total + rows.length, 0);
  const counted = groups.length > 0 || side.coverage === "read";
  return `<section aria-labelledby="${name}">
    <h2><span id="${name}">${escape(title)}</span>${counted ? ` <small>${count}</small>` : ""}</h2>
    ${side.notes.length ? `<p class="notes">${side.notes.map(escape).join(" ")}</p>` : ""}
    ${side.retry ? `<button data-action="refresh">${htmlText("Try Again")}</button>` : ""}
    ${
      groups.length
        ? groups
            .map((item, index) => {
              const repeated = groups.length === 1 && item.label === title;
              const id = repeated ? name : `${name}-${index}`;
              return group(item, { id, repeated });
            })
            .join("") +
          `<p class="none" hidden>${htmlText("No matching relationships.")}</p>`
        : nothing(side.coverage)
    }
    ${side.coverage === "limited" ? `<p class="detail">${htmlText("Spook only knows the full list for automations and scripts.")}</p>` : ""}
  </section>`;
}

const graphStyles = `
main > nav { margin-bottom: 12px; }
input { flex: 1 1 14rem; }
.status { min-height: 1.5em; margin: 0 0 .8rem; }
.status p { margin: 0; }
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, .85fr) minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
}
/* What it is about stays in sight along a long list. */
header {
  display: block;
  position: sticky;
  top: .8rem;
  padding: .7rem 1rem;
  border: 1px solid var(--accent);
  border-left-width: 4px;
  background: var(--vscode-textBlockQuote-background);
  border-radius: 6px;
}
header .top { flex-wrap: wrap; }
header .top > :first-child { flex: 1 1 12rem; }
header .link { margin: .4rem 0 0 -4px; }
.subject { display: none; margin: 0 0 .4rem; color: inherit; }
code, .detail { display: block; padding: 0; color: var(--muted); background: none; margin-top: .25rem; }
.notes, #connection, strong { color: var(--vscode-editorWarning-foreground); }
h2, h3 { display: flex; align-items: center; gap: .5rem; }
h3 { margin-top: 1.1rem; }
small {
  color: var(--vscode-badge-foreground);
  background: var(--vscode-badge-background);
  padding: .1em .55em;
  border-radius: 1em;
}
ul {
  list-style: none;
  padding: 0;
  margin: .6rem 0 0;
  display: grid;
  gap: .6rem;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
}
.card {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--vscode-editorWidget-background);
  border: 1px solid var(--vscode-contrastBorder, var(--vscode-widget-border, currentColor));
  border-radius: 6px;
}
/* The button is the card itself. */
.node { flex: 1; text-align: start; padding: .65rem .8rem; border: 0; color: inherit; background: none; font-weight: inherit; }
.node:enabled:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground); }
.kind { display: block; text-transform: uppercase; letter-spacing: .07em; font-size: .82em; color: var(--accent); margin-bottom: .3rem; }
.source { align-self: start; margin: 0 .5rem .3rem; }
/* Too narrow for three columns: the same order from top to bottom, with the
   name of what it is about above it. */
@media (max-width: 600px) {
  .columns { grid-template-columns: minmax(0, 1fr); gap: 1.4rem; }
  .subject { display: block; }
  header { position: static; }
}
`;

const script = () => `
(() => {
  const vscode = acquireVsCodeApi();
  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    const { action, key } = button.dataset;
    const { query, scroll } = remember(action);
    vscode.postMessage(action === "open" ? { action, key, query, scroll } : { action, key });
  });

  // Buttons that need the home stay in place without it, and keep the focus.
  window.addEventListener("message", ({ data }) => {
    document.querySelector("#connection").textContent = data.connection;
    for (const button of document.querySelectorAll("button[data-action]"))
      button.setAttribute("aria-disabled", String(data.offline));
  });

  // Every answer is a new page. Bring back the filter, scroll and focus of the
  // same subject. Going back, the extension knows how it was left.
  const { subject, view } = document.body.dataset;
  const saved = vscode.getState();
  const same = saved?.subject === subject;
  const left = same ? saved : view && JSON.parse(view);
  const search = document.querySelector("input");
  function remember(pressed) {
    const state = { subject, query: search?.value ?? "", scroll: window.scrollY, pressed };
    vscode.setState(state);
    return state;
  }
  function restore() {
    if (left) window.scrollTo(0, left.scroll);
    if (!same && left)
      focus(document.querySelector('[data-action=open][data-key="' + left.key + '"]') ?? title());
    else if (!same && saved?.pressed === "open") focus(title());
    else if (same && saved.pressed === "refresh")
      focus(document.querySelector("nav [data-action=refresh]"));
    remember();
    window.addEventListener("scroll", () => remember());
    vscode.postMessage({ action: "ready" });
  }

  // The one that is in sight above the columns or between them.
  function title() {
    const above = document.querySelector(".subject");
    return above.getClientRects().length ? above : document.querySelector("h1");
  }

  // Whoever went back to the editor in the meantime keeps the focus there.
  function focus(target) {
    const take = () => target.focus({ preventScroll: true });
    if (document.hasFocus()) take();
    else window.addEventListener("focus", take, { once: true });
  }

  if (!search) return restore();
  const status = document.querySelector("#matches");
  const columns = Array.from(document.querySelectorAll("section"), section => ({
    count: section.querySelector("h2 small"),
    none: section.querySelector(".none"),
    groups: Array.from(section.querySelectorAll(".group"), group => ({
      group,
      label: group.dataset.label.toLowerCase(),
      count: group.querySelector("h3 small"),
      cards: Array.from(group.querySelectorAll("li"), item => ({
        item,
        text: item.querySelector(".node").textContent.toLowerCase(),
      })),
    })),
  })).filter(({ groups }) => groups.length);
  function filter() {
    const query = search.value.trim().toLowerCase();
    let matches = 0;
    for (const column of columns) {
      let found = 0;
      for (const { group, label, count, cards } of column.groups) {
        let shown = 0;
        for (const { item, text } of cards) {
          item.hidden = !label.includes(query) && !text.includes(query);
          if (!item.hidden) shown++;
        }
        group.hidden = !shown;
        if (count) count.textContent = shown;
        found += shown;
      }
      column.count.textContent = found;
      column.none.hidden = found > 0;
      matches += found;
    }
    status.textContent = !query ? "" : matches === 1 ? ${scriptValue(t("1 match"))} : matches ? ${scriptValue(t("{0} matches", "{0}"))}.replace("{0}", matches) : ${scriptValue(t("No matching relationships."))};
  }
  search.addEventListener("input", () => {
    filter();
    remember();
  });
  if (left?.query) {
    search.value = left.query;
    filter();
  }
  restore();

  document.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === "/" && event.target !== search) {
      event.preventDefault();
      search.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const controls = [search, ...document.querySelectorAll("li:not([hidden]) button[data-action]")];
    const index = controls.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    controls[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  });
})();
`;

function pageHead(
  token: string,
  title: string,
  style: string,
  ghost?: ReturnType<typeof drawGhost>,
) {
  return `<meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${token}'; script-src 'nonce-${token}';${ghost?.policy ?? ""}">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>X-ray · ${escape(title)}</title>
  <style nonce="${token}">${styles}${style}</style>`;
}

// What there is to see until the home told what it knows.
export function readingHtml(title: string, nonce: string, webview?: Webview) {
  const ghost = drawGhost(webview, ["looking"], "looking");
  return `<!doctype html>
<html lang="${escape(locale)}">
<head>
  ${pageHead(escape(nonce), title, "", ghost)}
</head>
<body><main class="wide">
  <div class="nothing"><p role="status">${htmlText("Reading relationships…")}</p>${ghost.html}</div>
</main></body>
</html>`;
}

export function graphHtml(
  model: GraphModel,
  nonce: string,
  webview?: Webview,
): string {
  const token = escape(nonce);
  const sides = [model.uses, model.usedBy];
  const filter = sides.some(({ groups }) =>
    groups.some(({ rows }) => rows.length),
  );
  // Only when all of it was read, there is really nothing.
  const ghost =
    !filter && sides.every(({ coverage }) => coverage === "read")
      ? drawGhost(webview, ["asleep"], "asleep")
      : undefined;
  const view = model.view
    ? ` data-view="${escape(JSON.stringify(model.view))}"`
    : "";
  return `<!doctype html>
<html lang="${escape(locale)}">
<head>
  ${pageHead(token, model.title, graphStyles, ghost)}
</head>
<body data-subject="${escape(model.subtitle)}"${view}>
  <main class="wide">
  <nav aria-label="X-ray">
    ${model.back ? `<button data-action="back">← ${htmlText("Back")}</button>` : ""}
    <button data-action="refresh">${htmlText("Refresh")}</button>
    ${model.inspect ? `<button data-action="inspect">${htmlText("Inspect entity")}</button>` : ""}
    ${filter ? `<input type="search" aria-label="${htmlText("Filter relationships")}" aria-keyshortcuts="/" placeholder="${htmlText("Filter by name, ID or role (/)")}" />` : ""}
  </nav>
    <p class="subject title" tabindex="-1">${escape(model.title)}</p>
    <div class="status">
      <p id="connection" role="status"></p>
      <p id="matches" role="status"></p>
    </div>
    <div class="columns">
      ${column("uses", t("Uses"), model.uses)}
      <header>
        <h1 tabindex="-1">${escape(model.title)}</h1>
        <div class="top"><div>
          ${model.subtitle ? `<code>${escape(model.subtitle)}</code>` : ""}
          ${model.panel ? `<button class="link" data-action="panel">${htmlText("Open in Spook’s X-ray")}</button>` : ""}
        </div>${ghost?.html ?? ""}</div>
      </header>
      ${column("usedBy", t("Used by"), model.usedBy)}
    </div>
  </main>
  <script nonce="${token}">${script()}</script>
</body>
</html>`;
}
