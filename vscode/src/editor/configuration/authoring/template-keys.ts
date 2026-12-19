import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import type { Fields } from "./configuration-key.ts";

export const platforms = [
  "alarm_control_panel",
  "binary_sensor",
  "button",
  "climate",
  "cover",
  "device_tracker",
  "event",
  "fan",
  "image",
  "light",
  "lock",
  "media_player",
  "number",
  "select",
  "sensor",
  "switch",
  "update",
  "vacuum",
  "water_heater",
  "weather",
];

export const section: Fields = {
  triggers: [
    "Template triggers",
    "Update the entities in this block when a trigger fires.",
  ],
  trigger_variables: [
    "Trigger variables",
    "Define variables for use in trigger templates when Home Assistant sets up this block.",
  ],
  conditions: [
    "Update conditions",
    "Check these conditions after a trigger fires and before running actions or updating entities.",
  ],
  actions: [
    "Template actions",
    "Run actions after a trigger fires and use their response variables in entity templates.",
  ],
  variables: [
    "Shared variables",
    "Define variables for all template entities in this block.",
  ],
  unique_id: [
    "Unique ID prefix",
    "Prefix the unique IDs of all template entities in this block.",
  ],
};
for (const platform of platforms) {
  const title = platform.replaceAll("_", " ");
  section[platform] = [
    `Template ${title}`,
    `Define one or more template entities in the ${title} domain.`,
  ];
}

const blueprint: Fields = {
  use_blueprint: [
    "Template blueprint",
    "Create a template entity from a blueprint by specifying its path and inputs.",
  ],
  name: [
    "Entity name",
    "Override the name of the entity created by the blueprint.",
  ],
  unique_id: [
    "Unique ID",
    "Assign a stable identifier to the entity created by the blueprint.",
  ],
};
const instance: Fields = {
  path: [
    "Blueprint path",
    "Specify the YAML file relative to the blueprints/template directory.",
  ],
  input: [
    "Blueprint inputs",
    "Map input names declared in the blueprint to their values for this entity.",
  ],
};
const common: Fields = {
  name: [
    "Entity name",
    "Set the name of this template entity using text or a template.",
  ],
  default_entity_id: [
    "Default entity ID",
    "Suggest an entity ID, including the domain, when Home Assistant creates the entity.",
  ],
  unique_id: [
    "Unique ID",
    "Give the entity a stable identifier so you can customize it in the user interface.",
  ],
  availability: [
    "Availability template",
    "Control whether the entity is available. Return true when the source data is ready.",
  ],
  icon: [
    "Entity icon",
    "Set a static icon or choose one dynamically with a template.",
  ],
  picture: [
    "Entity picture",
    "Set the picture URL for this entity using text or a template.",
  ],
  attributes: [
    "Entity attributes",
    "Define extra state attributes with individual templates or a template returning a mapping.",
  ],
  variables: [
    "Entity variables",
    "Define variables for use in this entity’s templates.",
  ],
};
export function entity(platform: string, triggered: boolean): Fields {
  const fields = { ...common };
  if (triggered)
    fields.conditions = [
      "Entity conditions",
      "Update this entity only when these conditions pass after the trigger fires.",
    ];
  if (
    [
      "alarm_control_panel",
      "binary_sensor",
      "cover",
      "fan",
      "light",
      "lock",
      "media_player",
      "number",
      "select",
      "sensor",
      "switch",
      "vacuum",
    ].includes(platform)
  )
    fields.state = [
      "State template",
      "Render the value that Home Assistant uses as this entity’s state.",
    ];
  if (platform === "sensor" || platform === "binary_sensor") {
    fields.device_class = [
      "Device class",
      "Describe what the sensor measures so Home Assistant can display it correctly.",
    ];
    fields.unit_of_measurement = [
      "Unit of measurement",
      "Set the unit for the sensor value.",
    ];
  }
  if (platform === "sensor") {
    fields.state_class = [
      "State class",
      "Describe how the value changes over time for long-term statistics.",
    ];
    fields.last_reset = [
      "Last reset",
      "For a sensor with state class total, render the time when the total last reset.",
    ];
  }
  if (platform === "binary_sensor") {
    fields.delay_on = [
      "On delay",
      "Set how long the state template must stay true before the sensor turns on.",
    ];
    fields.delay_off = [
      "Off delay",
      "Set how long the state template must stay false before the sensor turns off.",
    ];
    if (triggered)
      fields.auto_off = [
        "Automatic turn-off",
        "Turn the binary sensor off automatically after the specified duration.",
      ];
  }
  return fields;
}

function* rows(node: unknown): Generator<YAMLMap> {
  if (isMap(node) && !node.tag) yield node;
  if (isSeq(node) && !node.tag)
    for (const row of node.items) if (isMap(row) && !row.tag) yield row;
}

export function* templateKeys(node: unknown) {
  const domain = "template";
  for (const map of rows(node)) {
    if (map.has("use_blueprint")) {
      yield { map, domain, fields: blueprint };
      const value = map.get("use_blueprint", true);
      if (isMap(value) && !value.tag)
        yield { map: value, domain, fields: instance };
      continue;
    }
    const fields: Fields = { ...section };
    if (!platforms.some((key) => map.has(key)))
      fields.use_blueprint = blueprint.use_blueprint;
    for (const key of ["trigger", "action", "condition"])
      if (map.has(key)) delete fields[key + "s"];
    const triggered = map.has("triggers") || map.has("trigger");
    if (
      triggered ||
      map.has("actions") ||
      map.has("action") ||
      map.has("trigger_variables")
    )
      delete fields.button;
    if (map.has("button"))
      for (const key of ["triggers", "trigger_variables", "actions"])
        delete fields[key];
    yield { map, domain, fields };
    for (const { key, value } of map.items) {
      if (
        !isScalar(key) ||
        key.tag ||
        typeof key.value !== "string" ||
        !platforms.includes(key.value)
      )
        continue;
      const fields = entity(key.value, triggered);
      for (const row of rows(value)) yield { map: row, domain, fields };
    }
  }
}
