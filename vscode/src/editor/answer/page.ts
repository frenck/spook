import type { Webview } from "vscode";

import { locale } from "../../i18n.ts";
import { drawGhost, ghostScript, type Mood } from "../../pages/ghost.ts";
import { styles } from "../../pages/styles.ts";
import { escape } from "../../webview-text.ts";

// What the tabs that answer a question about a home have in common: one column
// with the question, buttons to ask on, and rows with places to go to.
const answerStyles = `
.top{margin:14px 0 4px}
nav{margin-top:14px}
#answer{margin-top:22px;padding:0}
#answer ol,#answer ul{margin:0;padding-left:1.8em}
#answer li{padding:8px 0}
#answer li::marker{color:var(--muted)}
#answer li p{margin-top:2px}
#answer li>button{margin:6px 8px 0 0}
#notes p{margin-top:8px}
`;

// Only what stands still: the answer comes later, as text and never as HTML.
// Every message says what the home is called now, as that can change. It can
// say which mood of Spook fits what it tells, and the id of
// the one button that is the likely next step, or none.
export function answerPage({
  home,
  title,
  style,
  body,
  script,
  webview,
  moods = [],
}: {
  home: string;
  title: string;
  style: string;
  body: string;
  script: string;
  webview?: Webview;
  moods?: Mood[];
}) {
  const nonce = crypto.randomUUID();
  const ghost = drawGhost(webview, moods);
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';${ghost.policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style nonce="${nonce}">${styles}${answerStyles}${style}</style></head>
<body><main>
<header><div class="kicker" id="home-name">${escape(home)}</div><div role="status" id="status"></div></header>
<div class="top"><h1 id="heading" tabindex="-1"></h1>${ghost.html}</div>
${body}
</main>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();
${ghostScript}${answerScript}
${script}
post({action:"ready"});
</script></body></html>`;
}

// A page adds its own way to write a piece of a sentence that is not text.
const answerScript = `
const el=id=>document.getElementById(id);
const post=value=>vscode.postMessage(value);
function node(tag,text,name){
  const made=document.createElement(tag);
  if(text)made.textContent=text;
  if(name)made.className=name;
  return made;
}
function announce(id,text){
  if(el(id).textContent!==text)el(id).textContent=text;
}
document.addEventListener("click",event=>{
  const button=event.target.closest("button");
  if(!button||button.getAttribute("aria-disabled")==="true")return;
  const {action,key}=button.dataset;
  // The place somebody leaves, for who wants to bring them back to it.
  const scroll=window.scrollY;
  if(action)post(key===undefined?{action,scroll}:{action,key});
  else if(button.dataset.target)post({target:Number(button.dataset.target),version:shown,scroll});
});
function lead(id){
  for(const button of document.querySelectorAll("button"))
    button.classList.toggle("primary",!!id&&button.id===id);
}
window.addEventListener("message",({data})=>{
  announce("home-name",data.home);
  feel(data.mood);
  if(data.main!==undefined)lead(data.main);
});
let shown;
function press(label,target,name){
  const button=node("button",label,name);
  button.dataset.target=target;
  return button;
}
function sentence(tag,pieces){
  const line=node(tag);
  for(const piece of pieces)line.append(typeof piece==="string"?piece:asking(piece));
  return line;
}
function rowsOf(rows,ordered){
  const list=node(ordered?"ol":"ul");
  for(const row of rows){
    const item=node("li");
    item.append(sentence("div",row.text));
    for(const more of row.more)item.append(sentence("p",more));
    if(row.rows.length)item.append(rowsOf(row.rows,false));
    for(const {label,target,describe} of row.buttons){
      const button=press(label,target,"small");
      button.setAttribute("aria-label",describe);
      item.append(button);
    }
    if(row.source)item.append(node("p",row.source,"source"));
    list.append(item);
  }
  return list;
}
function answer(view){
  const inside=el("answer").contains(document.activeElement);
  shown=view.version;
  el("heading").textContent=view.heading;
  document.title=view.question;
  el("answer").replaceChildren(...(view.rows.length?[rowsOf(view.rows,view.ordered)]:[]));
  el("notes").replaceChildren(...view.notes.map(note=>node("p",note)));
  // Where the answer was that somebody was in, there is a newer one now.
  if((view.focus||inside)&&document.hasFocus())el("heading").focus();
}
function enable(button,off){
  if(off)button.setAttribute("aria-disabled","true");
  else button.removeAttribute("aria-disabled");
}
`;
