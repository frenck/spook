import type { Webview } from "vscode";

import { countText, locale } from "../../i18n.ts";
import { drawGhost } from "../../pages/ghost.ts";
import { pageHead } from "../../pages/head.ts";
import { escape, htmlText } from "../../webview-text.ts";
import {
  levelLabel,
  type LogEntry,
  logSeverity,
  type Repair,
  severityLabel,
  stamp,
} from "./diagnostics-model.ts";
import type { Node } from "./diagnostics-tree.ts";
import { locationLabel } from "./locations.ts";
import type { Field, RepairStep } from "./repair-flow.ts";

// Only format text. Integrations cannot supply HTML, images or clickable URLs.
function inline(text: string) {
  return escape(text).replace(
    /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^[\]\n]+)\]\(\/[^)\n]*\)/g,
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
function nextStep(offered: Action[], step?: RepairStep): Action | undefined {
  if (step?.finished) return;
  if (step?.fallback) return "home";
  const order: Action[] = ["submit", "repair", "document", "yaml"];
  return order.find((name) => offered.includes(name));
}

function button(name: Action, label: string, main: boolean) {
  return `<button data-action="${name}"${main ? ' class="primary"' : ""}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>${label}</button>`;
}

function attribute(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? escape(String(value))
    : "";
}

// A step that asks which way to go, as a list to choose from at once.
function radioField({ label, options = [] }: Field) {
  const choices = options.map(
    (option) =>
      `<label class="choice"><input type="radio" name="choice" value="${attribute(option.value)}" required>${escape(option.label)}</label>`,
  );
  return `<fieldset><legend>${escape(label)}</legend>${choices.join("")}</fieldset>`;
}

function selectInput({ options = [], initial }: Field, required: string) {
  const choices = options.map(({ value, label }) => {
    const selected = value === initial ? " selected" : "";
    return `<option value="${attribute(value)}"${selected}>${escape(label)}</option>`;
  });
  return `<select${required}><option value=""></option>${choices.join("")}</select>`;
}

function input(field: Field, required: string) {
  const { type, initial, min, max, step } = field;
  if (type === "checkbox")
    return `<input type="checkbox"${initial === true ? " checked" : ""}>`;

  const range =
    type === "number"
      ? ` min="${attribute(min)}" max="${attribute(max)}" step="${attribute(step ?? "any")}"`
      : "";
  return `<input type="${type}"${required} value="${attribute(initial)}"${range}>`;
}

function formField(field: Field) {
  if (field.key === "next_step_id" && field.options) return radioField(field);

  // A checkbox that is off is an answer too.
  const required =
    field.required && field.type !== "checkbox" ? " required" : "";
  const control = field.options
    ? selectInput(field, required)
    : input(field, required);
  const help = field.help ? `<small>${inline(field.help)}</small>` : "";
  return `<label>${escape(field.label)}${required && " *"}${control}${help}</label>`;
}

function form(step: RepairStep) {
  if (step.fallback)
    return `<p class="flow" role="status" tabindex="-1">${htmlText("Continue in Home Assistant")}</p>`;

  const title = step.title ? `<h2>${inline(step.title)}</h2>` : "";
  const errors = (step.errors ?? []).map(
    (error) => `<p role="alert">${inline(error)}</p>`,
  );
  const fields = (step.fields ?? []).map(formField);
  return `<div class="flow" role="status" tabindex="-1">${title}${paragraphs(step.description ?? "")}${errors.join("")}${fields.join("")}</div>`;
}

function repairFields(repair: Repair) {
  const yesOrNo = (value: boolean) =>
    value ? htmlText("Yes") : htmlText("No");
  return [
    field(htmlText("Integration"), repair.domain),
    field(htmlText("Issue ID"), repair.issueId),
    field(htmlText("Created"), stamp(repair.created)),
    field(htmlText("Breaks in"), repair.breaksIn),
    field(htmlText("Fixable in Home Assistant"), yesOrNo(repair.fixable)),
    field(htmlText("Ignored"), yesOrNo(repair.ignored)),
    field(
      htmlText("Configuration"),
      repair.location && locationLabel(repair.location),
    ),
  ];
}

function logFields(log: LogEntry) {
  return [
    field(htmlText("Logger"), log.logger),
    field(htmlText("Source"), log.source),
    field(htmlText("First seen"), stamp(log.first)),
    field(htmlText("Last seen"), stamp(log.last)),
    field(htmlText("Occurrences"), log.count.toLocaleString(locale)),
  ];
}

// The first message is the title, unless it is too long for that.
function logText({ messages, logger }: LogEntry) {
  const [first = ""] = messages;
  const short = first.length <= 120 && !first.includes("\n") && first.trim();
  const rest = messages.slice(short ? 1 : 0);
  return {
    title: escape(short || logger),
    body: rest.map((message) => `<pre>${escape(message)}</pre>`).join(""),
  };
}

function openDocumentLabel(kind: NonNullable<Repair["document"]>["kind"]) {
  switch (kind) {
    case "automation":
      return htmlText("Open automation in VS Code");
    case "script":
      return htmlText("Open script in VS Code");
    case "dashboard":
      return htmlText("Open dashboard in VS Code");
    case "scene":
      return htmlText("Open scene in VS Code");
  }
}

function buttonsFor({ step, canOpenDocument, canOpenYaml, row }: Detail) {
  const repair = row.type === "repair" ? row.item : undefined;
  const buttons: [Action, string][] = [];
  if (step?.submit)
    buttons.push(
      ["submit", escape(step.submit)],
      ["cancel", htmlText("Cancel")],
    );
  else if (step && !step.finished && !step.fallback)
    buttons.push(["repair", htmlText("Start repair")]);
  if (canOpenDocument && repair?.document)
    buttons.push(["document", openDocumentLabel(repair.document.kind)]);
  if (canOpenYaml)
    buttons.push([
      "yaml",
      repair?.location?.line === 1
        ? htmlText("Open {0}", repair.location.path)
        : htmlText("Open Reported YAML"),
    ]);
  return buttons;
}

type Detail = {
  row: NonNullable<Node["row"]>;
  // What the page sends back with every action. Another number is an old page.
  version: number;
  canOpenYaml?: boolean;
  canOpenDocument?: boolean;
  canAskCopilot?: boolean;
  location?: string;
  // Where the repair is now. Without one, it cannot be done here.
  step?: RepairStep;
  // The page before this one was of the same repair, and had an answer.
  answered?: boolean;
  webview?: Webview;
};

export function detailHtml(detail: Detail) {
  const { row, version, canOpenYaml, canAskCopilot, location, step } = detail;
  const nonce = crypto.randomUUID();
  const repair = row.type === "repair" ? row.item : undefined;
  const log = row.type === "log" ? row.item : undefined;
  const severity =
    row.type === "repair" ? row.item.severity : logSeverity(row.item.level);
  const { title, body } =
    row.type === "repair"
      ? {
          title: inline(row.item.title),
          body: paragraphs(row.item.description ?? ""),
        }
      : logText(row.item);
  const fields =
    row.type === "repair" ? repairFields(row.item) : logFields(row.item);
  const buttons = buttonsFor(detail);
  const main = nextStep(
    buttons.map(([name]) => name),
    step,
  );
  const ghost = step?.done
    ? drawGhost(detail.webview, ["celebrating"], "celebrating")
    : undefined;
  return `<!doctype html>
<html lang="${locale}">${pageHead({ nonce, style: detailStyles, policy: ghost?.policy })}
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
${step ? `<div class="top">${form(step)}${ghost?.html ?? ""}</div>` : ""}
<nav aria-label="${htmlText("Actions")}">
${buttons.map(([name, label]) => button(name, label, name === main)).join("")}
${location && canOpenYaml ? `<code dir="auto">${escape(location)}</code>` : ""}
${canAskCopilot && !step?.submit && !step?.finished ? button("copilot", htmlText("Fix with Copilot…"), false) : ""}
${button("home", repair ? htmlText("Open Repairs in Home Assistant") : htmlText("Open Logs in Home Assistant"), main === "home")}
${repair?.link ? button("learn", htmlText("Learn more"), false) : ""}
</nav>
${log?.exception ? `<details open><summary>${htmlText("Traceback")}</summary><pre>${escape(log.exception)}</pre></details>` : ""}
<section><h2>${repair ? htmlText("Repair details") : htmlText("Log details")}</h2><dl>${fields.join("")}</dl></section>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi();
${detail.answered ? goOnScript(step) : ""}
for(const button of document.querySelectorAll('button'))button.addEventListener('click',()=>{
  const action=button.dataset.action;
  const message={version:${version},action};
  if(action==="submit"){
    const inputs=[...document.querySelectorAll(".flow input,.flow select")];
    if(inputs.some(input=>!input.reportValidity()))return;
    message.values=inputs
      .filter(input=>input.type!=="radio"||input.checked)
      .map(input=>input.type==="checkbox"?input.checked:input.value);
  }
  if(action==="submit"||action==="repair")button.disabled=true;
  api.postMessage(message);
});
</script></body></html>`;
}

// The whole page is new. Put the focus back in the repair, at the step that came
// next, or at the button that starts it.
function goOnScript(step?: RepairStep) {
  const next =
    step?.submit || step?.finished || step?.fallback
      ? ".flow"
      : "[data-action=repair]";
  return `const goOn=()=>document.querySelector("${next}")?.focus();
// Never take the focus from another editor. It may come back later.
if(document.hasFocus())goOn();
else addEventListener("focus",goOn,{once:true});`;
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
