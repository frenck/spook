import { compareText, listText, t } from "../../i18n.ts";
// What a home can reload, read from the services it advertises right now.
// Nothing here is a fixed menu: a reload that the home does not offer (an
// integration that is not installed, an older Home Assistant) is not listed.

export const reloadGroups = [
  "Automations and scripts",
  "Scenes",
  "Templates",
  "Helpers",
  "Themes",
  "Core",
  "Integrations",
  "Everything",
] as const;

export type ReloadGroup = (typeof reloadGroups)[number];

export interface ReloadTarget {
  domain: string;
  service: string;
  label: string;
  group: ReloadGroup;
  // What a reload replaces. Shown before the person confirms.
  scope: string;
  // Reloads many integrations at once instead of one thing.
  broad: boolean;
}

type Known = Pick<ReloadTarget, "label" | "group" | "scope">;

const known = new Map<string, Known>([
  [
    "automation.reload",
    {
      label: "Automations",
      group: "Automations and scripts",
      get scope() {
        return t(
          "Added, changed and removed automations across all YAML files and the automation editor.",
        );
      },
    },
  ],
  [
    "script.reload",
    {
      label: "Scripts",
      group: "Automations and scripts",
      get scope() {
        return t(
          "Added, changed and removed scripts across all YAML files and the script editor.",
        );
      },
    },
  ],
  [
    "scene.reload",
    {
      label: "Scenes",
      group: "Scenes",
      get scope() {
        return t(
          "All YAML scenes. This also removes dynamically created scenes.",
        );
      },
    },
  ],
  [
    "template.reload",
    {
      label: "Template entities",
      group: "Templates",
      get scope() {
        return t(
          "Template sensors and other template entities defined in YAML.",
        );
      },
    },
  ],
  [
    "homeassistant.reload_custom_templates",
    {
      label: "Custom templates",
      group: "Templates",
      get scope() {
        return t("Jinja macros from the custom_templates folder.");
      },
    },
  ],
  [
    "frontend.reload_themes",
    {
      label: "Themes",
      group: "Themes",
      get scope() {
        return t("Dashboard themes defined in YAML.");
      },
    },
  ],
  [
    "homeassistant.reload_core_config",
    {
      label: "Core settings",
      group: "Core",
      get scope() {
        return t(
          "Core YAML settings, including customizations, units and allowlists. Integrations in packages have their own reloads.",
        );
      },
    },
  ],
  [
    "person.reload",
    {
      label: "People",
      group: "Core",
      get scope() {
        return t("People defined in YAML.");
      },
    },
  ],
  [
    "zone.reload",
    {
      label: "Zones",
      group: "Core",
      get scope() {
        return t("Zones defined in YAML.");
      },
    },
  ],
]);

// Helpers are all alike: one reload per helper type, defined in YAML.
const helpers: Record<string, string> = {
  counter: "Counters",
  group: "Groups",
  input_boolean: "Toggle helpers",
  input_button: "Button helpers",
  input_datetime: "Date and time helpers",
  input_number: "Number helpers",
  input_select: "Dropdown helpers",
  input_text: "Text helpers",
  schedule: "Schedules",
  timer: "Timers",
};

for (const [domain, label] of Object.entries(helpers))
  known.set(`${domain}.reload`, {
    label,
    group: "Helpers",
    get scope() {
      return t("{0} defined in YAML.", t(label));
    },
  });

export function serviceOf({ domain, service }: ReloadTarget) {
  return `${domain}.${service}` as const;
}

// Several reloads that somebody confirms at once.
export function together(targets: ReloadTarget[]): ReloadTarget {
  if (targets.length === 1) return targets[0];
  return {
    ...targets[0],
    label: listText(targets.map(({ label }) => label)),
    scope: targets.map(({ scope }) => scope).join(" "),
    broad: targets.some(({ broad }) => broad),
  };
}

export const reloadAll: ReloadTarget = {
  domain: "homeassistant",
  service: "reload_all",
  get label() {
    return t("All YAML configuration");
  },
  group: "Everything",
  broad: true,
  get scope() {
    return t(
      "Core settings, themes, custom templates and supported integration reloads, including scenes. Dynamically created scenes may be removed.",
    );
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function titleCase(domain: string) {
  const words = domain.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// A reload that asks for input cannot be started from a list.
function needsInput(description: unknown) {
  if (!isRecord(description) || !isRecord(description.fields)) return false;
  return Object.values(description.fields).some(
    (field) => isRecord(field) && field.required === true,
  );
}

function target(domain: string, service: string): ReloadTarget | undefined {
  const name = `${domain}.${service}`;
  if (name === `${reloadAll.domain}.${reloadAll.service}`) return reloadAll;

  const entry = known.get(name);
  if (entry)
    return { domain, service, broad: false, ...entry, label: t(entry.label) };

  // Any other integration that offers the standard reload action.
  if (service !== "reload") return undefined;
  return {
    domain,
    service,
    broad: false,
    label: t("{0} integration", titleCase(domain)),
    group: "Integrations",
    scope: t("Runs the {0} integration’s reload action.", domain),
  };
}

const safeName = /^[a-z0-9_]+$/;

// `services` is the result of the `get_services` command: a mapping of
// domain to a mapping of service name to its description.
export function reloadTargets(services: unknown): ReloadTarget[] {
  if (!isRecord(services)) return [];
  const targets: ReloadTarget[] = [];

  for (const [domain, domainServices] of Object.entries(services)) {
    if (!safeName.test(domain) || !isRecord(domainServices)) continue;

    for (const [service, description] of Object.entries(domainServices)) {
      if (!safeName.test(service) || needsInput(description)) continue;

      const found = target(domain, service);
      if (found) targets.push(found);
    }
  }

  return targets.sort(
    (a, b) =>
      reloadGroups.indexOf(a.group) - reloadGroups.indexOf(b.group) ||
      compareText(a.label, b.label),
  );
}

export function reloadFor(domain: string): `${string}.${string}` {
  switch (domain) {
    case "themes":
      return "frontend.reload_themes";
    case "homeassistant":
    case "customize":
    case "customize_domain":
    case "customize_glob":
      return "homeassistant.reload_core_config";
    default:
      return `${domain}.reload`;
  }
}

// YAML only changes the order of the services the home already offered.
export function groupReloads(
  targets: ReloadTarget[],
  domains: readonly string[],
): { label: string; targets: ReloadTarget[]; suggested: boolean }[] {
  const relevant = new Set<string>(domains.map(reloadFor));
  const first = "For this YAML";
  const groups = new Map<string, ReloadTarget[]>(
    [first, ...reloadGroups].map((label) => [label, []]),
  );
  const seen = new Set<string>();
  for (const target of targets) {
    const name = target.domain + "." + target.service;
    if (seen.has(name)) continue;
    seen.add(name);
    const promote = !target.broad && relevant.has(name);
    groups.get(promote ? first : target.group)!.push(target);
  }
  return Array.from(groups, ([label, targets]) => ({
    label,
    targets,
    suggested: label === first,
  })).filter((group) => group.targets.length);
}
