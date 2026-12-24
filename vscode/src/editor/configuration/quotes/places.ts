import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";
import { automationSlots } from "../../automations/automation-rows.ts";
import { actionName } from "../../completion/action-position.ts";
import { configurationSections } from "../authoring/domains.ts";
import {
  configurationYaml,
  documentSections,
  sectionMapping,
  type ConfigurationDocument,
} from "../sections.ts";
import { templateBlocks } from "../template-flows.ts";

// What happens at a place that wants text, when a file gives something else:
// - state: it is refused, or never matches. The text is that of a state.
// - text: it is refused as well.
// - words: it is turned into text, which is another one: True for on.
// - scene: a boolean is fine and means on or off. Anything else is refused.
type Need = "state" | "text" | "words" | "scene";
export type TextPlace = { value: unknown; need: Need };

const stateTrigger = ["to", "from", "not_to", "not_from"];

// Fields of actions that want one of the options of an entity, or plain text.
// Home Assistant turns what it gets into text for each of these.
const options: Record<string, string[]> = {
  "climate.set_fan_mode": ["fan_mode"],
  "climate.set_preset_mode": ["preset_mode"],
  "climate.set_swing_horizontal_mode": ["swing_horizontal_mode"],
  "climate.set_swing_mode": ["swing_mode"],
  "fan.set_preset_mode": ["preset_mode"],
  "fan.turn_on": ["preset_mode"],
  "humidifier.set_mode": ["mode"],
  "input_select.select_option": ["option"],
  "input_select.set_options": ["options"],
  "input_text.set_value": ["value"],
  "media_player.select_sound_mode": ["sound_mode"],
  "media_player.select_source": ["source"],
  "select.select_option": ["option"],
  "text.set_value": ["value"],
  "vacuum.set_fan_speed": ["fan_speed"],
  "water_heater.set_operation_mode": ["operation_mode"],
  "water_heater.set_temperature": ["operation_mode"],
};

// Off is one of the choices here. Without quotes, it is refused.
const choices: Record<string, string[]> = {
  "climate.set_hvac_mode": ["hvac_mode"],
  "climate.set_temperature": ["hvac_mode"],
  "media_player.repeat_set": ["repeat"],
};

function* fields(
  row: YAMLMap,
  names: string[],
  need: Need,
): Generator<TextPlace> {
  for (const name of names)
    if (row.has(name)) yield { value: row.get(name, true), need };
}

function* sceneStates(entities: unknown): Generator<TextPlace> {
  if (!isMap(entities) || entities.tag) return;
  for (const { value } of entities.items)
    yield {
      value: isMap(value) ? value.get("state", true) : value,
      need: "scene",
    };
}

function* scenes(node: unknown): Generator<TextPlace> {
  for (const scene of isSeq(node) ? node.items : [node]) {
    if (!isMap(scene) || scene.tag) continue;
    if (scene.get("platform") === "homeassistant")
      yield* scenes(scene.get("states", true));
    else yield* sceneStates(scene.get("entities", true));
  }
}

function* actionFields(step: YAMLMap): Generator<TextPlace> {
  const action = actionName(step);
  const data = step.get("data", true);
  if (!action || !isMap(data) || data.tag) return;
  if (Object.hasOwn(choices, action))
    yield* fields(data, choices[action], "text");
  if (Object.hasOwn(options, action))
    yield* fields(data, options[action], "words");
  if (action === "scene.apply" || action === "scene.create")
    yield* sceneStates(data.get("entities", true));
}

// The same for one automation or script.
export function* flowPlaces(
  root: YAMLMap,
  kind: "automation" | "script",
): Generator<TextPlace> {
  for (const [scope, row] of automationSlots(root, kind)) {
    if (scope === "step") yield* actionFields(row);
    // An attribute has its own kind of value, and that is compared as it is.
    const attribute = row.has("attribute");
    if (scope === "trigger") {
      const trigger = row.get("trigger") ?? row.get("platform");
      yield* fields(row, ["id"], "text");
      if (trigger === "state" && !attribute)
        yield* fields(row, stateTrigger, "state");
      if (trigger === "time") yield* fields(row, ["at"], "text");
    }
    if (scope === "condition") {
      const condition = row.get("condition");
      if (condition === "time") yield* fields(row, ["after", "before"], "text");
      if (condition === "state" && !attribute)
        yield* fields(row, ["state"], "state");
    }
  }
}

function* helper(domain: string, node: unknown): Generator<TextPlace> {
  if (!isMap(node) || node.tag) return;
  if (domain === "input_text") yield* fields(node, ["initial"], "words");
  if (domain === "input_select")
    yield* fields(node, ["options", "initial"], "words");
}

function* helpers(domain: string, node: unknown): Generator<TextPlace> {
  if (!isMap(node) || node.tag) return;
  for (const { value } of node.items) yield* helper(domain, value);
}

// A card shows itself when a state is exactly this text. An attribute is made
// into text first, so that one is no different.
function cards(root: unknown) {
  const places: TextPlace[] = [];
  const names = ["state", "state_not"];
  if (isMap(root) || isSeq(root))
    visit(root, {
      Map(_, row) {
        if (row.get("condition") === "state")
          places.push(
            ...fields(row, names, row.has("attribute") ? "text" : "state"),
          );
        if (row.get("type") !== "conditional") return;
        // The way it was written before a condition had a name.
        const conditions = row.get("conditions", true);
        if (!isSeq(conditions)) return;
        for (const condition of conditions.items)
          if (isMap(condition) && !condition.has("condition"))
            places.push(...fields(condition, names, "state"));
      },
    });
  return places;
}

// Every place in a file where Home Assistant needs text, whatever is there now.
export function textPlaces(
  doc: ConfigurationDocument,
  // What the file as a whole is, and what the rows in it are.
  area: string | undefined,
  domain: string | undefined,
) {
  const { contents } = configurationYaml(doc);
  if (area === "dashboard") return cards(contents);

  const places: TextPlace[] = [];
  for (const section of documentSections(doc, domain)) {
    const root = sectionMapping(section);
    if (root) places.push(...flowPlaces(root, section.kind));
  }
  for (const block of templateBlocks(doc, area))
    places.push(...flowPlaces(block, "automation"));

  const collect = (section: string, node: unknown) => {
    if (section === "scene") places.push(...scenes(node));
    else places.push(...helpers(section, node));
  };
  if (!area) return places;
  // A file can hold a single one, with its name in the name of the file.
  const [name, named] = area.split(":");
  if (named) places.push(...helper(name, contents));
  else if (["scene", "input_select", "input_text"].includes(name))
    collect(name, contents);
  else configurationSections(contents, collect, name);
  return places;
}

// The words in it, one by one. A reference or a tag says something else.
export function plainWords({ value }: TextPlace) {
  const nodes = isSeq(value) && !value.tag ? value.items : [value];
  return nodes.filter(
    (node) =>
      isScalar(node) &&
      node.type === "PLAIN" &&
      !node.tag &&
      !node.anchor &&
      !!node.source &&
      !!node.range,
  ) as { source: string; range: [number, number, number] }[];
}
