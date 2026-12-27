import type { Webview } from "vscode";

import { locale } from "../i18n.ts";
import { drawGhost } from "../pages/ghost.ts";
import { pageHead } from "../pages/head.ts";
import { escape, htmlText as local } from "../webview-text.ts";
import type { Place } from "./address.ts";

// One sentence for each place, so the person never looks for what does not work
// there.
function purpose(place: Place) {
  switch (place) {
    case "desktop":
      return local(
        "Open and edit the automations, scripts, scenes and dashboards of your home, and its configuration folder. No SSH, Samba or local copy needed.",
      );
    case "web":
      return local(
        "Open and edit the automations, scripts, scenes and dashboards of your home, and its configuration folder, in this browser. It needs an HTTPS address to reach your home.",
      );
    case "studio":
      return local(
        "Open and edit the automations, scripts, scenes and dashboards of the home Studio Code Server runs on, next to its configuration files.",
      );
  }
}

const welcomeStyles = `
main{margin-top:clamp(4px,6vh - 42px,32px);padding-top:0}
header{display:block;text-align:center}
.mascot{margin:auto;position:relative;width:180px;background:radial-gradient(ellipse,rgba(36,254,253,.12),transparent 68%)}
.mascot:before,.mascot:after{content:'✦';position:absolute;left:15%;top:20%;font-size:17px;color:var(--accent)}
.mascot:after{left:80%;top:51%;font-size:12px}
.mascot .ghost{width:112px;height:112px;margin:auto}
.mascot .ghost>div{animation:none}
.away .mascot{visibility:hidden}
/* The first thing people see of Spook has the one large title. */
h1{font-size:clamp(26px,5vw,36px)}
header p{margin:10px auto 0;max-width:48ch}
#notice:empty{display:none}
#detail{min-height:1.55em}
#connect,#openAutomation{margin-top:22px}
#actions{display:flex;justify-content:center;flex-wrap:wrap;gap:6px 18px;margin-top:16px}
#homes{margin-top:22px;text-align:start}
#homes.looks{min-height:7.5em}
#looking{max-width:none}
.row:after{content:'→';font-size:1.3em;color:var(--accent)}
.info{margin-top:28px;border-block:1px solid var(--line);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,215px),1fr));gap:26px}
.info p{margin-top:5px}
nav{justify-content:center;gap:5px 18px;margin-top:13px}
.support{display:flex;justify-content:flex-end;align-items:center;flex-wrap:wrap;gap:4px;padding:14px 20px 0;color:var(--muted)}
`;

// An app cannot install Spook, so in Studio that is up to the person.
function needs(place: Place) {
  return place === "studio"
    ? local(
        "You need Spook in Home Assistant. You install it there, in the Marketplace, and this window notices when it is ready.",
      )
    : local(
        "You need an administrator account and Spook in Home Assistant. Spook can be installed on the way.",
      );
}

// Home names arrive separately and are rendered with textContent.
export function welcomeHtml(nonce: string, place: Place, webview?: Webview) {
  const ghost = drawGhost(webview, ["happy"], "happy");
  const studio = place === "studio";
  return `<!doctype html>
<html lang="${escape(locale)}">${pageHead({ nonce, style: welcomeStyles, policy: ghost.policy })}
<body>
<aside class="support">${local("Like Spook?")} <button id="star" class="link">☆ ${local("Star it on GitHub")}</button></aside>
<main hidden><header>
<div class="mascot" aria-hidden="true">${ghost.html}</div>
<h1 aria-live="polite">${local("Welcome to Spook")}</h1>
<div id="start">
<p>${purpose(place)}</p>
<p id="need">${needs(place)}</p>
<section id="homes" data-nearby="${local("Nearby")}" data-saved="${local("Saved")}" hidden><h2>${local("Your homes")}</h2><div id="saved"></div><div id="nearby"></div><p id="looking" role="status"></p></section>
<button id="connect" class="primary">${local("Connect by Address…")}</button>
<p><button id="hallway" class="link">${local("Try the Hallway")}</button></p>
<p role="status" id="notice"></p>
</div>
<div id="home" hidden>
<p><span role="status" id="detail"></span> <button id="tryAgain" class="link" hidden>${local("Try Again")}</button></p>
<button id="openAutomation" class="primary">${local("Open an Automation…")}</button>
<div id="actions">
<button id="openScript" class="link">${local("Open Script…")}</button>
<button id="openScene" class="link">${local("Open Scene…")}</button>
<button id="openDashboard" class="link">${local("Open Dashboard…")}</button>
<button id="showPanel" class="link">${local("Show Home Assistant Sidebar")}</button>
${studio ? "" : `<button id="openConfigurationFolder" class="link">${local("Open Configuration Folder")}</button>`}
<button id="another" class="link">${local("Connect to Another Home…")}</button>
</div>
</div>
</header>
<section class="info">
<div><h3>${local("Home Assistant sidebar")}</h3><p>${local("Edit UI-managed automations, scripts, scenes and dashboards. Use the Spook sidebar for repairs, logs and runs. Auto Save keeps drafts local until you save explicitly.")}</p></div>
<div><h3>${studio ? local("Local YAML") : local("Explorer")}</h3><p>${studio ? local("Open your configuration folder for YAML suggestions, formatting and navigation. Save writes to your files.") : local("Open the configuration folder of your home. Save and Auto Save write its files directly to your home.")}</p></div>
</section>
<nav><button id="guide" class="link">${local("Take the tour")}</button><button id="settings" class="link">${local("Welcome settings")}</button></nav>
</main>
<script nonce="${nonce}">
const api=acquireVsCodeApi();
const get=id=>document.getElementById(id);
const main=document.querySelector('main'),heading=document.querySelector('h1');
const rows=new Map();
// The host ignores these as well while the home is away.
const needsHome=['openAutomation','openScript','openScene','openDashboard','openConfigurationFolder'];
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
 if(data.reset){rows.clear();get('saved').replaceChildren();get('nearby').replaceChildren();get('homes').hidden=true;say(get('looking'),'');say(get('notice'),'');return}
 if('looking' in data){get('homes').hidden=false;get('homes').classList.add('looks');say(get('looking'),data.looking);return}
 if('notice' in data){say(get('notice'),data.notice);return}
 let row=rows.get(data.id);
 if(!row){
  row=document.createElement('button');row.className='row';
  row.append(document.createElement('span'),document.createElement('small'));
  row.onclick=()=>api.postMessage(data.id);
  rows.set(data.id,row);
  get(data.nearby?'nearby':'saved').append(row);get('homes').hidden=false;
 }
 say(row.firstChild,data.name);
 say(row.lastChild,get('homes').dataset[data.nearby?'nearby':'saved']+(data.address===data.name?'':' · '+data.address));
});
api.postMessage('ready');
</script></body></html>`;
}
