import { locale, t } from "../../i18n.ts";
import { pageHead } from "../../pages/head.ts";
import { escape, htmlText as local } from "../../webview-text.ts";

export function problemPage(report: string) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${escape(locale)}">${pageHead({ nonce, title: t("Report a Problem"), style: "h2 {margin-top:22px}" })}
<body><main>
<h1>${local("Report a Problem")}</h1>
<p>${local("This is everything that gets copied: versions, where VS Code runs, what your Spook can do and the last lines of the Spook log. It has no addresses, names, entities, states or YAML.")}</p>
<h2 id="report">${local("The report")}</h2>
<pre lang="en" tabindex="0" role="region" aria-labelledby="report">${escape(report)}</pre>
<nav aria-label="${local("Report a Problem")}">
  <button class="primary" data-action="report">${local("Copy and Open the Issue Form")} ↗</button>
  <button data-action="copy">${local("Copy")}</button>
</nav>
<p>${local("Nothing is sent. The form opens in your browser. Paste the report there and tell what happened.")}</p>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi();
for(const button of document.querySelectorAll("button")) button.addEventListener("click",()=>api.postMessage(button.dataset.action));
</script></body></html>`;
}
