import { locale, t } from "../../i18n.ts";
import { escape, htmlText, scriptValue } from "../../webview-text.ts";
import { styles } from "../../connection/details/styles.ts";

const whyStyles = `
[hidden]{display:none!important}
.kicker{overflow-wrap:anywhere}
h1{margin:18px 0 4px}
h1:focus{outline:none}
h1:focus-visible{outline:2px solid var(--vscode-focusBorder)}
nav{margin-top:14px}
#answer{margin-top:22px;padding:0}
#answer ol,#answer ul{margin:0;padding-left:1.8em}
#answer li{padding:8px 0}
#answer li::marker{color:var(--muted)}
#answer li p{margin-top:2px}
#answer .source{font-size:.92em}
.ask{display:inline;padding:0;border:0;background:none;color:var(--accent);text-align:left;text-decoration:underline;font-weight:600;overflow-wrap:anywhere}
.ask:hover{background:none}
.go{margin:6px 8px 0 0;padding:3px 10px}
#notes p{margin-top:8px}
[aria-disabled=true]{color:var(--vscode-disabledForeground);cursor:default}
button[aria-disabled=true]:not(.ask){border-style:dashed}
.ask[aria-disabled=true]{text-decoration:none}
`;

// Only what stands still: the answer comes later, as text and never as HTML.
export function whyPage(home: string) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlText("Why")}</title>
<style nonce="${nonce}">${styles}${whyStyles}</style></head>
<body><main>
<header><div class="kicker">${escape(home)}</div><div role="status" id="status"></div></header>
<h1 id="heading" tabindex="-1"></h1>
<p id="about"></p>
<nav aria-label="${htmlText("Ask")}">
<button data-action="back" id="back" hidden>${htmlText("Back")}</button>
<button data-action="again" id="again" class="primary">${htmlText("Ask Again")}</button>
<button data-action="time" id="time"></button>
<button data-action="other" id="other" hidden>${htmlText("Why Did This Not Run?")}</button></nav>
<section id="answer" aria-labelledby="heading"></section>
<div id="notes"></div>
</main>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();
${whyScript()}
</script></body></html>`;
}

export function whyScript() {
  return `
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
  if(button.dataset.action)post({action:button.dataset.action});
  else if(button.dataset.target)post({target:Number(button.dataset.target),version:shown});
});
let shown;
function press(label,target,name){
  const button=node("button",label,name);
  button.dataset.target=target;
  return button;
}
function sentence(tag,pieces){
  const line=node(tag);
  for(const piece of pieces){
    if(typeof piece==="string"){line.append(piece);continue;}
    const button=press(piece.name,piece.target,"ask");
    button.setAttribute("aria-label",${scriptValue(t("{0}, ask why", "{0}"))}.replace("{0}",()=>piece.name));
    button.title=piece.id;
    line.append(button);
  }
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
      const button=press(label,target,"go");
      button.setAttribute("aria-label",describe);
      item.append(button);
    }
    if(row.source)item.append(node("p",row.source,"source"));
    list.append(item);
  }
  return list;
}
function draw(view){
  const inside=el("answer").contains(document.activeElement);
  shown=view.version;
  el("heading").textContent=view.heading;
  document.title=view.question;
  el("answer").replaceChildren(...(view.rows.length?[rowsOf(view.rows,view.ordered)]:[]));
  el("notes").replaceChildren(...view.notes.map(note=>node("p",note)));
  // Where the answer was that somebody was in, there is a newer one now.
  if((view.focus||inside)&&document.hasFocus())el("heading").focus();
}
window.addEventListener("message",({data})=>{
  if(data.version!==shown)draw(data);
  announce("status",data.status);
  announce("about",data.about);
  el("back").hidden=!data.back;
  el("other").hidden=!data.other;
  el("time").textContent=data.time;
  for(const button of document.querySelectorAll("button")){
    if(button.id==="back")continue;
    const off=data.offline||(data.asking&&button.closest("nav")!==null);
    if(off)button.setAttribute("aria-disabled","true");
    else button.removeAttribute("aria-disabled");
  }
});
post({action:"ready"});
`;
}
