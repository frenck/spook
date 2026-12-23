import { t } from "../../../i18n.ts";
import { scriptValue } from "../../../webview-text.ts";
export const inspectionStyles = `
[hidden]{display:none!important}
#state{font-size:clamp(26px,4vw,40px);color:var(--accent);font-variant-numeric:tabular-nums}
.id,.range,.member,dd{display:flex;align-items:center;gap:6px}
.id{color:var(--muted)}
.copy{flex:none;white-space:nowrap;padding:4px;line-height:1;background:transparent;color:inherit}
.copy svg{width:17px;height:17px}
.tabs{border-bottom:1px solid var(--line);gap:8px}
.tabs>span{flex:1}
.location{color:var(--muted);font-size:1.1em;margin:4px 0 8px}
#usage-count{display:inline-block;margin-left:4px;padding:1px 6px;border-radius:10px;font-size:0.88em;line-height:1.35;font-variant-numeric:tabular-nums;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}
.member{gap:14px}
.symbol{display:flex;flex:none}
.member svg{width:24px;height:24px;color:var(--accent)}
.member span{flex:1;min-width:45%;color:var(--vscode-editor-foreground);overflow-wrap:anywhere}
[role=tab]{color:var(--muted);background:none;border-radius:0;padding:12px 10px;border-bottom:2px solid var(--vscode-contrastBorder,transparent)}
[role=tab][aria-selected=true]{border-bottom:4px solid var(--accent);padding-bottom:10px;color:var(--vscode-editor-foreground)}
.range{gap:2px}
.range button{padding:3px 10px;background:transparent;color:var(--muted)}
.range button[aria-pressed=true]{background:var(--tint);color:var(--accent);box-shadow:inset 0 -2px var(--accent)}
.columns{display:grid;grid-template-columns: 2fr 3fr;gap:32px;margin:26px 0;border-block:1px solid var(--line);padding:24px 0}
.columns section{min-width:0}
dl div{grid-template-columns:minmax(90px,36%) 1fr;column-gap:12px}
dd{justify-content:space-between}
input{max-width:118px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font:inherit;border:1px solid var(--line);border-radius:4px;padding:4px 8px}
.member{width:100%;margin-top:8px;justify-content:space-between;padding:12px 16px;text-align:left;background:var(--tint);color:inherit}
.member small{display:block;color:var(--muted);font-weight:400}
.member b,.link{color:var(--accent)}
.link{background:transparent;padding:0;text-align:left}
#attributes dt,code{font:var(--vscode-editor-font-size) var(--vscode-editor-font-family)}
#matches{margin:16px 0}
[aria-disabled=true],:disabled{color:var(--vscode-disabledForeground);border-style:dashed;cursor:default}
@media(max-width:730px){.columns{grid-template-columns:1fr}.tabs{padding-bottom:8px}.columns section:last-child{grid-row:1}}
`;

export function interactions() {
  return `
const labels=${scriptValue({ Device: t("Device"), "Device class": t("Device class"), Area: t("Area"), Floor: t("Floor"), Integration: t("Integration"), Range: t("Range"), "Last changed": t("Last changed"), "Last updated": t("Last updated") })};
const el=id=>document.getElementById(id);
function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
const post=value=>vscode.postMessage(value);
document.addEventListener("click",event=>{
  if(event.target.closest("[aria-disabled=true]"))event.stopImmediatePropagation();
},true);
const tabs=[...document.querySelectorAll('[role=tab]')];
function search(){
  el("matches").replaceChildren();
  el("summary").textContent=${scriptValue(t("Finding references…"))};
  el("usage-count").hidden=true;
  post("usage");
}
function select(tab,focus=true){
  for(const item of tabs){
    item.setAttribute("aria-selected",String(item===tab));
    item.tabIndex=item===tab?0:-1;
    el(item.getAttribute("aria-controls")).hidden=item!==tab;
  }
  if(focus){
    vscode.setState({tab:tab.id});
    post(tab.id);
    tab.focus();
  }
}
const savedTab=tabs.find(tab=>tab.id===vscode.getState()?.tab);
if(savedTab)select(savedTab,false);
for(const tab of tabs){
  tab.onclick=()=>select(tab);
  tab.onkeydown=event=>{
    if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
    event.preventDefault();
    select(event.key==="Home"?tabs[0]:event.key==="End"?tabs[1]:tabs.find(item=>item!==tab));
  };
}
for(const button of document.querySelectorAll("[data-action]")){
  button.onclick=()=>button.dataset.action==="usage"?search():post(button.dataset.action);
}
for(const button of document.querySelectorAll("[data-index]")){
  button.onclick=()=>post(Number(button.dataset.index));
}
for(const button of document.querySelectorAll("[data-hours]")){
  button.onclick=()=>{
    for(const item of document.querySelectorAll("[data-hours]"))item.setAttribute("aria-pressed",String(item===button));
    el("limit").textContent=${scriptValue(t("Loading…"))};
    post({hours:Number(button.dataset.hours)});
  };
}
const rows=new Map();
let offline=false;
function announce(id,message){
  const region=el(id);
  if(region.textContent!==message)region.textContent=message;
}
function filter(){
  const query=el("filter").value.trim().toLowerCase();
  let total=0;
  for(const row of rows.values()){
    row.hidden=!row.dataset.search.includes(query);
    if(!row.hidden)total++;
  }
  announce("empty",total?"":query?${scriptValue(t("No matching attributes."))}:${scriptValue(t("No attributes available."))});
}
if(el("filter"))el("filter").oninput=filter;
function updateAttributes(attributes){
  const keep=new Set(attributes.map(item=>item.key));
  for(const [key,row] of rows)if(!keep.has(key)){row.remove();rows.delete(key);}
  attributes.forEach(({label,description,key},i)=>{
    let row=rows.get(key);
    if(!row){
      row=node("div","");
      const value=node("dd","");
      const copy=node("button","{{ }}");
      copy.className="copy";
      copy.title=${scriptValue(t("Copy template for {0}", "{0}"))}.replace("{0}",()=>label);
      copy.setAttribute("aria-label",copy.title);
      copy.onclick=()=>post({attribute:key});
      value.append(node("span",""),copy);
      row.append(node("dt",label),value);
      rows.set(key,row);
    }
    const list=el("attributes");
    if(list.children[i]!==row)list.insertBefore(row,list.children[i]??null);
    row.querySelector("span").textContent=description;
    row.dataset.search=(label+" "+description).toLowerCase();
  });
  filter();
}
window.addEventListener("message",({data})=>{
  if(data.icons || data.usageIcons){
    if(data.usageIcons && el("matches").dataset.version!==String(data.version))return;
    const icons=data.icons??data.usageIcons;
    document.querySelectorAll(data.icons?"[data-index] .symbol":"#matches .symbol").forEach((slot,i)=>{
      const shape=icons[i];
      if(!shape||shape==="logo"){
        slot.replaceChildren(el(shape?"logo":"fallback").content.cloneNode(true));
        return;
      }
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("fill","currentColor");
      svg.setAttribute("viewBox",shape.viewBox);
      slot.replaceChildren(svg);
      for(const d of [shape.secondaryPath,shape.path]){
        if(!d)continue;
        const path=document.createElementNS(svg.namespaceURI,"path");
        path.setAttribute("d",d);
        if(d===shape.secondaryPath)path.setAttribute("opacity",".3");
        svg.append(path);
      }
    });
    return;
  }
  if(data.usage){
    const count=el("usage-count");
    count.hidden=!!data.unavailable;
    count.textContent=data.unavailable?"":String(data.usage.length)+(data.truncated?"+":"");
    const tab=el("usage-tab");
    tab.setAttribute("aria-label",${scriptValue(t("Used in"))}+" "+(data.unavailable?${scriptValue(t("(unavailable)"))}:count.textContent)+". "+tab.title);
    const partly=data.usage.length?${scriptValue(t("Showing partial results."))}:${scriptValue(t("Nothing found in what Spook could read."))};
    const nothing=data.usage.length||data.mentions?"":${scriptValue(t("No direct references found in saved Home Assistant items."))};
    announce("summary",data.unavailable?${scriptValue(t("Could not load references from this home."))}:[data.truncated?partly:nothing,data.mentions].filter(Boolean).join(" "));
    el("matches").dataset.version=String(data.version);
    el("matches").replaceChildren(...data.usage.map(({label,kind},index)=>{
      const button=node("button","");
      button.className="member";
      button.setAttribute("aria-disabled",String(offline));
      const title=node("span",label);
      title.append(node("small",kind));
      const symbol=node("i","");
      symbol.className="symbol";
      symbol.setAttribute("aria-hidden","true");
      button.append(symbol,title,node("b","→"));
      button.onclick=()=>post({index,version:data.version});
      return button;
    }));
    return;
  }
  if(data.history && !el("overview").hidden){
    announce("limit",data.history.limited?${scriptValue(t("Showing the latest 2,000 states."))}:"");
    renderChart(data.history);
  }
  if(!data.values)return;
  // Buttons that need the home stay in place without it, and keep the focus.
  offline=!!data.offline;
  for(const button of document.querySelectorAll("[data-action],[data-index],[data-hours],#matches button"))
    if(!["copy","template","state"].includes(button.dataset.action))button.setAttribute("aria-disabled",String(offline));
  for(const button of document.querySelectorAll("[data-hours]"))button.setAttribute("aria-pressed",String(Number(button.dataset.hours)===data.hours));
  const statuses=${scriptValue({ Live: t("Live"), "Connecting…": t("Connecting…"), "Live updates unavailable": t("Live updates unavailable") })};
  announce("status",statuses[data.status]??data.status);
  el("status").className=data.status==="Live"?"state":"";
  document.querySelectorAll("[data-index] b").forEach((value,i)=>value.textContent=data.values[i]);
  if(!el("state"))return;
  el("state").textContent=data.values[0];
  el("copy-state").disabled=!data.hasState;
  el("watch").textContent=data.watched?${scriptValue(t("Unwatch"))}:${scriptValue(t("Watch"))};
  el("watch").setAttribute("aria-pressed",String(data.watched));
  if(el("manage-helper"))el("manage-helper").hidden=data.editable!==true;
  if(el("helper-definition"))el("helper-definition").hidden=data.editable!==false;
  if(!data.attributes || el("overview").hidden)return;
  updateAttributes(data.attributes);
  const focusDevice=el("facts").contains(document.activeElement);
  el("facts").replaceChildren(...data.rows.map(([key,value])=>{
    const row=node("div","");
    const cell=node("dd",value);
    if(key==="Device"&&data.device){
      const link=node("button",value);
      link.className="link";
      link.setAttribute("aria-disabled",String(offline));
      link.onclick=()=>post("device");
      cell.replaceChildren(link);
    }
    row.append(node("dt",labels[key]??key),cell);
    return row;
  }));
  if(focusDevice)(el("facts").querySelector("button")??el("filter")).focus({preventScroll:true});
});
post(savedTab?.id==="usage-tab"?"ready-usage":"ready");
`;
}
