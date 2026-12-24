import { locale } from "../../i18n.ts";
import { escape } from "../../webview-text.ts";
import { styles } from "../../connection/details/styles.ts";

// What the tabs that answer a question about a home have in common: one column
// with the question, buttons to ask on, and rows with places to go to.
const answerStyles = `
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
.go{margin:6px 8px 0 0;padding:3px 10px}
#notes p{margin-top:8px}
[aria-disabled=true]{color:var(--vscode-disabledForeground);cursor:default}
button[aria-disabled=true]:not(.ask){border-style:dashed}
`;

// Only what stands still: the answer comes later, as text and never as HTML.
export function answerPage({
  home,
  title,
  style,
  body,
  script,
}: {
  home: string;
  title: string;
  style: string;
  body: string;
  script: string;
}) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style nonce="${nonce}">${styles}${answerStyles}${style}</style></head>
<body><main>
<header><div class="kicker">${escape(home)}</div><div role="status" id="status"></div></header>
<h1 id="heading" tabindex="-1"></h1>
${body}
</main>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();
${answerScript}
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
  if(action)post(key===undefined?{action}:{action,key});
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
      const button=press(label,target,"go");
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
