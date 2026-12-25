import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import {
  mappedTriggerIds,
  type TriggerId,
} from "../../automations/trigger-ids.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { validTargetId } from "../../targets/target-references.ts";
import { variablesIn } from "../../variables/variable-scope.ts";

const common = {
  platform: "Platform of the trigger that fired.",
  id: "Configured trigger ID, or its zero-based index as a string.",
  idx: "Zero-based trigger index as a string.",
  alias: "Trigger alias, or none if no alias was set.",
};

const description = { description: "Description of what fired the trigger." };
const entity = { entity_id: "Entity that fired the trigger, if any." };
const transition = {
  ...entity,
  from_state:
    "Previous state object. May be none when the entity first appears.",
  to_state: "New state object. May be none when the entity disappears.",
};
const timed = {
  ...transition,
  for: "Duration the trigger matched, or none without a duration.",
};
const now = { now: "Date and time when the trigger fired." };
const event = {
  event: "Event object received from the Home Assistant event bus.",
};
const zone = {
  ...transition,
  zone: "State object of the zone.",
  event: "Whether the entity entered or left the zone.",
};
const calendar = {
  ...entity,
  event: "Whether the calendar event starts or ends.",
  calendar_event: "Calendar event details.",
  offset: "Duration relative to the calendar event.",
};

// Payloads passed to the action, which can differ from trigger configuration
// and from the variables available while evaluating the trigger itself.
type Fields = Record<string, string>;
const platforms = new Map<string, Fields>([
  [
    "state",
    { ...timed, attribute: "Watched attribute, or none for the whole state." },
  ],
  [
    "numeric_state",
    {
      ...timed,
      above: "Configured lower threshold, if any.",
      below: "Configured upper threshold, if any.",
    },
  ],
  ["template", timed],
  ["event", event],
  ["tag", event],
  [
    "homeassistant",
    { event: "Home Assistant lifecycle event (start or shutdown)." },
  ],
  ["time", { ...now, ...entity }],
  ["time_pattern", now],
  ["zone", zone],
  ["geo_location", { ...zone, source: "Source of the geolocation event." }],
  [
    "sun",
    {
      event: "Sunrise or sunset.",
      offset: "Duration relative to the solar event.",
    },
  ],
  ["calendar", calendar],
  ["calendar.event_started", calendar],
  ["calendar.event_ended", calendar],
  [
    "mqtt",
    {
      topic: "Topic of the MQTT message.",
      payload: "Received message payload.",
      payload_json:
        "Decoded payload, only when the message contains valid JSON.",
      qos: "Quality of service level of the message.",
    },
  ],
  [
    "webhook",
    {
      webhook_id: "ID of the webhook that received the request.",
      query: "Query parameters of the request.",
      json: "Decoded request body for JSON requests.",
      data: "Form data for non-JSON requests.",
    },
  ],
  [
    "conversation",
    {
      sentence: "Text of the matched sentence.",
      slots: "Values of matched sentence slots.",
      details: "Details of matched sentence slots.",
      device_id: "Originating device ID, if available.",
      satellite_id: "Originating satellite ID, if available.",
      user_input: "Conversation input details.",
    },
  ],
]);
for (const name of [
  "light.turned_on",
  "light.turned_off",
  "light.brightness_changed",
  "light.brightness_crossed_threshold",
  "switch.turned_on",
  "switch.turned_off",
  "lock.locked",
  "lock.unlocked",
  "lock.opened",
  "lock.jammed",
  "zone.entered",
  "zone.left",
  "zone.occupancy_detected",
  "zone.occupancy_cleared",
])
  platforms.set(name, timed);

const stateFields = {
  entity_id: "Full entity ID.",
  state: "State value as a string.",
  attributes: "Entity attributes at the time of this state.",
  name: "Friendly name of the entity.",
  domain: "Domain of the entity ID.",
  object_id: "Part of the entity ID after the dot.",
  last_changed: "Time the state value last changed.",
  last_updated: "Time the state or its attributes last changed.",
  last_reported: "Time the state was last reported.",
  context: "Context of the state update.",
};
const eventFields = {
  event_type: "Type of the event.",
  data: "Data carried by this event.",
  origin: "Origin of the event.",
  time_fired: "Time the event was fired.",
  context: "Context of the event.",
};
const contextFields = {
  id: "ID of this context.",
  parent_id: "ID of the parent context, if any.",
  user_id: "ID of the user who initiated this change, if known.",
};
const calendarFields = {
  summary: "Title of the event.",
  start: "Start of the event.",
  end: "End of the event.",
  all_day: "Whether the event lasts all day.",
  description: "Description of the event, if provided.",
  location: "Location of the event, if provided.",
};

function fieldsFor(platform: string, path: string[]): Fields | undefined {
  const fields = platforms.get(platform);
  if (!path.length)
    return {
      ...common,
      ...(fields && platform !== "conversation" ? description : {}),
      ...fields,
    };
  const [key, child] = path;
  if (!fields || !Object.hasOwn(fields, key)) return;
  if (key === "calendar_event")
    return child === undefined ? calendarFields : undefined;
  if (key === "event" && fields !== event) return;
  if (!["event", "from_state", "to_state", "zone"].includes(key)) return;
  if (child !== undefined)
    return child === "context" ? contextFields : undefined;
  return key === "event" ? eventFields : stateFields;
}

function platformOf(row: YAMLMap) {
  const name = row.get("trigger") ?? row.get("platform");
  return typeof name === "string" && platforms.has(name) ? name : "";
}

// Keep unresolved rows in the result. Skipping even one include or alias
// could turn an ambiguous set of possible triggers into a specific target.
function* triggerRows(section: unknown): Generator<YAMLMap | undefined> {
  for (const row of isSeq(section) ? section.items : [section]) {
    if (!isMap(row) || row.tag || (isSeq(section) && section.tag))
      yield undefined;
    else if (row.items.length === 1 && row.has("triggers"))
      yield* triggerRows(row.get("triggers", true));
    else if (row.get("enabled") !== false) yield row;
  }
}

function scope(text: string, offset: number) {
  const document = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
  });
  const root = document.contents;
  if (!isMap(root) || root.has("sequence") || root.has("views")) return;
  const binding = triggerBinding(root, offset);
  if (!binding) return;
  const { owner } = binding;
  const section = root.get("triggers", true) ?? root.get("trigger", true);
  const rows = section ? [...triggerRows(section)] : [];
  return { owner, rows, root, document };
}

function triggerBinding(root: YAMLMap, offset: number) {
  let owner: YAMLMap | undefined;
  const variables = variablesIn(root, offset, "automation", (name, row) => {
    if (name === "trigger") owner = row;
  });
  if (!variables.some((v) => v.name === "trigger" && !v.definition)) return;
  return { owner };
}

export function comparisonTriggers(text: string, offset: number) {
  const document = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
  });
  const root = document.contents;
  if (document.errors.length || document.warnings.length || !isMap(root))
    return [];
  return scopedTriggers(root, offset, mappedTriggerIds(root) ?? []);
}

export function scopedTriggers(
  root: YAMLMap,
  offset: number,
  ids: TriggerId[],
) {
  if (!ids.length || root.has("views")) return [];
  const binding = triggerBinding(root, offset);
  if (!binding) return [];
  const { owner } = binding;
  if (!owner) return ids;
  // Trigger-local variables see only the trigger that fired. A wait's
  // trigger is outside the automation's list and has its own numbering.
  const range = owner.range;
  if (!range) return [];
  const own = ids.find(
    ({ role, start }) =>
      role === "definition" && range[0] <= start && start < range[1],
  );
  return own ? ids.filter((entry) => entry.id === own.id) : [];
}

const stateKeys = new Set([
  "trigger",
  "platform",
  "alias",
  "id",
  "enabled",
  "note",
  "variables",
  "entity_id",
  "for",
  "attribute",
  "from",
  "to",
  "not_from",
  "not_to",
  "above",
  "below",
  "value_template",
]);

export function triggerEntities(text: string, offset: number): string[] {
  const resolved = scope(text, offset);
  if (!resolved) return [];
  const { root, document, owner, rows } = resolved;
  if (
    document.errors.length ||
    root.has("trigger") === root.has("triggers") ||
    root.has("<<")
  )
    return [];
  const ids = new Set<string>();
  let platform: string | undefined;
  for (const row of rows) {
    // An owner outside the root triggers (such as a wait) cannot match.
    if (owner && owner !== row) continue;
    if (
      !row ||
      row.has("trigger") === row.has("platform") ||
      (row.has("enabled") && row.get("enabled") !== true) ||
      row.items.some(
        ({ key }) =>
          !isScalar(key) ||
          key.tag ||
          typeof key.value !== "string" ||
          !stateKeys.has(key.value),
      )
    )
      return [];
    const name = row.get(row.has("trigger") ? "trigger" : "platform", true);
    if (
      !isScalar(name) ||
      name.tag ||
      (name.value !== "state" && name.value !== "numeric_state") ||
      (platform && name.value !== platform)
    )
      return [];
    platform = name.value;
    const target = row.get("entity_id", true);
    if (isSeq(target) && (target.tag || !target.items.length)) return [];
    for (const id of isSeq(target) ? target.items : [target]) {
      if (
        !isScalar(id) ||
        id.tag ||
        typeof id.value !== "string" ||
        id.type === "BLOCK_LITERAL" ||
        id.type === "BLOCK_FOLDED" ||
        !validTargetId("entity", id.value)
      )
        return [];
      ids.add(id.value);
    }
  }
  return [...ids];
}

export function triggerMembers(
  text: string,
  offset: number,
  kind: DocumentKind,
  path: string[],
) {
  if (kind !== "automation" || path[0] !== "trigger" || path.length > 3)
    return [];
  const resolved = scope(text, offset);
  if (!resolved) return [];
  const { owner, rows } = resolved;
  return rowMembers(owner ? [owner] : rows, path);
}

export function templateTriggerMembers(block: YAMLMap, path: string[]) {
  const triggers = block.get("triggers", true) ?? block.get("trigger", true);
  return rowMembers([...triggerRows(triggers)], path, "Template trigger");
}

function rowMembers(
  rows: (YAMLMap | undefined)[],
  path: string[],
  detail = "Automation trigger",
) {
  // Trigger-local variables see only the trigger that owns them.
  const names = new Set(rows.map((row) => (row ? platformOf(row) : "")));
  const fields = new Map<string, Map<string, string>>();
  for (const platform of names) {
    for (const [name, description] of Object.entries(
      fieldsFor(platform, path.slice(1)) ?? {},
    )) {
      const byPlatform = fields.get(name) ?? new Map<string, string>();
      byPlatform.set(platform, t(description));
      fields.set(name, byPlatform);
    }
  }
  return Array.from(fields, ([name, byPlatform]) => ({
    name,
    detail:
      byPlatform.size === names.size
        ? t(detail)
        : t("Only for {0}", [...byPlatform.keys()].join(", ")),
    description:
      new Set(byPlatform.values()).size === 1
        ? [...byPlatform.values()][0]
        : [...byPlatform]
            .map(([platform, text]) => platform + " · " + text)
            .join("\n"),
  }));
}
