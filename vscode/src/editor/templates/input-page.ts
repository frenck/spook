import { locale, t } from "../../i18n.ts";
import { escape, htmlText, scriptValue } from "../../webview-text.ts";
export function inputPage(home: string, template: string, pick: boolean) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
<style nonce="${nonce}">
main{max-width:760px;margin:2em auto;overflow-wrap:anywhere} h1{font-size:1.55em} h2,label{font-size:1.1em;font-weight:600}
pre,textarea{font:var(--vscode-editor-font-size) var(--vscode-editor-font-family);white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:var(--vscode-textCodeBlock-background)}
textarea{box-sizing:border-box;width:100%;margin:10px 0;resize:vertical;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent)}
button{border:1px solid var(--vscode-contrastBorder,transparent);font:inherit;margin:0 6px 6px 0;border-radius:4px;padding:7px 12px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);cursor:pointer}
button:hover{background:var(--vscode-button-hoverBackground)}button:disabled{opacity:.6;border-style:dashed}
:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
p{line-height:1.5;color:var(--vscode-descriptionForeground)}
</style></head><body><main>
<h1>${htmlText("Template inputs")} · ${escape(home)}</h1>
<pre>${escape(template)}</pre>
<p>${htmlText("Render sends this template and your inputs to this home. State lookups and time are live. No actions run.")}</p>
<label for="inputs">${htmlText("Variables (JSON)")}</label>
<textarea id="inputs" rows="9" spellcheck="false" maxlength="32768" placeholder='{"trigger": {"platform": "state"}}'></textarea>
<button id="render">${htmlText("Render")}</button>
${pick ? `<button id="load">${htmlText("Load recorded inputs…")}</button>` : ""}
<h2>${htmlText("Result")}</h2><pre id="result" role="status">${htmlText("Enter sample values or use {} for no inputs.")}</pre>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi(), input=document.querySelector("textarea"), result=document.querySelector("#result");
const buttons=document.querySelectorAll("button");
function pending(value){buttons.forEach(b=>b.disabled=value);input.readOnly=value}
buttons.forEach(button=>button.onclick=()=>{
  pending(true);
  result.textContent=button.id==="load"?${scriptValue(t("Loading…"))}:${scriptValue(t("Rendering…"))};
  api.postMessage({action:button.id,text:input.value});
});
input.oninput=()=>{result.textContent=${scriptValue(t("Render to update the result."))}};
window.addEventListener("message",({data})=>{
  pending(false);
  if(data.sample!==undefined)input.value=data.sample;
  result.textContent=data.result;
});
</script></body></html>`;
}
