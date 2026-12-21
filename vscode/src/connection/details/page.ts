import { escape, htmlText as local } from "../../webview-text.ts";
import { locale, t } from "../../i18n.ts";
import { homeAssistantLogo } from "../../home-assistant-logo.ts";
import { displayName, studioHome } from "../home.ts";
import type { Remote } from "../session.ts";
import {
  activityRows,
  type connectionReport,
  featureGroups,
} from "./report.ts";
import { styles } from "./styles.ts";

type Row = { label: string; description: string };
function rows(entries: Row[]) {
  return (
    "<dl>" +
    entries
      .map(
        ({ label, description }) =>
          `<div><dt>${escape(label)}</dt><dd>${escape(description)}</dd></div>`,
      )
      .join("") +
    "</dl>"
  );
}

function sessionActivity(entries: ReturnType<typeof activityRows>) {
  const stat = (key: string) => {
    const row = entries.find((r) => r.key === key);
    return row?.metric?.toString() ?? row?.description;
  };
  const grouped = (group: "requests" | "active") =>
    entries
      .filter((r) => r.group === group)
      .map((r) => ({
        label: r.category ?? r.label,
        description: r.description,
      }));
  const requests = grouped("requests");
  const subscriptions = grouped("active");
  const metrics: [string, string | undefined][] = [
    ["Requests", stat("Recent requests")],
    ["Pending", stat("Pending requests")],
    ["Subscriptions", stat("Active subscriptions")],
    ["Failed", stat("Failures")],
  ];
  return `<section>
    <header><h2>${local("Session activity")}</h2><button data-action="copy" title="${local("Copy counts and timings without home or account details")}">${local("Copy Session Activity")}</button></header>
    <div class="metrics">${metrics.map(([label, value]) => `<div><strong>${escape(value ?? "—")}</strong>${local(label)}</div>`).join("")}</div>
    ${rows(entries.filter((r) => r.key === "Latency" || r.key === "Failures"))}
    ${
      requests.length
        ? `<details open><summary>${local("Requests by category")}</summary>
      ${rows(requests)}</details>`
        : ""
    }
    ${subscriptions.length ? `<details><summary>${local("Active subscriptions")}</summary>${rows(subscriptions)}</details>` : ""}
    <p>${local("Includes the last 100 completed requests. Copying excludes home and account details.")}</p>
  </section>`;
}

export function detailsPage(
  remote: Remote,
  report: Awaited<ReturnType<typeof connectionReport>>,
  desktop: boolean,
  extension: string,
  canSignOut: boolean,
) {
  const nonce = crypto.randomUUID();
  const { client, home } = remote;
  const { result } = client;
  const studio = home === studioHome;
  const activity = client.activity?.();
  const groups = (supported: boolean) =>
    featureGroups(result.capabilities, supported, desktop);
  const missing = groups(false);
  const supported = groups(true);
  const ok = report.latency !== undefined;
  return `<!doctype html>
<html lang="${escape(locale)}"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${local("Connection Details")}</title><style nonce="${nonce}">${styles}</style></head>
<body><main>
<header class="top"><span class="kicker">${local("Connection Details")}</span><button data-action="test" data-testing="${local("Testing…")}">${local("Test Connection")}</button></header>
<div class="hero">
  ${homeAssistantLogo.replace("<svg ", '<svg class="mark" aria-hidden="true" ')}
  <div class="identity"><h1>${escape(remote.name)}</h1><span>${studio ? "Studio Code Server" : escape(home)}</span></div>
  <div class="state ${ok ? "" : "failed"}" role="status">${escape(report.status)}</div>
</div>
<nav aria-label="${local("Connection controls")}">
  <button class="primary" data-action="openHome">${local("Open Home Assistant")} ↗</button>
  <button data-action="connect">${local("Switch Home…")}</button>
  <button data-action="reconnect">${local("Reconnect")}</button>
  <button data-action="disconnect" title="${local("Close this connection and keep any saved sign-in")}">${local("Disconnect")}</button>
</nav>
<div class="overview">
<section><header><h2>${local("Account")}</h2>${canSignOut ? `<button data-action="signOut">${local("Sign Out")}</button>` : ""}</header>
<h3>${escape(report.identity)}</h3><span>${escape(report.permissions)}</span>
<p>${canSignOut ? local("Disconnect keeps your saved sign-in. Sign Out revokes it for all windows using this session.") : local("Remote edits require administrator access. Local YAML works offline.")}</p></section>
<section><h2>${local("Versions")}</h2>${rows([
    {
      label: "Home Assistant",
      description: displayName(client.homeassistant, t("Unknown")),
    },
    { label: "Spook", description: displayName(result.version, t("Unknown")) },
    { label: t("Extension"), description: String(extension) },
    { label: t("Protocol"), description: String(result.protocol) },
  ])}</section>
</div>
${activity ? sessionActivity(activityRows(activity)) : ""}
<section><header><h2>${local("Editor access")}</h2><button data-action="mcpStatus">${local("Copilot and MCP…")}</button></header>
<p>${local("MCP server")} · ${escape(report.mcp)}</p>
${supported.length ? `<details><summary>${local("Supported by this Spook version")}</summary>${rows(supported)}</details>` : ""}
${missing.length ? `<details><summary>${local("Unavailable on this home")}</summary><p>${local("Check for Spook updates and reconnect.")}</p>${rows(missing)}</details>` : ""}
</section>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi();
for(const button of document.querySelectorAll("button")) button.addEventListener("click",()=>{
 if(button.dataset.action==="test"){ button.disabled=true; button.textContent=button.dataset.testing; }
 api.postMessage(button.dataset.action);
});
</script></body></html>`;
}
