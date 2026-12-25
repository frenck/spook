import { isAlias, isMap, isNode, isScalar, isSeq, type Node } from "yaml";

import { integrationSections } from "../../configuration/authoring/integration-scopes.ts";

// Home Assistant takes one of these without its list, so that says the same.
const lists = new Set([
  ...["triggers", "trigger", "conditions", "condition", "actions", "action"],
  ...["sequence", "choose", "default", "if", "then", "else", "parallel"],
  ...["while", "until", "and", "or", "not", "wait_for_trigger"],
]);
export const meaning = (value: unknown) =>
  JSON.stringify(value, (key, inside: unknown) =>
    lists.has(key) &&
    inside &&
    typeof inside === "object" &&
    !Array.isArray(inside)
      ? [inside]
      : inside,
  );

// What a document is, for as far as somebody can tell without a home.
export type Shape =
  | "automation"
  | "automations"
  | "script"
  | "scripts"
  | "scene"
  | "scenes"
  | "dashboard"
  | "templates"
  | "configuration"
  | "package"
  | "packages";

// Tells whether a repair put this node where it is now. Only that has to be
// right: Spook does not know every key of every card, and what stood there
// already is not what this is about.
type Placed = (node: unknown) => boolean;
type Check = (node: unknown, placed: Placed) => boolean;

const anything: Check = () => true;

// A reference, a tag or nothing at all can still become whatever is needed.
const unknown = (node: unknown) =>
  !node ||
  isAlias(node) ||
  (isNode(node) && !!node.tag) ||
  (isScalar(node) && node.value === null);

const scalar: Check = (node) => unknown(node) || isScalar(node);

const template = (node: unknown) =>
  isScalar(node) && String(node.value).includes("{{");

type Fields = Record<string, Check>;
type MapOptions = {
  // The names that can be here. Without them, any name can.
  names?: (name: string) => boolean;
  // Home Assistant refuses every other name, so none of them can be here.
  closed?: boolean;
  // Whether these names together make one thing.
  whole?: (names: Set<string>) => boolean;
  // What every other value has to be.
  rest?: Check;
};

function mapping(fields: Fields, options: MapOptions = {}): Check {
  const { names, closed, whole, rest = anything } = options;
  return (node, placed) => {
    if (unknown(node)) return true;
    if (!isMap(node)) return false;
    const here = new Set<string>();
    let moved = false;
    const all = closed && placed(node);
    for (const { key } of node.items) {
      if (!isScalar(key)) return false;
      const name = String(key.value);
      here.add(name);
      if (placed(key)) moved = true;
      else if (!all) continue;
      if (names && !names(name) && !Object.hasOwn(fields, name)) return false;
    }
    if (moved && whole && !whole(here)) return false;
    return node.items.every(({ key, value }) => {
      const name = String((key as { value: unknown }).value);
      const check = Object.hasOwn(fields, name) ? fields[name] : rest;
      return check(value, placed);
    });
  };
}

// Home Assistant takes a single one where it needs a list.
function rows(check: Check, words: (node: unknown) => boolean = () => false) {
  const row: Check = (node, placed) =>
    unknown(node) || words(node) || check(node, placed);
  const list: Check = (node, placed) =>
    isSeq(node)
      ? node.items.every((item) => row(item, placed))
      : row(node, placed);
  return list;
}

function items(check: Check): Check {
  return (node, placed) =>
    unknown(node) ||
    (isSeq(node) && node.items.every((item) => check(item, placed)));
}

const oneOf = (...names: string[]) => {
  const known = new Set(names);
  return (name: string) => known.has(name);
};

const words: Check = (node) =>
  scalar(node, () => false) ||
  (isSeq(node) && node.items.every((item) => unknown(item) || isScalar(item)));

const texts = Object.fromEntries(
  ["entity_id", "from", "to", "not_from", "not_to", "state"].map((name) => [
    name,
    words,
  ]),
);

const targetFields = [
  "entity_id",
  "device_id",
  "area_id",
  "floor_id",
  "label_id",
];
const targetPart = mapping(
  Object.fromEntries(targetFields.map((field) => [field, words])),
  { names: () => false, closed: true },
);
const target: Check = (node, placed) =>
  template(node) ||
  mapping(
    {
      ...Object.fromEntries(targetFields.map((field) => [field, words])),
      exclude: targetPart,
    },
    { names: () => false, closed: true },
  )(node, placed);

// The fields of an action are its own, but these never are.
const beside = ["action", "service", "continue_on_error", "response_variable"];
// A notification can have a target in its data, but a slip does not put it there.
const seldom = [...beside, "alias", "target", "data_template"];
const data: Check = (node, placed) =>
  template(node) ||
  (mapping({}, { names: (name) => !beside.includes(name), closed: true })(
    node,
    placed,
  ) &&
    mapping({}, { names: (name) => !seldom.includes(name) })(node, placed));

const common = ["alias", "note", "enabled"];

const triggerNames: Record<string, string[]> = {
  calendar: ["entity_id", "event", "offset"],
  conversation: ["command"],
  event: ["event_type", "event_data", "context"],
  homeassistant: ["event"],
  mqtt: ["topic", "payload", "value_template", "encoding", "qos"],
  numeric_state: [
    ...["entity_id", "attribute", "above", "below", "for"],
    "value_template",
  ],
  state: [
    ...["entity_id", "attribute", "from", "to", "not_from", "not_to", "for"],
  ],
  sun: ["event", "offset"],
  tag: ["tag_id", "device_id"],
  template: ["value_template", "for"],
  time: ["at", "weekday"],
  time_pattern: ["hours", "minutes", "seconds"],
  webhook: ["webhook_id", "allowed_methods", "local_only"],
  zone: ["entity_id", "zone", "event"],
};

const conditionNames: Record<string, string[]> = {
  numeric_state: ["entity_id", "attribute", "above", "below", "value_template"],
  state: ["entity_id", "attribute", "state", "for", "match"],
  sun: ["after", "before", "after_offset", "before_offset"],
  template: ["value_template"],
  time: ["after", "before", "weekday"],
  trigger: ["id"],
  zone: ["entity_id", "zone"],
  and: ["conditions"],
  or: ["conditions"],
  not: ["conditions"],
};

// The rows of a list that have a name of their own, like a state trigger.
function platformRow(
  kinds: string[],
  known: Record<string, string[]>,
  extra: string[],
  fields: Fields,
  whole: (names: Set<string>) => boolean,
): Check {
  return (node, placed) => {
    if (unknown(node)) return true;
    if (!isMap(node)) return false;
    const kind = kinds.map((name) => node.get(name)).find((value) => value);
    const names =
      typeof kind === "string" && kind.includes(".")
        ? ["target", "options"]
        : typeof kind === "string" && Object.hasOwn(known, kind)
          ? known[kind]
          : undefined;
    const allowed = names && oneOf(...kinds, ...extra, ...names);
    return mapping(fields, {
      names: allowed ?? ((name) => !name.startsWith("-")),
      closed: !!allowed,
      whole,
    })(node, placed);
  };
}

const elsewhere = [
  ...["triggers", "conditions", "actions", "sequence", "action", "service"],
  ...["choose", "repeat", "parallel", "then", "else"],
];

const trigger: Check = (node, placed) =>
  platformRow(
    ["trigger", "platform"],
    triggerNames,
    [...common, "id", "variables"],
    { target, options: mapping({}), triggers, ...texts },
    (names) =>
      names.has("triggers")
        ? names.size === 1
        : (names.has("trigger") || names.has("platform")) &&
          !names.has("condition") &&
          !elsewhere.some((name) => names.has(name)),
  )(node, placed);
const triggers: Check = (node, placed) => rows(trigger)(node, placed);

const groups = ["and", "or", "not"];
const condition: Check = (node, placed) =>
  platformRow(
    ["condition", ...groups],
    conditionNames,
    common,
    {
      target,
      options: mapping({}),
      conditions,
      ...texts,
      ...Object.fromEntries(groups.map((name) => [name, conditions])),
    },
    (names) =>
      ["condition", ...groups].filter((name) => names.has(name)).length === 1 &&
      !names.has("trigger") &&
      !["triggers", "actions", "sequence", "action", "service"].some((name) =>
        names.has(name),
      ),
  )(node, placed);
const conditions: Check = (node, placed) =>
  rows(condition, template)(node, placed);

const steps: Check = (node, placed) => rows(step, template)(node, placed);

const branch = mapping(
  { conditions, sequence: steps },
  {
    names: oneOf("alias", "note"),
    closed: true,
    whole: (names) => names.has("conditions") && names.has("sequence"),
  },
);

const repeat = mapping(
  { while: conditions, until: conditions, sequence: steps },
  {
    names: oneOf("count", "for_each"),
    closed: true,
    whole: (names) =>
      names.has("sequence") &&
      ["count", "while", "until", "for_each"].filter((name) => names.has(name))
        .length === 1,
  },
);

const call: Fields = { target, data, data_template: data };
const callNames = ["entity_id", "response_variable", "metadata"];
const waiting = ["timeout", "continue_on_timeout"];

// Everything a step can be, with the names that go with it.
const stepKinds: Record<string, { fields?: Fields; names?: string[] }> = {
  action: { fields: call, names: callNames },
  service: { fields: call, names: callNames },
  service_template: { fields: call, names: callNames },
  choose: { fields: { choose: rows(branch), default: steps } },
  delay: {},
  event: { names: ["event_data", "event_data_template"] },
  if: { fields: { if: conditions, then: steps, else: steps } },
  parallel: { fields: { parallel: steps } },
  repeat: { fields: { repeat } },
  scene: { names: ["metadata"] },
  sequence: { fields: { sequence: steps } },
  set_conversation_response: {},
  stop: { names: ["error", "response_variable"] },
  variables: { fields: { variables: mapping({}) } },
  wait_for_trigger: {
    fields: { wait_for_trigger: triggers },
    names: waiting,
  },
  wait_template: { names: waiting },
};
const conditionKinds = ["condition", ...groups];

const step: Check = (node, placed) => {
  if (unknown(node)) return true;
  if (!isMap(node)) return false;
  if (conditionKinds.some((name) => node.has(name)))
    return condition(node, placed) && !stepKind(node);
  const kind = stepKind(node);
  // A device has its own names, and none of these.
  if (!kind) return node.has("device_id") || !isMoved(node, placed);
  const { fields = {}, names = [] } = stepKinds[kind];
  return mapping(fields, {
    names: oneOf(kind, ...common, "continue_on_error", ...names),
    closed: true,
    whole: (names) =>
      Object.keys(stepKinds).filter((name) => names.has(name)).length === 1 &&
      !(names.has("target") && names.has("entity_id")) &&
      (kind !== "if" || names.has("then")),
  })(node, placed);
};

const stepKind = (node: { has(name: string): boolean }) =>
  Object.keys(stepKinds).find((name) => node.has(name));

const isMoved = (node: { items: { key: unknown }[] }, placed: Placed) =>
  node.items.some(({ key }) => placed(key));

const running = [
  ...["alias", "description", "id", "mode", "max", "max_exceeded", "trace"],
  ...["variables", "use_blueprint", "blueprint"],
];

const not =
  (...pairs: [string, string][]) =>
  (names: Set<string>) =>
    !pairs.some(([one, other]) => names.has(one) && names.has(other));

const settings: Fields = {
  alias: scalar,
  description: scalar,
  mode: scalar,
  variables: mapping({}),
};

const automation = mapping(
  {
    ...settings,
    trigger_variables: mapping({}),
    triggers,
    trigger: triggers,
    conditions,
    condition: conditions,
    actions: steps,
    action: steps,
  },
  {
    names: oneOf(...running, "initial_state", "hide_entity"),
    whole: not(
      ["triggers", "trigger"],
      ["conditions", "condition"],
      ["actions", "action"],
    ),
  },
);

const script = mapping(
  { ...settings, fields: mapping({}, { rest: mapping({}) }), sequence: steps },
  { names: oneOf(...running, "icon") },
);

const isEntity = (name: string) => /^[a-z0-9_]+\.[a-z0-9_]+$/.test(name);
const sceneState: Check = (node, placed) =>
  unknown(node) ||
  isScalar(node) ||
  mapping({}, { names: (name) => !name.includes(".") })(node, placed);
const scene = mapping(
  {
    entities: mapping({}, { names: isEntity, rest: sceneState }),
    name: scalar,
    icon: scalar,
  },
  { names: oneOf("id", "metadata") },
);

const gestures = ["tap_action", "hold_action", "double_tap_action"];
const gesture: Check = (node, placed) =>
  unknown(node) ||
  mapping({ target, data }, { names: (name) => !gestures.includes(name) })(
    node,
    placed,
  );
const card: Check = (node, placed) =>
  mapping(
    {
      type: scalar,
      cards,
      card,
      conditions: anything,
      ...Object.fromEntries(gestures.map((name) => [name, gesture])),
    },
    {
      names: cardNames(node),
      whole: (names) => names.has("type"),
    },
  )(node, placed);
const cards: Check = (node, placed) => items(card)(node, placed);

const stacked = oneOf(
  ...["title", "columns", "square", "visibility", "grid_options"],
  ...["view_layout", "layout_options"],
);
// A card that only holds others has just a few names of its own.
function cardNames(node: unknown) {
  const type = isMap(node) && node.get("type");
  if (typeof type !== "string") return;
  if (/^(?:horizontal-stack|vertical-stack|grid|conditional)$/.test(type))
    return stacked;
  return (name: string) =>
    !["views", "sections", "badges", "cards", "card"].includes(name) ||
    type.startsWith("custom:");
}

const section = mapping(
  { cards },
  {
    names: oneOf(
      ...["type", "title", "visibility", "column_span", "row_span"],
      ...["background", "theme", "strategy", "grid_options"],
    ),
  },
);
const view = mapping(
  { cards, sections: items(section), title: scalar, path: scalar },
  {
    names: oneOf(
      ...["icon", "theme", "panel", "type", "badges", "background"],
      ...["visible", "subview", "back_path", "max_columns", "header"],
      ...["footer", "sidebar", "strategy", "layout", "top_margin"],
      ...["dense_section_placement", "show_icon_and_title"],
    ),
  },
);
const dashboard = mapping(
  { views: items(view), title: scalar },
  { names: oneOf("strategy", "background") },
);

// What is made with a template can have triggers of its own.
const made = mapping(
  {
    triggers,
    trigger: triggers,
    conditions,
    condition: conditions,
    actions: steps,
    action: steps,
    variables: mapping({}),
  },
  {
    names: (name) => name === "unique_id" || isSection(name),
    whole: (names) =>
      names.has("triggers") ||
      names.has("trigger") ||
      !["conditions", "condition", "actions", "action"].some((name) =>
        names.has(name),
      ),
  },
);

const automations = rows(automation);
const scripts = mapping({}, { rest: script });
const scenes = rows(scene);
const named = mapping({}, { rest: mapping({}) });

const helpers = [
  ...["counter", "group", "input_boolean", "input_button", "input_datetime"],
  ...["input_number", "input_select", "input_text", "schedule", "timer"],
];
const rich: Fields = {
  automation: automations,
  script: scripts,
  scene: scenes,
  template: rows(made),
  ...Object.fromEntries(helpers.map((name) => [name, named])),
};
const others = ["frontend", "lovelace", "homeassistant"];
let sections: ReturnType<typeof integrationSections> | undefined;

// A second section of one kind has a name behind it.
const domain = (name: string) => name.split(" ")[0];
function isSection(name: string) {
  sections ??= integrationSections();
  return (
    others.includes(domain(name)) ||
    Object.hasOwn(rich, domain(name)) ||
    Object.hasOwn(sections, domain(name))
  );
}

const configuration: Check = (node, placed) => {
  if (!mapping({}, { names: isSection })(node, placed)) return false;
  if (!isMap(node)) return true;
  return node.items.every(({ key, value }) => {
    const name = domain(String((key as { value: unknown }).value));
    return !Object.hasOwn(rich, name) || rich[name](value, placed);
  });
};

const shapes: Record<Shape, Check> = {
  automation,
  automations,
  script,
  // A file can hold a single script as well.
  scripts: (node, placed) =>
    (isMap(node) && node.has("sequence") ? script : scripts)(node, placed),
  scene,
  scenes,
  dashboard,
  templates: rows(made),
  configuration,
  package: configuration,
  packages: mapping({}, { rest: configuration }),
};

// Whether this is something Home Assistant knows, for as far as it was moved.
export function fits(
  root: Node | null,
  shape: Shape,
  placed: Placed,
  // The names at the left of the page that are somewhere else already.
  taken: Set<string>,
) {
  if (isMap(root) && root.items.some(({ key }) => taken.has(String(key))))
    return false;
  return shapes[shape](root, placed);
}
