import type { Webview } from "vscode";
import { drawGhost } from "../../pages/ghost.ts";
import { styles } from "../../pages/styles.ts";
import type { RepairStep } from "./repair-flow.ts";
import { htmlText } from "../../webview-text.ts";
import { countText, locale } from "../../i18n.ts";
import { locationLabel } from "./locations.ts";
import {
  logSeverity,
  stamp,
  severityLabel,
  levelLabel,
} from "./diagnostics-model.ts";
import type { Node } from "./diagnostics-tree.ts";

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Only format text. Integrations cannot supply HTML, images or clickable URLs.
function inline(text: string) {
  return escape(text).replace(
    /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\[\]\n]+)\]\(\/[^)\n]*\)/g,
    (_, code, bold, label) =>
      code ? `<code>${code}</code>` : `<strong>${bold ?? label}</strong>`,
  );
}

function paragraphs(text: string) {
  const blocks: string[] = [];
  let list = false;
  for (const line of text.split(/\r?\n/)) {
    const item = /^\s*[-*] +(.+)/.exec(line);
    if (item && !list) blocks.push("<ul>");
    if (!item && list) blocks.push("</ul>");
    list = !!item;
    if (item) blocks.push(`<li>${inline(item[1])}</li>`);
    else if (line.trim()) blocks.push(`<p>${inline(line)}</p>`);
  }
  if (list) blocks.push("</ul>");
  return blocks.join("");
}

function field(label: string, value?: string) {
  return value ? `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>` : "";
}

const icons = {
  repair: "M6 4a6 6 0 0 0 7 8l7 7-2 2-7-7A6 6 0 0 1 4 6l4 4 2-2z",
  submit: "M4 12l5 5L20 6",
  cancel: "M6 6l12 12M18 6L6 18",
  document: "M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h6",
  yaml: "M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18",
  copilot:
    "M10 4c0 6-2 9-8 9 6 0 8 3 8 9 0-6 2-9 8-9-6 0-8-3-8-9z M19 2v6 M16 5h6",
  home: "M3 9h18 M3 5h18v15H3z M6 7h.1 M9 7h.1",
  learn: "M14 3h7v7 M21 3L10 14 M10 5H4v15h15v-6",
};

type Action = keyof typeof icons;

// The likely next step. Once a repair is over there is none, and one that Spook
// cannot show goes on in Home Assistant.
function nextStep(offered: Action[], flow?: RepairStep): Action | undefined {
  if (flow?.finished) return;
  if (flow?.fallback) return "home";
  const order: Action[] = ["submit", "repair", "document", "yaml"];
  return order.find((name) => offered.includes(name));
}

function button(name: Action, label: string, main: boolean) {
  return `<button data-action="${name}"${main ? ' class="primary"' : ""}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>${label}</button>`;
}

function attribute(value: unknown) {
  return escape(
    typeof value === "string" || typeof value === "number" ? String(value) : "",
  ).replaceAll('"', "&quot;");
}
function form(step: RepairStep) {
  if (step.fallback)
    return (
      '<p class="flow" role="status" tabindex="-1">' +
      htmlText("Continue in Home Assistant") +
      "</p>"
    );
  const fields = (step.fields ?? []).map((field) => {
    if (field.key === "next_step_id" && field.options) {
      return (
        "<fieldset><legend>" +
        escape(field.label) +
        "</legend>" +
        field.options
          .map(
            (option) =>
              '<label class="choice"><input type="radio" name="choice" value="' +
              attribute(option.value) +
              '" required>' +
              escape(option.label) +
              "</label>",
          )
          .join("") +
        "</fieldset>"
      );
    }
    const required =
      field.required && field.type !== "checkbox" ? " required" : "";
    const value = attribute(field.initial);
    const input = field.options
      ? "<select" +
        required +
        '><option value=""></option>' +
        field.options
          .map(
            (option) =>
              '<option value="' +
              attribute(option.value) +
              '"' +
              (option.value === field.initial ? " selected" : "") +
              ">" +
              escape(option.label) +
              "</option>",
          )
          .join("") +
        "</select>"
      : '<input type="' +
        field.type +
        '"' +
        required +
        (field.type === "checkbox"
          ? field.initial === true
            ? " checked"
            : ""
          : ' value="' + value + '"') +
        (field.type === "number"
          ? ' min="' +
            attribute(field.min) +
            '" max="' +
            attribute(field.max) +
            '" step="' +
            attribute(field.step ?? "any") +
            '"'
          : "") +
        ">";
    return (
      "<label>" +
      escape(field.label) +
      (required ? " *" : "") +
      input +
      (field.help ? "<small>" + inline(field.help) + "</small>" : "") +
      "</label>"
    );
  });
  return (
    '<div class="flow" role="status" tabindex="-1">' +
    (step.title ? "<h2>" + inline(step.title) + "</h2>" : "") +
    paragraphs(step.description ?? "") +
    (step.errors ?? [])
      .map((error) => '<p role="alert">' + inline(error) + "</p>")
      .join("") +
    fields.join("") +
    "</div>"
  );
}

export function detailHtml(
  row: NonNullable<Node["row"]>,
  linked: boolean,
  version: number,
  showDocument = false,
  showCopilot = false,
  location?: string,
  flow?: RepairStep,
  // Somebody did something on the page before this one, in the same repair.
  answered = false,
  webview?: Webview,
) {
  const nonce = crypto.randomUUID();
  const repair = row.type === "repair" ? row.item : undefined;
  const log = row.type === "log" ? row.item : undefined;
  const severity =
    row.type === "repair" ? row.item.severity : logSeverity(row.item.level);
  const primary = log?.messages[0] ?? "";
  const short =
    primary.length <= 120 && !primary.includes("\n") && primary.trim();
  const title =
    row.type === "repair"
      ? inline(row.item.title)
      : escape(short || row.item.logger);
  const body =
    row.type === "repair"
      ? paragraphs(row.item.description ?? "")
      : row.item.messages
          .slice(short ? 1 : 0)
          .map((message) => `<pre>${escape(message)}</pre>`)
          .join("");
  const fields =
    row.type === "repair"
      ? [
          field(htmlText("Integration"), row.item.domain),
          field(htmlText("Issue ID"), row.item.issueId),
          field(htmlText("Created"), stamp(row.item.created)),
          field(htmlText("Breaks in"), row.item.breaksIn),
          field(
            htmlText("Fixable in Home Assistant"),
            row.item.fixable ? htmlText("Yes") : htmlText("No"),
          ),
          field(
            htmlText("Ignored"),
            row.item.ignored ? htmlText("Yes") : htmlText("No"),
          ),
          field(
            htmlText("Configuration"),
            row.item.location && locationLabel(row.item.location),
          ),
        ]
      : [
          field(htmlText("Logger"), row.item.logger),
          field(htmlText("Source"), row.item.source),
          field(htmlText("First seen"), stamp(row.item.first)),
          field(htmlText("Last seen"), stamp(row.item.last)),
          field(htmlText("Occurrences"), row.item.count.toLocaleString(locale)),
        ];
  const buttons: [Action, string][] = [];
  if (flow?.submit)
    buttons.push(
      ["submit", escape(flow.submit)],
      ["cancel", htmlText("Cancel")],
    );
  else if (flow && !flow.finished && !flow.fallback)
    buttons.push(["repair", htmlText("Start repair")]);
  if (showDocument && repair?.document)
    buttons.push([
      "document",
      {
        automation: htmlText("Open automation in VS Code"),
        script: htmlText("Open script in VS Code"),
        dashboard: htmlText("Open dashboard in VS Code"),
        scene: htmlText("Open scene in VS Code"),
      }[repair.document.kind],
    ]);
  if (linked)
    buttons.push([
      "yaml",
      repair?.location?.line === 1
        ? htmlText("Open {0}", repair.location.path)
        : htmlText("Open Reported YAML"),
    ]);
  const main = nextStep(
    buttons.map(([name]) => name),
    flow,
  );
  const ghost = flow?.done
    ? drawGhost(webview, ["celebrating"], "celebrating")
    : undefined;
  // The whole page is new. Go on where they were, at the step that came next.
  const next =
    flow?.submit || flow?.finished || flow?.fallback
      ? ".flow"
      : "[data-action=repair]";
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';${ghost?.policy ?? ""}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">${styles}${detailStyles}</style></head>
<body><main class="${severity}">
<header><span class="severity"><svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
${severity === "warning" ? '<path d="M10 2 19 18H1Z"/>' : '<circle cx="10" cy="10" r="8"/>'}
${severity === "note" ? '<path d="M10 9v5m0-8.5V7"/>' : '<path d="M10 7v5m0 1.5V15"/>'}</svg>${escape(log ? levelLabel(log.level) : severityLabel(severity))}</span>
${severity === "note" ? "" : `<span>${repair ? htmlText("Repair") : htmlText("Log entry")}</span>`}
<span>${escape(row.type === "repair" ? row.item.domain : (row.item.integration ?? row.item.logger))}</span>
${repair?.ignored ? `<span>${htmlText("Ignored")}</span>` : ""}
${log ? `<span>${escape(countText(log.count, "{0} occurrence", "{0} occurrences"))}</span>` : ""}
</header>
<h1 dir="auto">${title}</h1>
<article>${body}</article>
${flow ? `<div class="top">${form(flow)}${ghost?.html ?? ""}</div>` : ""}
<nav aria-label="${htmlText("Actions")}">
${buttons.map(([name, label]) => button(name, label, name === main)).join("")}
${location && linked ? `<code dir="auto">${escape(location)}</code>` : ""}
${showCopilot && !flow?.submit && !flow?.finished ? button("copilot", htmlText("Fix with Copilot…"), false) : ""}
${button("home", repair ? htmlText("Open Repairs in Home Assistant") : htmlText("Open Logs in Home Assistant"), main === "home")}
${repair?.link ? button("learn", htmlText("Learn more"), false) : ""}
</nav>
${log?.exception ? `<details open><summary>${htmlText("Traceback")}</summary><pre>${escape(log.exception)}</pre></details>` : ""}
<section><h2>${repair ? htmlText("Repair details") : htmlText("Log details")}</h2><dl>${fields.join("")}</dl></section>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi();
${
  answered
    ? `const goOn=()=>document.querySelector("${next}")?.focus();
// Never take the focus from another editor. It may come back later.
if(document.hasFocus())goOn();
else addEventListener("focus",goOn,{once:true});`
    : ""
}
for(const button of document.querySelectorAll('button'))button.addEventListener('click',()=>{
  const action=button.dataset.action;
  const inputs=[...document.querySelectorAll(".flow input,.flow select")];
  if(action==="submit"&&inputs.some(input=>!input.reportValidity()))return;
  if(action==="submit"||action==="repair")button.disabled=true;
  api.postMessage({version:${version},action,...(action==="submit"?{values:inputs.filter(input=>input.type!=="radio"||input.checked).map(input=>input.type==="checkbox"?input.checked:input.value)}:{})});
});
</script></body></html>`;
}

const detailStyles = `
main{--tone:var(--vscode-editorError-foreground)}
.warning{--tone:var(--vscode-editorWarning-foreground)}
.note{--tone:var(--vscode-editorInfo-foreground)}
header{justify-content:flex-start;color:var(--muted)}
header span+span{border-left:1px solid var(--line);padding-left:12px}
.severity{display:flex;align-items:center;gap:8px;color:var(--tone);font-weight:650;text-transform:uppercase;letter-spacing:.07em;font-size:.92em}
h1{margin:16px 0 22px;white-space:pre-wrap}
article,.flow{font-size:1.1em;line-height:1.6}
article p,.flow p{margin:0 0 1em;color:inherit}
ul{margin:0 0 1em;padding-left:1.45em}
li::marker{color:var(--tone)}
.flow h2{margin-bottom:.6em}
.flow fieldset{margin:0;padding:0;min-width:0;border:0}
.flow legend{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
.flow label.choice{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:5px;cursor:pointer}
.flow .choice:has(:checked){border-color:var(--vscode-focusBorder);background:var(--vscode-list-hoverBackground)}
.flow .choice input{margin:0;accent-color:var(--vscode-focusBorder)}
.flow label,.flow small{display:block;margin:10px 0}
.flow small{color:var(--muted)}
.flow input:not([type=checkbox],[type=radio]),.flow select{display:block;width:min(100%,440px);margin:5px 0}
.flow [role=alert]{color:var(--vscode-errorForeground)}
nav{margin:26px 0 32px}
main>section{border-top:1px solid var(--line)}
dd{font-family:var(--vscode-editor-font-family);font-size:.94em}
`;
