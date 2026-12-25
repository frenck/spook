import type { Webview } from "vscode";

import { locale, t } from "../../i18n.ts";
import { drawGhost } from "../../pages/ghost.ts";
import { styles } from "../../pages/styles.ts";
import { escape, htmlText, scriptValue } from "../../webview-text.ts";
import type { SketchReason } from "./preview.ts";

// A card keeps room for its words. In a narrow panel the last ones of a row go
// to the next, instead of all of them becoming one letter wide.
const narrowest = "110px";

function columns(count: number) {
  const share = `(100% - ${(count - 1) * 12}px) / ${count}`;
  return `.cols${count}{grid-template-columns:repeat(auto-fill,minmax(max(min(100%,${narrowest}),${share}),1fr))}`;
}

// The text comes translated, with what went wrong in it.
function reasonHtml(why?: SketchReason) {
  if (!why) return "";
  const button = why.browser
    ? `<button id="browser">${htmlText("Open in a browser")}</button>`
    : "";
  return `<div class="why"><p>${escape(why.text)}</p>${button}</div>`;
}

export function previewPage(webview?: Webview, why?: SketchReason) {
  const ghost = drawGhost(webview, ["asleep"], "asleep");
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}';${ghost.policy}">
<style nonce="${nonce}">${styles}
small,.unsupported {color:var(--muted)}
nav {margin:18px 0}
.why {display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin:12px 0}
.why p {flex:1 1 220px;margin:0}
#cards {columns:300px;column-gap:14px}
section {min-width:0;display:grid;align-content:start;gap:12px;border:1px solid var(--line);border-radius:14px;background:var(--vscode-sideBar-background);padding:16px}
#cards>section {break-inside:avoid;margin-bottom:14px}
.row,.heading,.vertical-stack,.horizontal-stack,.grid {border:0;background:none;padding:0}
.row {display:flex;align-items:center;flex-wrap:wrap;padding:5px 0}
.unsupported {border-style:dashed}
strong {color:var(--accent);font-size:1.5em}
.row strong {font-size:1em}
.markdown div {white-space:pre-wrap;line-height:1.5}
.horizontal-stack {display:flex;flex-wrap:wrap}
.horizontal-stack>* {flex:1 1 ${narrowest}}
.horizontal-stack>h2 {flex-basis:100%}
.glance {grid-template-columns:repeat(auto-fit,minmax(min(100%,90px),1fr))}
h2 {grid-column:1/-1}
${Array.from({ length: 12 }, (_, i) => columns(i + 1)).join("")}
</style></head>
<body><main class="wide">
<header><h1>${htmlText("Dashboard preview")}</h1><small id="status" role="status"></small></header>
${reasonHtml(why)}
<p>${htmlText("Read-only layout preview. Markdown and templates appear as text. Actions, visibility rules, themes and custom cards do not run.")}</p>
<p id="note" class="warning-note" role="status"></p>
<nav class="tabs" aria-label="${htmlText("Views")}"></nav>
<div id="cards"></div>
<div id="empty" class="nothing" hidden><p>${htmlText("No cards to preview in this view.")}</p>${ghost.html}</div>
</main>
<script nonce="${nonce}">
const api=acquireVsCodeApi(), cards=document.querySelector("#cards"), empty=document.querySelector("#empty"), nav=document.querySelector("nav"), statusLine=document.querySelector("#status"), note=document.querySelector("#note");
let shown=false;
const rows=[];
function add(parent,tag,text){
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  parent.append(node);
  return node;
}
function updateText(node,text){
  if(node.textContent!==text)node.textContent=text;
}
function draw(parent,card){
  const el=add(parent,"section");
  el.className=card.kind;
  if(card.kind==="unsupported"){
    el.textContent=(card.title||${scriptValue(t("Item"))})+" · "+${scriptValue(t("Preview unavailable"))};
    return;
  }
  if(card.kind==="grid")el.classList.add("cols"+card.columns);
  if(card.id){
    const name=add(el,"span",card.title||card.id);
    name.title=card.id;
    rows.push({card,name,state:add(el,"strong","—")});
  }else if(card.title)add(el,"h2",card.title);
  if(card.text)add(el,"div",card.text);
  for(const child of card.children||[])draw(el,child);
}
window.addEventListener("scroll",()=>{if(shown)api.setState({scroll:window.scrollY})});
window.addEventListener("message",({data})=>{
  const model=data.model||data.navigation, scroll=window.scrollY;
  const restoreFocus=model&&nav.contains(document.activeElement);
  updateText(note,data.note||"");
  if(model||data.error)empty.hidden=!data.model||data.model.cards.length>0;
  if(model){
    document.querySelector("h1").textContent=model.title;
    nav.replaceChildren();cards.replaceChildren();rows.length=0;
    model.tabs.forEach((title,i)=>{
      const button=add(nav,"button",title);
      button.className="tab";
      button.setAttribute("aria-pressed",String(i===model.index));
      button.onclick=()=>api.postMessage(i);
    });
  }
  if(data.error){
    if(!data.navigation)nav.replaceChildren();
    cards.textContent=data.error;rows.length=0;statusLine.textContent="";
    if(restoreFocus)nav.children[model.index]?.focus({preventScroll:true});
    return;
  }
  if(data.model){
    for(const card of model.cards)draw(cards,card);
    // Focus and scroll only once the cards are back: an empty page has no
    // room to stay where somebody was. A hidden page starts over.
    if(restoreFocus)nav.children[model.index]?.focus({preventScroll:true});
    window.scrollTo(0,shown?scroll:api.getState()?.scroll??0);
    shown=true;
  }
  updateText(statusLine,data.status);
  const states=new Map(data.values);
  for(const {card,name,state} of rows){
    const reading=states.get(card.id);
    updateText(name,card.title||reading?.name||card.id);
    updateText(state,reading?.value||"—");
  }
});
${why?.browser ? 'document.querySelector("#browser").onclick=()=>api.postMessage("browser");' : ""}
api.postMessage("ready");
</script></body></html>`;
}
