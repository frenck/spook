import { locale, t } from "../../../../i18n.ts";
import { htmlText, scriptValue } from "../../../../webview-text.ts";
import type { GraphModel } from "./model.ts";

type Group = GraphModel["groups"][number];

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function card(row: Group["rows"][number]) {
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
      ${row.source ? `<button class="source" data-action="source" data-key="${key}" aria-label="${htmlText("Show in YAML for {0}", row.name)}">${htmlText("Show in YAML")}</button>` : ""}
    </div>
  </li>`;
}

function branch(group: Group) {
  return `<section>
    <h2><span>${escape(group.label)}</span> <small>${group.rows.length}</small></h2>
    <ul>${group.rows.map(card).join("")}</ul>
  </section>`;
}

const styles = `
:root {
  --line: var(--vscode-contrastBorder, var(--vscode-tree-indentGuidesActiveStroke, currentColor));
  --accent: var(--vscode-textLink-foreground);
  --muted: var(--vscode-descriptionForeground);
}
body { padding: 0 1rem 2rem; overflow-wrap: anywhere; }
[hidden] { display: none !important; }
button, input {
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid var(--vscode-contrastBorder, transparent);
  border-radius: 4px;
  padding: .4rem .6rem;
  cursor: pointer;
}
button:enabled:hover { background: var(--vscode-toolbar-hoverBackground); }
:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: -2px; }
nav {
  display: flex;
  flex-wrap: wrap;
  gap: .35rem;
  padding: .8rem 0;
  align-items: center;
}
input {
  cursor: text;
  flex: 1 1 14rem;
  min-width: 0;
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border-color: var(--vscode-contrastBorder, var(--vscode-input-border, transparent));
}
input::placeholder { color: var(--vscode-input-placeholderForeground); }
header {
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
  padding: .7rem 1rem;
  border: 1px solid var(--accent);
  border-left-width: 4px;
  background: var(--vscode-textBlockQuote-background);
  border-radius: 6px;
}
h1, h2 { margin: 0; font-size: 1.25em; font-weight: 600; }
code, .detail { display: block; color: var(--muted); margin-top: .25rem; }
code { font: .94em var(--vscode-editor-font-family); }
[aria-disabled=true] { color: var(--vscode-disabledForeground); border-style: dashed; cursor: default; }
.notes, #connection, strong { color: var(--vscode-editorWarning-foreground); }
section { margin-left: .75rem; border-left: 1px solid var(--line); padding-top: 1rem; }
h2 { display: flex; align-items: center; gap: .5rem; font-size: 1.05em; }
h2::before { content: ""; flex: 0 0 1rem; border-top: 1px solid var(--line); }
small {
  color: var(--vscode-badge-foreground);
  background: var(--vscode-badge-background);
  padding: .1em .55em;
  border-radius: 1em;
}
ul {
  list-style: none;
  padding: 0;
  margin: .7rem 0 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr));
}
li { position: relative; border-top: 1px solid var(--line); padding: .8rem 0 .8rem 1rem; }
li::before { content: ""; position: absolute; left: 2rem; top: 0; height: .8rem; border-left: 1px solid var(--line); }
.card {
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  background: var(--vscode-editorWidget-background);
  border: 1px solid var(--vscode-contrastBorder, var(--vscode-widget-border, var(--line)));
  border-radius: 6px;
}
.node { flex: 1; text-align: left; padding: .65rem .8rem; border: 0; overflow-wrap: anywhere; }
.node:disabled { cursor: default; }
.node:enabled:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground); }
.kind { display: block; text-transform: uppercase; letter-spacing: .07em; font-size: .82em; color: var(--accent); margin-bottom: .3rem; }
.retry { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
.source { color: var(--accent); align-self: start; margin: 0 .2rem .2rem; }
@media (max-width: 400px) {
  body { padding-inline: .5rem; }
  section { margin-left: .35rem; }
  li { padding-left: .65rem; }
}
`;

const script = () => `
(() => {
  const vscode = acquireVsCodeApi();
  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    const { action, key } = button.dataset;
    remember(action);
    vscode.postMessage(key === undefined ? { action } : { action, key });
  });

  // Buttons that need the home stay in place without it, and keep the focus.
  window.addEventListener("message", ({ data }) => {
    document.querySelector("#connection").textContent = data.connection;
    for (const button of document.querySelectorAll("button[data-action]"))
      button.setAttribute("aria-disabled", String(data.offline));
  });

  // Every answer is a new page. Bring back the filter, scroll and focus of the
  // same subject.
  const subject = document.body.dataset.subject;
  const saved = vscode.getState();
  const search = document.querySelector("input");
  const remember = pressed =>
    vscode.setState({ subject, query: search?.value ?? "", scroll: window.scrollY, pressed });
  function restore() {
    if (saved?.subject === subject) {
      window.scrollTo(0, saved.scroll);
      if (saved.pressed === "refresh") focusRefresh();
    }
    window.addEventListener("scroll", () => remember());
    vscode.postMessage({ action: "ready" });
  }

  // Whoever went back to the editor in the meantime keeps the focus there.
  function focusRefresh() {
    remember();
    const refresh = document.querySelector("nav [data-action=refresh]");
    const focus = () => refresh.focus({ preventScroll: true });
    if (document.hasFocus()) focus();
    else window.addEventListener("focus", focus, { once: true });
  }

  if (!search) return restore();
  const status = document.querySelector("#matches");
  const branches = Array.from(document.querySelectorAll("section"), section => ({
    section,
    label: section.querySelector("h2 span").textContent.toLowerCase(),
    cards: Array.from(section.querySelectorAll("li"), item => ({
      item,
      text: item.querySelector(".node").textContent.toLowerCase(),
    })),
  }));
  function filter() {
    const query = search.value.trim().toLowerCase();
    let matches = 0;
    for (const { section, label, cards } of branches) {
      let count = 0;
      for (const { item, text } of cards) {
        item.hidden = !label.includes(query) && !text.includes(query);
        if (!item.hidden) count++;
      }
      section.hidden = !count;
      section.querySelector("small").textContent = count;
      matches += count;
    }
    status.textContent = !query ? "" : matches === 1 ? ${scriptValue(t("1 match"))} : matches ? ${scriptValue(t("{0} matches", "{0}"))}.replace("{0}", matches) : ${scriptValue(t("No matching relationships."))};
  }
  search.addEventListener("input", () => {
    filter();
    remember();
  });
  if (saved?.subject === subject && saved.query) {
    search.value = saved.query;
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

// Nothing there, nothing readable and no answer are three different things.
function nothing(coverage: GraphModel["coverage"]) {
  if (coverage === "failed") return "";
  return coverage === "partial"
    ? htmlText("Nothing found in what Spook could read.")
    : htmlText("No relationships found.");
}

export function graphHtml(model: GraphModel, nonce: string): string {
  const token = escape(nonce);
  const groups = model.groups.filter((group) => group.rows.length);
  return `<!doctype html>
<html lang="${escape(locale)}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${token}'; script-src 'nonce-${token}'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>X-ray · ${escape(model.title)}</title>
  <style nonce="${token}">${styles}</style>
</head>
<body data-subject="${escape(model.subtitle)}">
  <nav aria-label="X-ray">
    ${model.back ? `<button data-action="back">← ${htmlText("Back")}</button>` : ""}
    <button data-action="refresh">${htmlText("Refresh")}</button>
    ${model.inspect ? `<button data-action="inspect">${htmlText("Inspect entity")}</button>` : ""}
    ${groups.length ? `<input type="search" aria-label="${htmlText("Filter relationships")}" aria-keyshortcuts="/" placeholder="${htmlText("Filter by name, ID or role (/)")}" />` : ""}
  </nav>
  <main>
    <header>
      <h1>${escape(model.title)}</h1>
      ${model.subtitle ? `<code>${escape(model.subtitle)}</code>` : ""}
    </header>
    <p id="connection" role="status"></p>
    ${model.notes.length ? `<p class="notes">${model.notes.map(escape).join(" ")}</p>` : ""}
    ${model.retry ? `<button class="retry" data-action="refresh">${htmlText("Try Again")}</button>` : ""}
    <div id="matches" role="status">${groups.length ? "" : nothing(model.coverage)}</div>
    ${groups.map(branch).join("")}
  </main>
  <script nonce="${token}">${script()}</script>
</body>
</html>`;
}
