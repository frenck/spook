import type { Webview } from "vscode";

import { locale } from "../../../i18n.ts";
import { drawGhost } from "../../../pages/ghost.ts";
import { styles } from "../../../pages/styles.ts";
import { escape, htmlText } from "../../../webview-text.ts";

// What somebody should know about a line before they save.
export type Remark = { lines: number[]; where: string; text: string };

export type MakePage =
  | {
      state: "ready";
      name: string;
      text: string;
      // Whether Home Assistant looked, or only Spook.
      checked: string;
      secrets: Remark[];
      left: Remark[];
      fixed: Remark[];
      // Why it cannot go to the home, and what to do then.
      notSaved?: string[];
    }
  | {
      state: "saved";
      name: string;
      file: string;
      notes: string[];
      // What it is used for now, when it can use the new blueprint.
      use?: { label: string; about: string };
      canOpen: boolean;
    };

export type MakeAction = "save" | "document" | "cancel" | "use" | "open";

function button(action: MakeAction, label: string, main = false) {
  return `<button data-action="${action}"${main ? ' class="primary"' : ""}>${label}</button>`;
}

function remarks(rows: Remark[]) {
  return `<ul>${rows
    .map(
      ({ lines, where, text }) =>
        `<li><button class="link" data-line="${lines[0]}">${escape(where)}</button> ${escape(text)}</li>`,
    )
    .join("")}</ul>`;
}

function section(title: string, about: string, rows: Remark[]) {
  if (!rows.length) return "";
  return `<section><h2>${title}</h2><p>${about}</p>${remarks(rows)}</section>`;
}

// Each line can be gone to, by who selects a remark about it.
function yamlLines(text: string, marked: ReadonlySet<number>) {
  return text
    .trimEnd()
    .split("\n")
    .map((line, index) => {
      const number = index + 1;
      const mark = marked.has(number) ? ' class="marked"' : "";
      return `<span id="line-${number}" tabindex="-1"${mark}><i aria-hidden="true">${number}</i>${escape(line)}\n</span>`;
    })
    .join("");
}

function ready(page: Extract<MakePage, { state: "ready" }>) {
  const { name, text, checked, secrets, left, fixed, notSaved } = page;
  const all = [...secrets, ...left, ...fixed];
  const marked = new Set(all.flatMap(({ lines }) => lines));
  const asDocument = htmlText("Open as a Document");
  return `<h1 id="heading" tabindex="-1" dir="auto">${escape(name)}</h1>
<p>${escape(checked)}</p>
${
  secrets.length
    ? `<div class="warning-note"><h2>${htmlText("Look at this first")}</h2>${remarks(secrets)}</div>`
    : ""
}
${(notSaved ?? []).map((line) => `<p class="aside">${escape(line)}</p>`).join("")}
<nav aria-label="${htmlText("Actions")}">
${notSaved ? "" : button("save", htmlText("Save…"), true)}
${button("document", asDocument, !!notSaved)}
${button("cancel", htmlText("Cancel"))}
</nav>
${section(
  htmlText("Not changed by Spook"),
  htmlText(
    "These places still have what became an input. They stay the way they are until somebody changes them by hand.",
  ),
  left,
)}
${section(
  htmlText("Only in your home"),
  htmlText(
    "This stays in the blueprint the way it is. Fine when it is only for you. Somebody else has to change it.",
  ),
  fixed,
)}
<section><h2 id="yaml">${htmlText("The blueprint")}</h2>
<pre class="yaml" tabindex="0" role="region" aria-labelledby="yaml" dir="ltr">${yamlLines(text, marked)}</pre></section>`;
}

function saved(
  page: Extract<MakePage, { state: "saved" }>,
  webview: Webview | undefined,
) {
  const { name, file, notes, use, canOpen } = page;
  const ghost = drawGhost(webview, ["celebrating"], "celebrating");
  const html = `<div class="top"><div>
<h1 id="heading" tabindex="-1">${htmlText("Your blueprint is saved")}</h1>
<p dir="auto">${escape(name)}</p></div>${ghost.html}</div>
<p><code dir="ltr">${escape(file)}</code></p>
${notes.map((note) => `<p>${escape(note)}</p>`).join("")}
${use ? `<p>${escape(use.about)}</p>` : ""}
<nav aria-label="${htmlText("Actions")}">
${use ? button("use", escape(use.label), true) : ""}
${canOpen ? button("open", htmlText("Open the Blueprint"), !use) : ""}
${button("cancel", htmlText("Close"))}
</nav>`;
  return { html, policy: ghost.policy };
}

export function makePage(home: string, page: MakePage, webview?: Webview) {
  const nonce = crypto.randomUUID();
  const { html, policy } =
    page.state === "ready"
      ? { html: ready(page), policy: "" }
      : saved(page, webview);
  return `<!doctype html>
<html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlText("New Blueprint")}</title>
<style nonce="${nonce}">${styles}${pageStyles}</style></head>
<body><main>
${home && `<header><div class="kicker">${escape(home)}</div></header>`}
${html}
</main><script nonce="${nonce}">
const api=acquireVsCodeApi();
// Never take the focus from another editor. It may come back later.
const start=()=>document.getElementById("heading").focus();
if(document.hasFocus())start();
else addEventListener("focus",start,{once:true});
document.addEventListener("click",event=>{
  const button=event.target.closest("button");
  if(!button)return;
  const {line,action}=button.dataset;
  if(action)return api.postMessage(action);
  const row=document.getElementById("line-"+line);
  row.scrollIntoView({block:"center"});
  row.focus({preventScroll:true});
});
</script></body></html>`;
}

const pageStyles = `
h1{margin-top:14px}
nav{margin:22px 0}
ul{margin:10px 0 0;padding-left:1.4em}
li{padding:4px 0}
.warning-note{margin-top:18px}
.yaml{white-space:pre;overflow-x:auto}
.yaml span{display:block;min-width:max-content}
.yaml i{display:inline-block;width:2.6em;margin-right:1em;text-align:end;font-style:normal;color:var(--muted);user-select:none}
.yaml .marked{background:var(--vscode-editor-findMatchHighlightBackground,var(--tint))}
.yaml span:focus{outline:1px solid var(--vscode-focusBorder)}
`;
