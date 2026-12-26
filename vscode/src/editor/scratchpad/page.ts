import type { Webview } from "vscode";

import { locale, t } from "../../i18n.ts";
import { copySymbol } from "../../pages/copy-symbol.ts";
import { drawGhost, ghostScript, type Mood } from "../../pages/ghost.ts";
import { pageHead } from "../../pages/head.ts";
import { escape, htmlText } from "../../webview-text.ts";
import { answerScript } from "../answer/page.ts";
import { maxSamples } from "./samples.ts";

// What the page shows. The words are ready, and everything is text.
export type ScratchView = {
  // Which scratch and home this is about. The sample values it sends back say it too.
  about: number;
  home: string;
  heading: string;
  // Read aloud when it changes, so it never holds a result.
  status: string;
  // From when the result is.
  from: string;
  say: string;
  mistake: string;
  // What helps, when something is in the way.
  help: string;
  // The sample values can be the way out of a mistake.
  fill: string;
  // The one of those two that stands out.
  main?: "fill" | "help";
  canRun: boolean;
  // The result does not follow by itself, so Run Now stands out.
  byHand: boolean;
  blank: boolean;
  mood?: Mood;
  result?: {
    type: string;
    old: boolean;
    text: string;
    note: string;
    listens: string[];
  };
  samples: {
    text: string;
    title: string;
    note: string;
    wrong: boolean;
    take: boolean;
  };
  // Go to the sample values, because a button asked for it.
  goto: boolean;
};

// The result starts at the top and gets all the room there is. The rest hangs
// from the bottom, and a message comes in the room between them. So nothing
// moves during typing, here or in the template. An answer is mostly there
// before a result looks old. The tools are always in the same corner, which is
// the one of the result.
const scratchStyles = `
main.wide{display:flex;flex-direction:column;height:100vh;padding-block-end:0}
main:focus-visible{outline-offset:-2px}
h1{position:absolute;overflow:hidden;clip-path:inset(50%)}
#result{display:flex;min-height:3.5em;margin-bottom:12px}
#value{flex:1;margin:0;padding-inline-end:56px;overflow:auto;border-left:3px solid var(--accent)}
#note{display:block;font-family:var(--vscode-font-family);color:var(--muted);user-select:none}
.old #value{color:var(--muted);border-left:3px dashed var(--muted);animation:fresh .2s 1s backwards}
@keyframes fresh{from{color:inherit;border-left:3px solid var(--accent)}}
#tools{position:absolute;align-self:flex-end;gap:0;margin:5px 4px}
#tools svg{display:block;width:17px;height:17px}
#blank,#result[hidden]~#told{padding-inline-end:56px}
#told{flex:none}
#mistake{max-height:6.5em;margin:0;overflow:auto;border-left:3px solid var(--vscode-errorForeground)}
#say{margin:0}
#say:not(:empty)+#mistake{margin-top:12px}
#told button{margin:10px 10px 0 0}
#facts{display:flex;flex:none;flex-wrap:wrap;margin:auto 0 8px;padding-top:12px;font-size:.92em}
#facts>:not(:empty){margin-inline-end:14px}
#status{font-weight:600;color:var(--vscode-editor-foreground)}
#more{flex:none;max-height:40vh;margin-inline:-6px;padding:0 6px 8px;overflow:auto}
details{margin:0;padding-block:6px}
summary{padding:0}
#given label{display:block;margin-top:10px}
#samples{display:block;width:100%;min-height:6em;max-height:25vh;margin-top:6px;resize:none;field-sizing:content;font:var(--vscode-editor-font-size)/1.5 var(--vscode-editor-font-family)}
#samples[aria-invalid=true]{border-color:var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground))}
#samples-note{min-height:1.5em;margin:4px 0}
#listens{margin:6px 0 0;padding-left:1.4em;color:var(--muted)}
`;

const runSymbol = `<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M6 3.5v13l10-6.5z"/></svg>`;

export function scratchPage(home: string, webview?: Webview) {
  const nonce = crypto.randomUUID();
  const ghost = drawGhost(webview, ["asleep"]);
  const run = htmlText("Run Now");
  const copy = htmlText("Copy Whole Result");
  return `<!doctype html>
<html lang="${locale}">${pageHead({ nonce, title: t("Template Result"), style: scratchStyles, policy: ghost.policy })}
<body><main class="wide" id="page" tabindex="-1" aria-labelledby="heading">
<h1 id="heading"></h1>
<div id="blank" class="nothing" hidden>${ghost.html}<p>${htmlText("There is nothing to render yet. Write a template, and what it gives shows up here.")}</p></div>
<div id="result" hidden><pre id="value" tabindex="0" role="region" aria-labelledby="type"><span id="text"></span><span id="note"></span></pre></div>
<nav id="tools" aria-label="${htmlText("Result")}">
<button data-action="run" id="run" class="link" title="${run}" aria-label="${run}">${runSymbol}</button>
<button data-action="copy" id="copy" class="link" title="${copy}" aria-label="${copy}">${copySymbol}</button></nav>
<div id="told"><p id="say"></p>
<pre id="mistake" tabindex="0" role="region" aria-label="${htmlText("Mistake")}" hidden></pre>
<button data-action="fill" id="fill" hidden></button>
<button data-action="help" id="help" hidden></button>
<button data-action="run" id="run-by-hand" hidden>${run}</button></div>
<p id="facts"><span role="status" id="status"></span><span id="type"></span><span id="from"></span><span id="home-name">${escape(home)}</span></p>
<div id="more"><details id="given"><summary id="given-title"></summary>
<label for="samples">${htmlText("Names and values, as YAML or JSON")}</label>
<textarea id="samples" rows="6" spellcheck="false" maxlength="${maxSamples}" aria-describedby="samples-note"></textarea>
<p id="samples-note"></p>
<button data-action="take" id="take" hidden>${htmlText("Take from a Recorded Run…")}</button>
<p>${htmlText("For what only exists during a run, like trigger, this, repeat or a variable. These values are not kept: they go when the tab closes.")}</p>
<p>${htmlText("Only these values are samples. States and the time are always those of now, also next to values from yesterday.")}</p></details>
<details id="listening" hidden><summary>${htmlText("Listens To")}</summary>
<ul id="listens"></ul></details></div>
</main>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();
${ghostScript}${answerScript}${scratchScript}
post({action:"ready"});
</script></body></html>`;
}

const scratchScript = `
let typing;
let sent="";
let about;
function commit(){
  clearTimeout(typing);
  typing=undefined;
  if(el("samples").value===sent)return;
  sent=el("samples").value;
  post({action:"samples",text:sent,about});
}
el("samples").addEventListener("input",()=>{
  clearTimeout(typing);
  typing=setTimeout(commit,300);
});
el("samples").addEventListener("change",commit);
function offer(id,label){
  el(id).hidden=!label;
  if(label)announce(id,label);
}
function drawSamples(samples){
  const field=el("samples");
  // What is in the field during typing is newer than what came back.
  if(!typing&&field.value!==samples.text)field.value=samples.text;
  if(!typing)sent=samples.text;
  announce("given-title",samples.title);
  announce("samples-note",samples.note);
  field.setAttribute("aria-invalid",String(samples.wrong));
  el("take").hidden=!samples.take;
}
function drawResult(result){
  el("result").hidden=!result;
  el("result").className=result?.old?"old":"";
  announce("type",result?.type??"");
  announce("text",result?.text??"");
  announce("note",result?.note??"");
  const listens=result?.listens??[];
  el("listening").hidden=!listens.length;
  const rows=JSON.stringify(listens);
  if(el("listens").dataset.rows===rows)return;
  el("listens").dataset.rows=rows;
  el("listens").replaceChildren(...listens.map(row=>node("li",row)));
}
window.addEventListener("message",({data})=>{
  // What was typed for another scratch or home does not go along to this one.
  if(data.about!==about){
    clearTimeout(typing);
    typing=undefined;
    about=data.about;
  }
  const focused=document.activeElement;
  announce("heading",data.heading);
  announce("status",data.status);
  announce("from",data.from);
  announce("say",data.say);
  announce("mistake",data.mistake);
  el("mistake").hidden=!data.mistake;
  offer("fill",data.fill);
  offer("help",data.help);
  el("run").hidden=data.byHand;
  el("run-by-hand").hidden=!data.byHand;
  enable(el("run"),!data.canRun);
  enable(el("copy"),!data.result);
  el("blank").hidden=!data.blank;
  drawResult(data.result);
  drawSamples(data.samples);
  // Whoever was on something that went away is taken to the top, or to the
  // other button that runs it.
  if(focused?.closest("[hidden]")){
    const run=el(data.byHand?"run-by-hand":"run");
    (focused.dataset.action==="run"?run:el("page")).focus();
  }
  if(data.goto){
    el("given").open=true;
    const field=el("samples");
    field.focus();
    field.setSelectionRange(field.value.length,field.value.length);
  }
});
`;
