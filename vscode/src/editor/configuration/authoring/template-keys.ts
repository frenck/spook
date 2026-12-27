import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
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
    t("Template triggers"),
    t("Update the entities in this block when a trigger fires."),
  ],
  trigger_variables: [
    t("Trigger variables"),
    t(
      "Define variables for use in trigger templates when Home Assistant sets up this block.",
    ),
  ],
  conditions: [
    t("Update conditions"),
    t(
      "Check these conditions after a trigger fires and before running actions or updating entities.",
    ),
  ],
  actions: [
    t("Template actions"),
    t(
      "Run actions after a trigger fires and use their response variables in entity templates.",
    ),
  ],
  variables: [
    t("Shared variables"),
    t("Define variables for all template entities in this block."),
  ],
  unique_id: [
    t("Unique ID prefix"),
    t("Prefix the unique IDs of all template entities in this block."),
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
    t("Template blueprint"),
    t(
      "Create a template entity from a blueprint by specifying its path and inputs.",
    ),
  ],
  name: [
    t("Entity name"),
    t("Override the name of the entity created by the blueprint."),
  ],
  unique_id: [
    t("Unique ID"),
    t("Assign a stable identifier to the entity created by the blueprint."),
  ],
};
const instance: Fields = {
  path: [
    t("Blueprint path"),
    t("Specify the YAML file relative to the blueprints/template directory."),
  ],
  input: [
    t("Blueprint inputs"),
    t(
      "Map input names declared in the blueprint to their values for this entity.",
    ),
  ],
};
const common: Fields = {
  name: [
    t("Entity name"),
    t("Set the name of this template entity using text or a template."),
  ],
  default_entity_id: [
    t("Default entity ID"),
    t(
      "Suggest an entity ID, including the domain, when Home Assistant creates the entity.",
    ),
  ],
  unique_id: [
    t("Unique ID"),
    t(
      "Give the entity a stable identifier so you can customize it in the user interface.",
    ),
  ],
  availability: [
    t("Availability template"),
    t(
      "Control whether the entity is available. Return true when the source data is ready.",
    ),
  ],
  icon: [
    t("Entity icon"),
    t("Set a static icon or choose one dynamically with a template."),
  ],
  picture: [
    t("Entity picture"),
    t("Set the picture URL for this entity using text or a template."),
  ],
  attributes: [
    t("Entity attributes"),
    t(
      "Define extra state attributes with individual templates or a template returning a mapping.",
    ),
  ],
  variables: [
    t("Entity variables"),
    t("Define variables for use in this entity’s templates."),
  ],
};
export function entity(platform: string, triggered: boolean): Fields {
  const fields = { ...common };
  if (triggered)
    fields.conditions = [
      t("Entity conditions"),
      t(
        "Update this entity only when these conditions pass after the trigger fires.",
      ),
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
      t("State template"),
      t("Render the value that Home Assistant uses as this entity’s state."),
    ];
  if (
    platform === "sensor" ||
    platform === "binary_sensor" ||
    platform === "number"
  ) {
    fields.device_class = [
      t("Device class"),
      t(
        "Describe what the entity measures so Home Assistant can display it correctly.",
      ),
    ];
    fields.unit_of_measurement = [
      t("Unit of measurement"),
      t("Set the unit for the entity value."),
    ];
  }
  if (platform === "sensor") {
    fields.state_class = [
      t("State class"),
      t("Describe how the value changes over time for long-term statistics."),
    ];
    fields.last_reset = [
      t("Last reset"),
      t(
        "For a sensor with state class total, render the time when the total last reset.",
      ),
    ];
  }
  if (platform === "binary_sensor") {
    fields.delay_on = [
      t("On delay"),
      t(
        "Set how long the state template must stay true before the sensor turns on.",
      ),
    ];
    fields.delay_off = [
      t("Off delay"),
      t(
        "Set how long the state template must stay false before the sensor turns off.",
      ),
    ];
    if (triggered)
      fields.auto_off = [
        t("Automatic turn-off"),
        t(
          "Turn the binary sensor off automatically after the specified duration.",
        ),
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
    yield { map, domain, fields, isBlock: true };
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
