import type { Entity } from "../home/entities.ts";

// Each action accepts only a subset of the choices advertised by its target.
const fields = new Map([
  ["light.turn_on", ["effect", "effect_list"]],
  ["light.toggle", ["effect", "effect_list"]],
  ["climate.set_temperature", ["hvac_mode", "hvac_modes"]],
  ["climate.set_hvac_mode", ["hvac_mode", "hvac_modes"]],
  ["climate.set_fan_mode", ["fan_mode", "fan_modes"]],
  ["climate.set_preset_mode", ["preset_mode", "preset_modes"]],
  ["climate.set_swing_mode", ["swing_mode", "swing_modes"]],
  [
    "climate.set_swing_horizontal_mode",
    ["swing_horizontal_mode", "swing_horizontal_modes"],
  ],
  ["media_player.select_source", ["source", "source_list"]],
  ["media_player.select_sound_mode", ["sound_mode", "sound_mode_list"]],
  ["select.select_option", ["option", "options"]],
  ["input_select.select_option", ["option", "options"]],
  ["fan.set_preset_mode", ["preset_mode", "preset_modes"]],
  ["fan.turn_on", ["preset_mode", "preset_modes"]],
]);

// Keep only the lists used by this domain. The general options attribute
// also supplies state suggestions for sensors and other enumerated entities.
const attributes = new Map<string, Set<string>>([
  ["light", new Set(["options", "supported_color_modes"])],
]);
for (const [action, [, attribute]] of fields) {
  const domain = action.split(".")[0];
  const keys = attributes.get(domain) ?? new Set(["options"]);
  keys.add(attribute);
  attributes.set(domain, keys);
}

export function optionAttributes(id: string): Iterable<string> {
  return attributes.get(id.split(".")[0]) ?? ["options"];
}

export function hasEntityOptions(action: string, field: string): boolean {
  return fields.get(action)?.[0] === field;
}

// Most action choices describe a matching state attribute. A select's
// option and a climate entity's HVAC mode are the state itself.
export function attributeOptions(entity: Entity, name: string): string[] {
  if (name === "option" || name === "hvac_mode") return [];
  if (name === "color_mode" && entity.id.startsWith("light."))
    return entity.colorModes ?? [];
  const domain = entity.id.split(".")[0];
  for (const [action, [field]] of fields)
    if (field === name && action.startsWith(domain + "."))
      return entityOptions(action, field, entity);
  return [];
}

export function entityOptions(
  action: string,
  field: string,
  entity: Entity,
  requireComplete = false,
): string[] {
  const rule = fields.get(action);
  if (
    !rule ||
    rule[0] !== field ||
    !entity.id.startsWith(action.split(".")[0] + ".")
  )
    return [];
  const attribute = rule[1];
  if (requireComplete && entity.incompleteOptions?.includes(attribute))
    return [];
  const values =
    attribute === "options"
      ? entity.options
      : entity.actionOptions?.[attribute];
  return values?.slice() ?? [];
}
