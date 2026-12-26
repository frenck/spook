import type { Webview } from "vscode";

import { t } from "../../i18n.ts";
import { htmlText, scriptValue } from "../../webview-text.ts";
import { answerPage } from "../answer/page.ts";

const whyStyles = `
#answer .source{font-size:.92em}
`;

export function whyPage(home: string, webview?: Webview) {
  return answerPage({
    home,
    title: t("Why"),
    webview,
    moods: ["looking", "puzzled"],
    style: whyStyles,
    body: `<p id="about"></p>
<nav aria-label="${htmlText("Ask")}">
<button data-action="back" id="back" hidden>${htmlText("Back")}</button>
<button data-action="again" id="again">${htmlText("Ask Again")}</button>
<button data-action="time" id="time"></button>
<button data-action="other" id="other" hidden>${htmlText("Why Did This Not Run?")}</button></nav>
<section id="answer" aria-labelledby="heading"></section>
<div id="notes"></div>`,
    script: whyScript(),
  });
}

function whyScript() {
  return `
function asking(piece){
  const button=press(piece.name,piece.target,"link within");
  button.setAttribute("aria-label",${scriptValue(t("{0}, ask why", "{0}"))}.replace("{0}",()=>piece.name));
  button.title=piece.id;
  return button;
}
// Back to the name or button that opened the next answer, scrolled the same way.
// When it is no longer there, the answer starts at its top.
function comeBack({action,target,scroll}){
  const left=[...document.querySelectorAll("button")].find(button=>
    !button.hidden&&(action?button.dataset.action===action:button.dataset.target===String(target)));
  if(document.hasFocus())(left||el("heading")).focus({preventScroll:true});
  window.scrollTo(0,left?scroll:0);
}
window.addEventListener("message",({data})=>{
  if(data.version!==shown)answer(data);
  announce("status",data.status);
  announce("about",data.about);
  el("back").hidden=!data.back;
  el("other").hidden=!data.other;
  el("time").textContent=data.time;
  for(const button of document.querySelectorAll("button"))
    if(button.id!=="back")enable(button,data.offline||(data.asking&&button.closest("nav")!==null));
  if(data.left)comeBack(data.left);
});
`;
}
