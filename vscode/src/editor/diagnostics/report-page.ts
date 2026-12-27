import { locale } from "../../i18n.ts";
import { pageHead } from "../../pages/head.ts";
import { escape, htmlText } from "../../webview-text.ts";
import { button, goOnScript } from "./detail-parts.ts";
import type { ReportPlace } from "./report-place.ts";

// Everything that gets copied, before it is, and where it goes after that.
export function reportPage(text: string, place: ReportPlace, version: number) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${locale}">${pageHead({ nonce, style: "h2 {margin-top:22px} nav {margin-top:16px}" })}
<body><main>
<h1 tabindex="-1">${htmlText("Write a New Report")}</h1>
<p>${htmlText("This is everything that gets copied. Spook took out what looks like a password, a network address or a location. A name can still be in it, so read it first.")}</p>
<h2 id="report">${htmlText("The report")}</h2>
<pre lang="en" tabindex="0" role="region" aria-labelledby="report">${escape(text)}</pre>
<nav aria-label="${htmlText("Actions")}">
${button("send", htmlText("Copy and Open {0}", place.name), { main: true, title: place.form })}
${button("clipboard", htmlText("Copy"))}
${button("back", htmlText("Back"))}
</nav>
<p>${htmlText("Spook sends nothing. The form opens in your browser, sometimes with your version of Home Assistant and the name of the integration filled in. Paste the report there and tell what happened.")}</p>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi();
${goOnScript("h1")}
for(const button of document.querySelectorAll("button"))button.addEventListener("click",()=>api.postMessage({version:${version},action:button.dataset.action}));
</script></body></html>`;
}
