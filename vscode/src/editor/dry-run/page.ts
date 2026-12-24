import { t } from "../../i18n.ts";
import { htmlText, scriptValue } from "../../webview-text.ts";
import { answerPage } from "../answer/page.ts";

const tryStyles = `
#about{margin-top:8px}
#stale,#hint{margin-top:10px;padding-left:12px;border-left:3px solid var(--accent)}
#result{margin-top:22px;font-size:1.15em;font-weight:600;color:var(--vscode-editor-foreground)}
#answer{margin-top:10px}
#tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:18px}
.value{padding:12px 0;border-top:1px solid var(--line)}
.value label,.value .label{display:block;font-weight:600}
.value .id{display:block;font-size:.92em;color:var(--muted);font-family:var(--vscode-editor-font-family)}
.value .fill{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px}
.value p{margin-top:4px;font-size:.92em}
.value input,.value select{font:inherit;min-width:0;max-width:100%;padding:4px 8px;border-radius:4px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,var(--vscode-contrastBorder,var(--muted)))}
.value select{color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border-color:var(--vscode-dropdown-border,var(--vscode-contrastBorder,var(--muted)))}
.value .mark{font-weight:600}
.value button{padding:3px 10px}
`;

export function tryPage(home: string) {
  return answerPage({
    home,
    title: t("What Would This Do Now?"),
    style: tryStyles,
    body: `<p id="about"></p>
<nav aria-label="${htmlText("Ask")}">
<button data-action="again" class="primary ask-again">${htmlText("Ask Again")}</button>
<button data-action="other" id="other" hidden></button></nav>
<p id="stale" hidden>${htmlText("The text changed after this answer.")}</p>
<p id="result"></p>
<button data-action="devices" id="devices" class="primary" hidden>${htmlText("Check Anyway")}</button>
<section id="answer" aria-labelledby="heading"></section>
<div id="notes"></div>
<section id="looked" aria-labelledby="looked-at" hidden>
<h2 id="looked-at" tabindex="-1">${htmlText("Values It Looked At")}</h2>
<p>${htmlText("Change a value and ask again to see what this would do then. Nothing changes in your home.")}</p>
<div id="values"></div>
<p id="hint" hidden>${htmlText("You changed a value after this answer.")}</p>
<div id="tools">
<button data-action="again" class="ask-again">${htmlText("Ask Again")}</button>
<button data-action="really" id="really" hidden>${htmlText("Back to How It Is Now")}</button></div>
</section>`,
    script: tryScript(),
  });
}

function tryScript() {
  return `
const asking=piece=>piece.name;
let kept=new Map();
let count=0;
// The page tells every change at once, and never what is still being typed.
function commit(row){
  if(!row.typing)return;
  row.typing=false;
  post({action:"change",key:row.key,value:row.input.value});
}
function inputOf(input,id){
  const made=node(input.as==="choice"?"select":"input");
  made.id=id;
  if(input.as==="choice"){
    for(const {value,label} of input.options){
      const option=node("option",label);
      option.value=value;
      made.append(option);
    }
  }else{
    made.type=input.as;
    if(input.as==="text")made.maxLength=1000;
  }
  return made;
}
function valueRow(value,shape){
  const id="value-"+(++count);
  const root=node("div","","value");
  const row={key:value.key,shape,root,typing:false};
  const name=node(value.input?"label":"div",value.label,value.input?"":"label");
  if(value.input)name.htmlFor=id;
  root.append(name);
  if(value.id)root.append(node("span",value.id,"id"));
  row.notes=node("div");
  row.notes.id=id+"-notes";
  if(value.input){
    const fill=node("div","","fill");
    row.input=inputOf(value.input,id);
    row.mark=node("span","","mark");
    row.mark.id=id+"-mark";
    row.input.setAttribute("aria-describedby",row.mark.id+" "+row.notes.id);
    row.back=node("button",${scriptValue(t("Put Back"))});
    row.back.dataset.action="back";
    row.back.dataset.key=value.key;
    row.back.setAttribute("aria-label",value.back);
    row.input.addEventListener("input",()=>{row.typing=true;});
    row.input.addEventListener("change",()=>commit(row));
    row.input.addEventListener("keydown",event=>{
      if(event.key!=="Enter"||value.input.as==="choice")return;
      commit(row);
      const again=document.querySelector(".ask-again");
      if(again.getAttribute("aria-disabled")!=="true")post({action:"again"});
    });
    fill.append(row.input);
    if(value.input.unit)fill.append(node("span",value.input.unit));
    fill.append(row.mark,row.back);
    root.append(fill);
  }else if(value.value)root.append(node("div",value.value));
  root.append(row.notes);
  return row;
}
// The rows stay the ones they are, so nobody loses their place while typing.
function drawValues(values){
  const next=new Map();
  for(const value of values){
    const shape=JSON.stringify([value.input,value.label,value.id,value.input?"":value.value]);
    let row=kept.get(value.key);
    if(!row||row.shape!==shape)row=valueRow(value,shape);
    next.set(value.key,row);
    row.notes.replaceChildren(...value.notes.map(note=>node("p",note)));
    if(!row.input)continue;
    if(!row.typing&&row.input.value!==value.value)row.input.value=value.value;
    const there=document.activeElement===row.back;
    row.mark.textContent=value.mark;
    row.back.hidden=!value.mark;
    if(there&&row.back.hidden)row.input.focus();
  }
  const roots=[...next.values()].map(row=>row.root);
  const list=el("values");
  const same=roots.length===list.children.length&&roots.every((root,index)=>list.children[index]===root);
  kept=next;
  if(same)return;
  const active=document.activeElement;
  const inside=list.contains(active);
  list.replaceChildren(...roots);
  if(!inside||!document.hasFocus())return;
  if(list.contains(active))active.focus();
  else el("looked-at").focus();
}
// Whoever was on something that goes away is taken to what it was about.
function hide(id,hidden,to){
  if(hidden&&document.activeElement===el(id)&&document.hasFocus())el(to).focus();
  el(id).hidden=hidden;
}
window.addEventListener("message",({data})=>{
  if(data.version!==shown)answer(data);
  announce("status",data.status);
  announce("about",data.about);
  announce("result",data.result);
  el("stale").hidden=!data.stale;
  el("hint").hidden=!data.hint;
  hide("devices",!data.devices,"heading");
  hide("other",!data.other,"heading");
  el("other").textContent=data.other;
  el("looked").hidden=!data.values.length;
  drawValues(data.values);
  hide("really",!data.really,"looked-at");
  for(const button of document.querySelectorAll("button")){
    const {action}=button.dataset;
    if(action==="back"||action==="really")continue;
    enable(button,data.offline||(data.asking&&action!==undefined));
  }
});
`;
}
