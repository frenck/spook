import type { Webview } from "vscode";

import { t } from "../../i18n.ts";
import type { Mood } from "../../pages/ghost.ts";
import { htmlText } from "../../webview-text.ts";
import { answerPage } from "../answer/page.ts";
import { maxSamples } from "./samples.ts";

// What the page shows. The words are ready, and everything is text.
export type ScratchView = {
  // Which scratch and home this is about. The sample values it sends back say it too.
  about: number;
  home: string;
  heading: string;
  // Read aloud when it changes, so it never holds a result.
  status: string;
  say: string;
  mistake: string;
  // What helps, when something is in the way.
  help: string;
  // The sample values can be the way out of a mistake.
  fill: string;
  blank: boolean;
  mood?: Mood;
  result?: {
    type: string;
    from: string;
    old: boolean;
    text: string;
    empty: boolean;
    cut: string;
    listens: string[];
    samples: string;
  };
  canRun: boolean;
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

// The place for what goes wrong is always there, so a mistake does not push
// the last good result down during typing.
const scratchStyles = `
#told{min-height:8.2em;margin-top:14px}
#say{margin:0;color:var(--vscode-editor-foreground)}
#told button{margin-top:10px}
pre{margin:10px 0 0;border-left:3px solid var(--accent)}
#mistake{max-height:6.5em;overflow:auto;border-left-color:var(--vscode-errorForeground)}
#given{margin:0 0 22px;border-bottom:1px solid var(--line);padding-bottom:14px}
#given label{display:block;margin-top:14px;font-weight:600}
#samples{display:block;width:100%;margin-top:6px;resize:vertical;font:var(--vscode-editor-font-size)/1.5 var(--vscode-editor-font-family)}
#samples[aria-invalid=true]{border-color:var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground))}
#take{margin-top:10px}
#from,#samples-used{margin-top:4px}
.old #value{border-left-style:dashed;border-left-color:var(--muted)}
.old #from{font-weight:600}
#listens{margin:6px 0 0;padding-left:1.4em;color:var(--muted)}
`;

export function scratchPage(home: string, webview?: Webview) {
  return answerPage({
    home,
    webview,
    moods: ["asleep"],
    title: t("Template Result"),
    style: scratchStyles,
    body: `<nav aria-label="${htmlText("Result")}">
<button data-action="run" id="run">${htmlText("Run Now")}</button>
<button data-action="copy" id="copy">${htmlText("Copy Whole Result")}</button></nav>
<div id="told"><p id="say"></p>
<pre id="mistake" tabindex="0" aria-label="${htmlText("Mistake")}" hidden></pre>
<button data-action="fill" id="fill" hidden></button>
<button data-action="help" id="help" class="primary" hidden></button></div>
<details id="given"><summary id="given-title"></summary>
<p>${htmlText("For what only exists during a run, like trigger, this, repeat or a variable. These values are not kept: they go when the tab closes.")}</p>
<p>${htmlText("Only these values are samples. States and the time are always those of now, also next to values from yesterday.")}</p>
<label for="samples">${htmlText("Names and values, as YAML or JSON")}</label>
<textarea id="samples" rows="6" spellcheck="false" maxlength="${maxSamples}" aria-describedby="samples-note"></textarea>
<p id="samples-note"></p>
<button data-action="take" id="take" hidden>${htmlText("Take from a Recorded Run…")}</button></details>
<p id="blank" hidden>${htmlText("There is nothing to render yet. Write a template, and what it gives shows up here.")}</p>
<div id="result" hidden>
<h2 id="type"></h2>
<p id="from"></p>
<pre id="value" role="region" aria-labelledby="type"></pre>
<p id="nothing" hidden>${htmlText("This text is empty.")}</p>
<p id="cut"></p>
<p id="samples-used"></p>
<div id="listening"><h3>${htmlText("Listens To")}</h3>
<ul id="listens"></ul></div></div>`,
    script: scratchScript,
  });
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
// Whoever was on a button that goes away is taken to the top.
function offer(id,label){
  const button=el(id);
  if(!label&&document.activeElement===button)el("heading").focus();
  button.hidden=!label;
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
window.addEventListener("message",({data})=>{
  // What was typed for another scratch or home does not go along to this one.
  if(data.about!==about){
    clearTimeout(typing);
    typing=undefined;
    about=data.about;
  }
  announce("heading",data.heading);
  announce("status",data.status);
  announce("say",data.say);
  announce("mistake",data.mistake);
  el("mistake").hidden=!data.mistake;
  offer("fill",data.fill);
  offer("help",data.help);
  drawSamples(data.samples);
  el("blank").hidden=!data.blank;
  const result=data.result;
  el("result").hidden=!result;
  if(result){
    el("result").className=result.old?"old":"";
    announce("type",result.type);
    announce("from",result.from);
    announce("value",result.text);
    el("value").hidden=result.empty;
    el("nothing").hidden=!result.empty;
    announce("cut",result.cut);
    announce("samples-used",result.samples);
    el("listening").hidden=!result.listens.length;
    const rows=JSON.stringify(result.listens);
    if(el("listens").dataset.rows!==rows){
      el("listens").dataset.rows=rows;
      el("listens").replaceChildren(...result.listens.map(row=>node("li",row)));
    }
  }
  enable(el("run"),!data.canRun);
  enable(el("copy"),!result);
  if(data.goto){
    el("given").open=true;
    const field=el("samples");
    field.focus();
    field.setSelectionRange(field.value.length,field.value.length);
  }
});
`;
