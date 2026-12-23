import { escape, htmlText as local } from "../../webview-text.ts";
import { locale } from "../../i18n.ts";
import { styles } from "./styles.ts";

export function problemPage(report: string) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${escape(locale)}"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${local("Report a Problem")}</title><style nonce="${nonce}">${styles}
pre {margin:18px 0;padding:16px;border:1px solid var(--line);border-radius:9px;white-space:pre-wrap;font:var(--vscode-editor-font-size)/1.5 var(--vscode-editor-font-family)}
h2 {margin-top:22px}</style></head>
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
