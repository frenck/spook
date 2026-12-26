import type { LogEntry } from "./diagnostics-model.ts";
import type { Integration } from "./integrations.ts";
import { safeLink } from "./redaction.ts";

// Where the makers of an integration want to hear about a problem.
export type ReportPlace = {
  // What a person reads before going there.
  name: string;
  existing: string;
  form: string;
};

const coreRepository = "github.com/home-assistant/core";
const spookRepository = "github.com/frenck/spook";

function onGitHub(
  repository: string,
  terms: (string | undefined)[],
  form: string,
  fields: Record<string, string> = {},
): ReportPlace {
  const issues = `https://${repository}/issues`;
  const query = ["is:issue", ...terms].filter(Boolean).join(" ");
  const filledIn = new URLSearchParams(fields).toString();
  return {
    name: repository,
    existing: `${issues}?${new URLSearchParams({ q: query })}`,
    form: `${issues}/${form}${filledIn && "?" + filledIn}`,
  };
}

// The maker of a custom integration wrote this address, and that can be anybody.
function trackerOf({ issueTracker }: Integration) {
  const link = safeLink(issueTracker);
  if (!link) return;

  const url = new URL(link);
  const { protocol, hostname, port } = url;
  // On the internet by name, so never an address at home.
  const byName = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(hostname);
  if (protocol === "https:" && !port && byName) return url;
}

// Without a place there is nowhere to go. A custom integration never leads to
// Home Assistant, also not when its manifest says so.
export function reportPlace(
  integration: Integration,
  raised: LogEntry["raised"],
  homeassistant: string | undefined,
): ReportPlace | undefined {
  const { domain, name, custom, version, documentation } = integration;
  if (!custom)
    return onGitHub(
      coreRepository,
      [`label:"integration: ${domain}"`, raised],
      "new",
      {
        template: "bug_report.yml",
        ...(homeassistant && { version: homeassistant }),
        integration_name: name,
        ...(documentation && { integration_link: documentation }),
      },
    );
  if (domain === "spook")
    return onGitHub(spookRepository, [raised], "new", {
      template: "bug_report.yml",
      ...(version && { version }),
      ...(homeassistant && { homeassistant }),
    });

  const tracker = trackerOf(integration);
  if (!tracker) return;

  const { hostname, href } = tracker;
  const elsewhere = { name: hostname, existing: href, form: href };
  if (!/^(?:www\.)?github\.com$/.test(hostname)) return elsewhere;

  const path = decodeURIComponent(tracker.pathname);
  if (/^\/+home-assistant(?:\/|$)/i.test(path)) return;

  const repository =
    /^\/([\w-]+\/[\w.-]+?)(?:\.git)?(?:\/issues(?:\/.*)?)?\/?$/.exec(path)?.[1];
  return repository
    ? onGitHub(`github.com/${repository}`, [raised], "new/choose")
    : elsewhere;
}
