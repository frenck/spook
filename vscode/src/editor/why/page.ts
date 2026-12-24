import { t } from "../../i18n.ts";
import { htmlText, scriptValue } from "../../webview-text.ts";
import { answerPage } from "../answer/page.ts";

const whyStyles = `
#answer .source{font-size:.92em}
.ask{display:inline;padding:0;border:0;background:none;color:var(--accent);text-align:left;text-decoration:underline;font-weight:600;overflow-wrap:anywhere}
.ask:hover{background:none}
.ask[aria-disabled=true]{text-decoration:none}
`;

export function whyPage(home: string) {
  return answerPage({
    home,
    title: t("Why"),
    style: whyStyles,
    body: `<p id="about"></p>
<nav aria-label="${htmlText("Ask")}">
<button data-action="back" id="back" hidden>${htmlText("Back")}</button>
<button data-action="again" id="again" class="primary">${htmlText("Ask Again")}</button>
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
  const button=press(piece.name,piece.target,"ask");
  button.setAttribute("aria-label",${scriptValue(t("{0}, ask why", "{0}"))}.replace("{0}",()=>piece.name));
  button.title=piece.id;
  return button;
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
});
`;
}
