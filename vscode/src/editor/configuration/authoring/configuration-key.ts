import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import type { HoverCard } from "../../hover/hover-card.ts";
import {
  catalogDomain,
  integrationScopes,
  integrationFields,
  integrationSections,
} from "./integration-scopes.ts";
import { templateKeys } from "./template-keys.ts";

export type Fields = Record<
  string,
  [title: string, description: string, docs?: string]
>;
type Match = { start: number; end: number; card: HoverCard };

const dashboards = "/dashboards/dashboards/";
const sections: Fields = {
  ...integrationSections,
  homeassistant: [
    "Home Assistant settings",
    "Set the name, location and units for your home. This section also holds packages and entity customizations.",
  ],
  default_config: [
    "Default configuration",
    "Load the standard set of Home Assistant integrations. Leave the value empty to use the defaults.",
  ],
  automation: [
    "Automations",
    "Define what triggers each automation, which conditions must hold and what actions to run.",
    "/docs/automation/yaml/",
  ],
  script: [
    "Scripts",
    "Give a sequence of actions a name so you can run it from an automation, a dashboard or another script.",
  ],
  scene: [
    "Scenes",
    "Capture the states you want several entities to have when you activate a scene.",
  ],
  template: [
    "Template entities",
    "Use templates to calculate entity states and attributes from other data in your home.",
  ],
  frontend: [
    "Frontend",
    "Customize the Home Assistant interface with themes and extra JavaScript modules.",
  ],
  lovelace: [
    "Dashboards",
    "Register dashboards stored in YAML files and the resources their cards use.",
    dashboards,
  ],
  recorder: [
    "Recorder",
    "Choose which events and state changes to store in the database and how long to keep them.",
  ],
  http: [
    "HTTP server",
    "The HTTP server serves the interface and APIs. After migration, manage it under Settings → System → Network.",
  ],
  logger: [
    "Logger",
    "Choose how much detail Home Assistant logs for the whole system or for individual integrations.",
  ],
  group: [
    "Groups",
    "Combine several entities so you can check their state or control them together.",
  ],
  input_boolean: [
    "Toggle helpers",
    "Create on/off switches to remember choices or control when automations run.",
  ],
  input_button: [
    "Button helpers",
    "Create buttons you can press to trigger automations.",
  ],
  input_datetime: [
    "Date and time helpers",
    "Store a date, a time or both for use in automations and scripts.",
  ],
  input_number: [
    "Number helpers",
    "Create adjustable numbers with a minimum, maximum and step size.",
  ],
  input_select: [
    "Dropdown helpers",
    "Let someone choose one option from a list and use that choice in automations.",
  ],
  input_text: [
    "Text helpers",
    "Store editable text for templates, automations and scripts.",
  ],
  timer: [
    "Timers",
    "Create countdowns that automations can start, pause or respond to when they finish.",
  ],
  counter: [
    "Counters",
    "Track a count that actions can increase, decrease or reset.",
  ],
  schedule: [
    "Schedules",
    "Define weekly time blocks when a schedule should be on.",
  ],
  sensor: [
    "Sensors",
    "Configure sensor platforms that report measurements or other values.",
  ],
  binary_sensor: [
    "Binary sensors",
    "Configure sensors that report one of two states, such as open or closed.",
  ],
  light: ["Lights", "Configure light platforms and groups of lights."],
  switch: [
    "Switches",
    "Configure switch platforms that control power or other on/off functions.",
  ],
  cover: [
    "Covers",
    "Configure platforms for blinds, shutters, garage doors and other covers.",
  ],
  fan: ["Fans", "Configure fan platforms to control airflow."],
  climate: [
    "Climate",
    "Configure platforms for heating, cooling and other climate controls.",
  ],
  mqtt: ["MQTT", "Define entities that exchange messages with an MQTT broker."],
  notify: [
    "Notifications",
    "Configure notification services and groups of recipients.",
  ],
  history: [
    "History",
    "Show how entity states have changed over time using data stored by Recorder.",
  ],
  logbook: [
    "Activity",
    "Choose which events and state changes appear in the activity feed.",
  ],
  person: [
    "People",
    "Link device trackers to a person to track their location.",
  ],
  zone: [
    "Zones",
    "Define places on the map that automations can use when someone enters or leaves.",
  ],
  shell_command: [
    "Shell commands",
    "Make named shell commands available as actions in scripts and automations.",
  ],
  rest_command: [
    "REST commands",
    "Define HTTP requests that scripts and automations can send as actions.",
  ],
  conversation: [
    "Conversation",
    "Define sentences that Assist can match to intents.",
  ],
  intent_script: [
    "Intent scripts",
    "Choose the actions and spoken response for a recognized intent.",
  ],
  utility_meter: [
    "Utility meters",
    "Track consumption over a billing period using readings from a sensor.",
  ],
};

const settings: Record<string, Fields> = {
  homeassistant: {
    name: [
      "Home name",
      "Give this Home Assistant instance a name to distinguish it from your other homes.",
    ],
    packages: [
      "Packages",
      "Group related settings from several integrations under one package name. A package can live in its own YAML file.",
      "/docs/configuration/packages/",
    ],
    latitude: [
      "Latitude",
      "Set how far north or south of the equator your home is, in decimal degrees.",
    ],
    longitude: [
      "Longitude",
      "Set how far east or west of the prime meridian your home is, in decimal degrees.",
    ],
    elevation: [
      "Elevation",
      "Set the height of your home above sea level in meters.",
    ],
    radius: [
      "Home zone radius",
      "Set the distance in meters from the center of your home zone to its edge.",
    ],
    unit_system: [
      "Unit system",
      "Choose the default units Home Assistant uses for measurements.",
    ],
    temperature_unit: [
      "Temperature unit",
      "Choose Celsius or Fahrenheit independently of the unit system.",
    ],
    time_zone: [
      "Time zone",
      "Set the local time zone for schedules and time-based automations, for example Europe/Amsterdam.",
    ],
    country: ["Country", "Set the two-letter country code for your home."],
    internal_url: [
      "Internal URL",
      "Set the address used to reach Home Assistant from your local network.",
    ],
    external_url: [
      "External URL",
      "Set the address used to reach Home Assistant from outside your local network.",
    ],
    customize: [
      "Entity customizations",
      "Override attributes such as the display name or icon for individual entity IDs.",
    ],
    customize_domain: [
      "Domain customizations",
      "Apply the same attribute overrides to all entities in a domain.",
    ],
    customize_glob: [
      "Pattern customizations",
      "Apply attribute overrides to entity IDs that match a wildcard pattern.",
    ],
    allowlist_external_dirs: [
      "Allowed directories",
      "List directories that Home Assistant may access for file operations.",
    ],
    allowlist_external_urls: [
      "Allowed URLs",
      "List external addresses that Home Assistant may access for operations that check the allowlist.",
    ],
    media_dirs: [
      "Media directories",
      "Give local media folders names for browsing in Home Assistant.",
    ],
    auth_providers: [
      "Authentication providers",
      "Choose how users can sign in to Home Assistant.",
      "/docs/authentication/providers/",
    ],
    auth_mfa_modules: [
      "Multi-factor authentication",
      "Choose which additional sign-in methods users can enable.",
      "/docs/authentication/multi-factor-auth/",
    ],
  },
  frontend: {
    themes: [
      "Themes",
      "Define named sets of colors and other style variables for the interface.",
    ],
    extra_module_url: [
      "Extra modules",
      "List the URLs of JavaScript modules to load with the interface.",
    ],
  },
  lovelace: {
    dashboards: [
      "YAML dashboards",
      "Map each dashboard URL path to a title, a YAML file and sidebar options.",
    ],
    resources: [
      "Dashboard resources",
      "List the JavaScript modules and stylesheets used by dashboard cards.",
    ],
  },
  logger: {
    default: [
      "Default log level",
      "Set the minimum severity to log unless a more specific rule applies.",
    ],
    logs: [
      "Log levels",
      "Choose a separate log level for each integration or Python module.",
    ],
    filters: [
      "Log filters",
      "Suppress messages that match a regular expression for a particular logger.",
    ],
  },
  recorder: {
    db_url: [
      "Database URL",
      "Choose the database where Recorder stores events and state changes.",
    ],
    include: [
      "Include in history",
      "Select which entities and domains Recorder should keep.",
    ],
    exclude: [
      "Exclude from history",
      "Filter out entities, domains or event types from Recorder.",
    ],
    purge_keep_days: [
      "History retention",
      "Set how many days of recent history to keep when Recorder removes old data.",
    ],
    auto_purge: [
      "Automatic cleanup",
      "Choose whether Recorder removes old history automatically.",
    ],
    commit_interval: [
      "Commit interval",
      "Set the number of seconds between database commits.",
    ],
  },
  http: {
    server_port: [
      "Server port",
      "Set the port (1 to 65535) on which Home Assistant listens for connections.",
    ],
    server_host: [
      "Server addresses",
      "Choose the local addresses on which Home Assistant listens.",
    ],
    trusted_proxies: [
      "Trusted proxies",
      "List the reverse proxies allowed to forward client addresses.",
    ],
    use_x_forwarded_for: [
      "Forwarded client addresses",
      "Use the client address supplied by a trusted reverse proxy.",
    ],
  },
};

const packageSettings: Fields = {
  customize: settings.homeassistant.customize,
  customize_domain: settings.homeassistant.customize_domain,
  customize_glob: settings.homeassistant.customize_glob,
};

type Scope = { map: YAMLMap; fields: Fields; domain?: string };

const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const schedule: Fields = {
  name: [
    "Schedule name",
    "Give the schedule a display name. This is required.",
  ],
  icon: [
    "Schedule icon",
    "Set an icon for this schedule, such as mdi:calendar.",
  ],
};
for (const day of weekdays)
  schedule[day.toLowerCase()] = [
    day,
    `List the time blocks when the schedule is on each ${day}. Blocks may touch but cannot overlap.`,
  ];

const timeBlock: Fields = {
  from: [
    "Start time",
    "Set the required local start time, such as '08:00'. The block includes this time.",
  ],
  to: [
    "End time",
    "Set the required end time after the start. Use '24:00' for the end of the day. The block excludes this time.",
  ],
  data: [
    "Additional data",
    "Set extra attributes while this block is active. Use text, numbers or booleans as values.",
  ],
};

function* scheduleKeys(node: unknown): Generator<Scope> {
  if (!isMap(node) || node.tag) return;
  for (const { key, value } of node.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      key.value === "<<" ||
      !isMap(value) ||
      value.tag
    )
      continue;
    yield* scheduleFields(value);
  }
}

function* scheduleFields(value: YAMLMap): Generator<Scope> {
  yield { map: value, domain: "schedule", fields: schedule };
  // Home Assistant also accepts a single block without a list marker.
  for (const { key: day, value: blocks } of value.items) {
    if (
      !isScalar(day) ||
      day.tag ||
      !weekdays.some((name) => name.toLowerCase() === day.value)
    )
      continue;
    if (isSeq(blocks) && blocks.tag) continue;
    for (const map of isSeq(blocks) ? blocks.items : [blocks])
      if (isMap(map) && !map.tag)
        yield { map, domain: "schedule", fields: timeBlock };
  }
}

function* scopes(node: unknown, area: string): Generator<Scope> {
  if (area === "template") {
    yield* templateKeys(node);
    return;
  }
  if (!isMap(node) || node.tag) return;
  if (area === "schedule") return yield* scheduleKeys(node);
  if (area === "schedule:named") return yield* scheduleFields(node);
  if (area === "root" || area === "package") {
    yield { map: node, fields: sections };
  } else if (area === "homeassistant" || area === "frontend") {
    yield { map: node, fields: settings[area], domain: area };
    if (area === "homeassistant")
      yield* scopes(node.get("packages", true), "packages");
    return;
  } else if (area !== "packages") return;

  for (const { key, value } of node.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      typeof key.value !== "string" ||
      key.value === "<<"
    )
      continue;
    if (area === "packages") {
      yield* scopes(value, "package");
      continue;
    }
    const domain = key.value.split(" ")[0];
    if (domain === "template") yield* templateKeys(value);
    else if (domain === "schedule") yield* scheduleKeys(value);
    else if (domain === "homeassistant" && area === "root")
      yield* scopes(value, domain);
    else if (Object.hasOwn(settings, domain) && isMap(value) && !value.tag)
      yield {
        map: value,
        domain,
        fields: domain === "homeassistant" ? packageSettings : settings[domain],
      };
  }
}

function* allScopes(node: unknown, area: string): Generator<Scope> {
  // Root and dedicated sections keep their richer help. Merge generated
  // fields only for the settings maps which have hand-written equivalents.
  const overlays = new Map<YAMLMap, Scope>();
  for (const scope of scopes(node, area)) {
    if (scope.domain && catalogDomain(scope.domain))
      overlays.set(scope.map, scope);
    else yield scope;
  }
  for (const { map, domain, schema } of integrationScopes(node, area)) {
    const existing = overlays.get(map);
    overlays.delete(map);
    yield {
      map,
      domain,
      fields: { ...integrationFields(schema, domain), ...existing?.fields },
    };
  }
  yield* overlays.values();
}

function lookup(text: string, offset: number, area: string) {
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length) return;
  for (const scope of allScopes(doc.contents, area)) {
    for (const { key } of scope.map.items) {
      if (
        !isScalar(key) ||
        key.tag ||
        !key.range ||
        typeof key.value !== "string"
      )
        continue;
      const [start, end] = key.range;
      if (start <= offset && offset < end) {
        // Only integration keys take a label after the domain.
        const name = scope.domain ? key.value : key.value.split(" ")[0];
        return { ...scope, start, end, name };
      }
    }
  }
}

export function configurationKey(
  text: string,
  offset: number,
  area = "root",
): Match | undefined {
  const found = lookup(text, offset, area);
  if (!found || !Object.hasOwn(found.fields, found.name)) return;
  const { start, end, fields, name, domain = name } = found;
  const [title, description, docs] = fields[name];
  return {
    start,
    end,
    card: {
      kind: "field",
      title,
      description,
      docs: docs ?? sections[domain][2] ?? `/integrations/${domain}/`,
    },
  };
}

export function configurationSuggestions(
  text: string,
  offset: number,
  area = "root",
): { key: string; description: string }[] {
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const prefix = /^ *(?:- +)?([\w-]*)$/.exec(text.slice(line, offset));
  const tail = text.slice(offset).split(/\r?\n/, 1)[0];
  if (!prefix || !/^ *(?::(?: |$)|(?:#.*)?$)/.test(tail)) return [];
  // Parse a temporary key so empty and partially typed lines use the same
  // scopes as hover. Inside block scalars the probe remains part of a value.
  const start = offset - prefix[1].length;
  const probe = "__spook_key__";
  const source =
    text.slice(0, start) +
    probe +
    (/^ *:/.test(tail) ? "" : ": ") +
    text.slice(offset);
  const found = lookup(source, start, area);
  if (!found || found.name !== probe || found.start !== start || found.map.flow)
    return [];
  return Object.entries(found.fields)
    .filter(([key]) => !found.map.has(key))
    .map(([key, [, description]]) => ({ key, description }));
}
