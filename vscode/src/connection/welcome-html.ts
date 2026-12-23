import { locale } from "../i18n.ts";
import { escape, htmlText as local } from "../webview-text.ts";
import type { Place } from "./address.ts";

// One sentence for each place, so nobody looks for what does not work there.
function purpose(place: Place) {
  switch (place) {
    case "desktop":
      return local(
        "Open and edit the automations, scripts, scenes and dashboards of your home, and the configuration files it shares. No SSH, Samba or local copy needed.",
      );
    case "web":
      return local(
        "Open and edit the automations, scripts, scenes and dashboards of your home in this browser. It needs an HTTPS address to reach your home.",
      );
    case "studio":
      return local(
        "Open and edit the automations, scripts, scenes and dashboards of the home Studio Code Server runs on, next to its configuration files.",
      );
  }
}

// Home names arrive separately and are rendered with textContent.
export function welcomeHtml(
  nonce: string,
  source: string,
  asset: (file: string) => string,
  place: Place,
) {
  const desktop = place === "desktop";
  return `<!doctype html>
<html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${source}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">
:root{color-scheme:light dark;--edge:var(--vscode-widget-border,var(--vscode-panel-border));--accent:var(--vscode-textLink-foreground)}
[hidden]{display:none!important}
body{margin:0;padding:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:var(--vscode-font-size)/1.55 var(--vscode-font-family)}
main{max-width:620px;margin:clamp(4px,6vh - 42px,32px) auto;padding:0 6vw 32px}
header{text-align:center}
.mascot{margin:auto;position:relative;width:180px;background:radial-gradient(ellipse,rgba(36,254,253,.12),transparent 68%)}
.mascot:before,.mascot:after{content:'✦';position:absolute;left:15%;top:20%;font-size:17px;color:var(--accent)}
.mascot:after{left:80%;top:51%;font-size:12px}
.away .mascot{visibility:hidden}
img{width:112px;height:112px;object-fit:contain;display:none}
body:is(.vscode-dark,.vscode-high-contrast:not(.vscode-high-contrast-light)) .dark,body:is(.vscode-light,.vscode-high-contrast-light) .light{display:inline}
.mascot .still{display:none!important}
@media(prefers-reduced-motion:reduce){.mascot .moving{display:none!important}body:is(.vscode-dark,.vscode-high-contrast:not(.vscode-high-contrast-light)) .dark.still,body:is(.vscode-light,.vscode-high-contrast-light) .light.still{display:inline!important}}
.vscode-reduce-motion .mascot .moving{display:none!important}
body.vscode-reduce-motion:is(.vscode-dark,.vscode-high-contrast:not(.vscode-high-contrast-light)) .dark.still,body.vscode-reduce-motion:is(.vscode-light,.vscode-high-contrast-light) .light.still{display:inline!important}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(26px,5vw,36px);font-weight:600;letter-spacing:-.035em;line-height:1.2;overflow-wrap:anywhere}
header p{font-size:1.12em;margin:10px auto 0;max-width:48ch}
header .aside{font-size:1em}
button{color:var(--accent);background:none;border:0;padding:3px;cursor:pointer;font:inherit;border-radius:4px}
button:hover{text-decoration:underline}
button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
.primary{font-weight:600;font-size:1.08em;color:var(--vscode-button-foreground);background:var(--vscode-button-background);padding:10px 22px;border:1px solid var(--vscode-contrastBorder,transparent);border-radius:6px}
.primary:hover{background:var(--vscode-button-hoverBackground);text-decoration:none}
button[aria-disabled=true]{cursor:default;opacity:.6;text-decoration:none}
#need,#notice{color:var(--vscode-descriptionForeground)}
#notice:empty{display:none}
#detail{min-height:1.55em}
#tryAgain{padding-block:0}
#connect,#openAutomation{margin-top:22px}
#actions{display:flex;justify-content:center;flex-wrap:wrap;gap:6px 18px;margin-top:16px}
section{margin-top:28px;text-align:left}
#homes{margin-top:22px}
#homes.looks{min-height:7.5em}
#looking{font-size:1em;margin:0;max-width:none;color:var(--vscode-descriptionForeground)}
h2{font-size:1.12em;margin-bottom:8px;font-weight:600}
.row{width:100%;display:flex;align-items:center;text-align:left;gap:14px;padding:11px 12px;color:inherit}
.row + .row,#saved:not(:empty) + #nearby .row:first-child{border-top:1px solid var(--edge)}
.row:hover{background:var(--vscode-list-hoverBackground);text-decoration:none}
.row span{overflow-wrap:anywhere;flex:1;min-width:45%}
.row small{color:var(--vscode-descriptionForeground);font-size:.93em;overflow-wrap:anywhere}
.row:after{content:'→';font-size:1.3em;color:var(--accent)}
.info{border-block:1px solid var(--edge);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,215px),1fr));gap:26px;padding:23px 0}
h3{font-weight:600;font-size:1.08em;margin-bottom:5px}
.info p,.support{color:var(--vscode-descriptionForeground)}
nav,.support{display:flex;justify-content:center;align-items:center;gap:5px 18px;flex-wrap:wrap}
nav{margin-top:13px}
.support{justify-content:flex-end;gap:4px;padding:14px 20px 0}.support button{font-weight:600}
</style></head>
<body>
<aside class="support">${local("Like Spook?")} <button id="star">☆ ${local("Star it on GitHub")}</button></aside>
<main hidden><header>
<div class="mascot" aria-hidden="true">${["dark", "light"].map((mode) => `<img class="${mode} moving" alt="" src="${asset("happy-" + mode + ".gif")}"><img class="${mode} still" alt="" src="${asset("happy-" + mode + ".svg")}">`).join("")}</div>
<h1 aria-live="polite">${local("Welcome to Spook")}</h1>
<div id="start">
<p>${purpose(place)}</p>
<p id="need">${local("You need an administrator account and Spook in Home Assistant. Spook can be installed on the way.")}</p>
<section id="homes" data-nearby="${local("Nearby")}" data-saved="${local("Saved")}" hidden><h2>${local("Your homes")}</h2><div id="saved"></div><div id="nearby"></div><p id="looking" role="status"></p></section>
<button id="connect" class="primary">${local("Connect by Address…")}</button>
<p class="aside"><button id="hallway">${local("Try the Hallway")}</button></p>
<p role="status" id="notice"></p>
</div>
<div id="home" hidden>
<p><span role="status" id="detail"></span> <button id="tryAgain" hidden>${local("Try Again")}</button></p>
<button id="openAutomation" class="primary">${local("Open an Automation…")}</button>
<div id="actions">
<button id="openScript">${local("Open Script…")}</button>
<button id="openScene">${local("Open Scene…")}</button>
<button id="openDashboard">${local("Open Dashboard…")}</button>
<button id="showPanel">${local("Show Home Assistant Sidebar")}</button>
${desktop ? `<button id="openWorkspace">${local("Open Remote Configuration…")}</button>` : ""}
<button id="another">${local("Connect to Another Home…")}</button>
</div>
</div>
</header>
<section class="info">
<div><h3>${local("Home Assistant sidebar")}</h3><p>${local("Edit UI-managed automations, scripts, scenes and dashboards. Use the Spook sidebar for repairs, logs and runs. Auto Save keeps drafts local until you save explicitly.")}</p></div>
<div><h3>${desktop ? local("Explorer") : local("Local YAML")}</h3><p>${desktop ? local("Open the YAML files your home shares. Save and Auto Save write editable files directly to your home.") : local("Open your configuration folder for YAML suggestions, formatting and navigation. Save writes to your files.")}</p></div>
</section>
<nav><button id="guide">${local("Take the tour")}</button><button id="settings">${local("Welcome settings")}</button></nav>
</main>
<script nonce="${nonce}">
const api=acquireVsCodeApi();
const get=id=>document.getElementById(id);
const main=document.querySelector('main'),heading=document.querySelector('h1');
// The host ignores these as well while the home is away.
const needsHome=['openAutomation','openScript','openScene','openDashboard','openWorkspace'];
for(const button of document.querySelectorAll('button'))button.onclick=()=>api.postMessage(button.id);
function say(node,text){if(node.textContent!==text)node.textContent=text}
function show({view,title,detail,away,offers}){
 const goes=get(view==='home'?'start':'home'),comes=get(view);
 // Focus only moves along when its own button goes away.
 const held=document.hasFocus()&&!goes.hidden&&goes.contains(document.activeElement);
 say(heading,title);say(get('detail'),detail);
 document.body.classList.toggle('away',away);
 get('tryAgain').hidden=!away;
 for(const id of needsHome){
  const button=get(id);if(!button)continue;
  button.setAttribute('aria-disabled',away);
  if(offers)button.hidden=!offers.includes(id);
 }
 goes.hidden=true;comes.hidden=false;main.hidden=false;
 const next=view==='home'?comes.querySelector('button:not([hidden])'):get('connect');
 if(held)next?.focus({preventScroll:true});
}
window.addEventListener('message',({data})=>{
 if(data.view){show(data);return}
 if(data.reset){get('saved').replaceChildren();get('nearby').replaceChildren();get('homes').hidden=true;say(get('looking'),'');say(get('notice'),'');return}
 if('looking' in data){get('homes').hidden=false;get('homes').classList.add('looks');say(get('looking'),data.looking);return}
 if('notice' in data){say(get('notice'),data.notice);return}
 const row=document.createElement('button');row.className='row';
 const name=document.createElement('span');name.textContent=data.name;
 const detail=document.createElement('small');detail.textContent=get('homes').dataset[data.nearby?'nearby':'saved']+(data.address===data.name?'':' · '+data.address);
 row.append(name,detail);row.onclick=()=>api.postMessage(data.id);
 get(data.nearby?'nearby':'saved').append(row);get('homes').hidden=false;
});
api.postMessage('ready');
</script></body></html>`;
}
