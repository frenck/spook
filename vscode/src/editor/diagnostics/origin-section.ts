import { locale } from "../../i18n.ts";
import { escape, htmlText } from "../../webview-text.ts";
import { button } from "./detail-parts.ts";
import type { Integration } from "./integrations.ts";
import type { LogReport } from "./log-report.ts";

// What did not answer raises one of these, and so do many mistakes.
const networkOrSignIn =
  /Timeout|Connect|NotReady|Auth|Login|Unauthorized|Forbidden|Credential/;

function comesFrom({ domain, name, version, ...more }: Integration) {
  if (domain === "spook" && more.custom)
    return htmlText("This comes from Spook itself.");
  if (!more.custom)
    return htmlText(
      "This comes from {0}, which is built into Home Assistant.",
      name,
    );
  return more.replacesBuiltIn
    ? customCopy(name)
    : htmlText(
        "This comes from {0}, a custom integration.",
        version ? `${name} ${version}` : name,
      );
}

function customCopy(name: string) {
  return htmlText(
    "You run a custom copy of {0}, in place of the one that is built into Home Assistant. Update or remove it first.",
    name,
  );
}

function sentences({ entry: { origin }, integration }: LogReport) {
  if (!origin)
    return [
      htmlText(
        "Home Assistant did not say which integrations it has, so Spook cannot tell where this comes from.",
      ) + htmlText(" Refresh to try again."),
    ];

  switch (origin.certainty) {
    case "sure":
      return [
        comesFrom(origin.integrations[0]),
        htmlText(
          "That is where it broke. The cause can be somewhere else, like a device, a service or a library.",
        ),
      ];
    case "probably": {
      const names = new Intl.ListFormat(locale, { type: "disjunction" }).format(
        origin.integrations.map(({ name }) => name),
      );
      return [
        htmlText("This may come from {0}. Spook is not sure.", names),
        ...(integration?.replacesBuiltIn ? [customCopy(integration.name)] : []),
      ];
    }
    case "unknown":
      return [htmlText("Home Assistant does not say where this comes from.")];
  }
}

function choices({ entry: { origin }, integration }: LogReport) {
  if (origin?.certainty !== "probably") return "";

  const buttons = origin.integrations.map(({ domain, name, custom }) => {
    const label = custom
      ? htmlText("{0}, a custom integration", name)
      : htmlText("{0}, built into Home Assistant", name);
    return `<button class="pick" data-action="choose" data-value="${escape(domain)}" aria-pressed="${domain === integration?.domain}">${label}</button>`;
  });
  return `<p id="choose">${htmlText("Which one do you think it is?")}</p>
<nav aria-labelledby="choose">${buttons.join("")}</nav>`;
}

function nextSteps(report: LogReport, main: boolean) {
  const { entry, integration, place, hasTraceback } = report;
  if (place) {
    const hint = networkOrSignIn.test(entry.raised ?? "")
      ? `<p class="aside">${htmlText("The device or service may not have answered. Check that first.")}</p>`
      : "";
    return `<nav aria-labelledby="origin">
${button("search", htmlText("Look for Existing Reports on {0}", place.name), { main, title: place.existing })}
${hasTraceback ? button("report", htmlText("Write a New Report")) : ""}
</nav>${hint}`;
  }
  if (integration)
    return `<p>${htmlText("This integration does not say where to report a problem with it. Look at the page you got it from.")}</p>`;
  return entry.origin?.certainty === "unknown" && hasTraceback
    ? `<nav>${button("clipboard", htmlText("Copy for a Report"))}</nav>`
    : "";
}

// With `main`, looking for reports is the main button of the page.
export function originSection(report: LogReport, main: boolean) {
  const { worthReporting } = report;
  return `<section aria-labelledby="origin"><h2 id="origin">${htmlText("Where it comes from")}</h2>
${sentences(report)
  .map((sentence) => `<p>${sentence}</p>`)
  .join("")}
${worthReporting ? choices(report) + nextSteps(report, main) : ""}
</section>`;
}
