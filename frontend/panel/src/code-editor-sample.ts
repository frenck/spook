/**
 * The YAML in the preview of the code editor, on the Settings page: a
 * short automation that holds something of every part of Spook's help
 * that has a switch. Made of what this Home Assistant has: its first
 * light, area, device, floor and label. A line whose kind it does not
 * have is left out, rather than shown with an ID that names nothing.
 *
 * Where there is a choice, one whose name says more than its ID: that is
 * the one that gets a name behind it in the editor, the way Spook leaves
 * out a name that is the ID with spaces. And of those the shortest ID,
 * so no line wraps.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/** A label of Home Assistant, as its registry lists it. */
export interface SampleLabel {
  label_id: string;
  name: string;
}

type SampleHass = Pick<
  HomeAssistant,
  "states" | "areas" | "devices" | "floors"
>;

/** Whether a name says more than its ID, the way the editor decides. */
const addsToId = (name: unknown, id: string): boolean =>
  typeof name === "string" &&
  name.trim() !== "" &&
  name.trim().toLowerCase() !== id.replace(/_/g, " ").toLowerCase();

/**
 * One whose name adds to its ID, or else any: of those, the one with the
 * shortest ID, so the line and the name behind it fit the preview.
 */
const pick = <Item>(
  items: Item[],
  id: (item: Item) => string,
  name: (item: Item) => unknown,
): Item | undefined => {
  const adding = items.filter((item) => addsToId(name(item), id(item)));
  return (adding.length ? adding : items).reduce<Item | undefined>(
    (shortest, item) =>
      shortest === undefined || id(item).length < id(shortest).length
        ? item
        : shortest,
    undefined,
  );
};

// An object ID Jinja reaches with a dot: a number after a dot is no name
// to it, so `states.sensor.3d_printer` does not read.
const DOTTED_NAME = /^[a-z_]\w*$/i;

/** The preview's YAML, for this Home Assistant. */
export function codeEditorSample(
  hass: SampleHass,
  labels: SampleLabel[],
  alias: string,
): string {
  const states = Object.values(hass.states ?? {});
  const lights = states.filter((state) => state.entity_id.startsWith("light."));
  const objectId = (state: { entity_id: string }) =>
    state.entity_id.split(".")[1];
  const entity = pick(
    lights.length ? lights : states,
    objectId,
    (state) => state.attributes?.friendly_name,
  )?.entity_id;

  // The template shows `states.` the way people write it: with dots. An
  // entity the dots cannot reach is left out of it, rather than written
  // another way.
  const dotted = (one: { entity_id: string }) =>
    DOTTED_NAME.test(objectId(one));
  const dottedLights = lights.filter(dotted);
  const templateEntity = pick(
    dottedLights.length ? dottedLights : states.filter(dotted),
    objectId,
    (state) => state.attributes?.friendly_name,
  )?.entity_id;

  const area = pick(
    Object.values(hass.areas ?? {}),
    (one) => one.area_id,
    (one) => one.name,
  )?.area_id;
  const device = pick(
    Object.values(hass.devices ?? {}).filter(
      (one) => one.name_by_user || one.name,
    ),
    (one) => one.id,
    (one) => one.name_by_user || one.name,
  )?.id;
  const floor = pick(
    Object.values(hass.floors ?? {}),
    (one) => one.floor_id,
    (one) => one.name,
  )?.floor_id;
  const label = pick(
    labels,
    (one) => one.label_id,
    (one) => one.name,
  )?.label_id;

  // The target lists what there is. An action without any target still
  // shows the colour.
  const target = [
    entity && `      entity_id: ${entity}`,
    area && `      area_id: ${area}`,
    device && `      device_id: ${device}`,
    floor && `      floor_id: ${floor}`,
    label && `      label_id: ${label}`,
  ].filter(Boolean);

  const lines = [
    `alias: ${JSON.stringify(alias)}`,
    ...(entity
      ? [
          "triggers:",
          "  - trigger: state",
          `    entity_id: ${entity}`,
          '    to: "on"',
        ]
      : ["triggers: []"]),
    "actions:",
    "  - variables:",
    "      icon: mdi:lightbulb-on",
    "  - action: light.turn_on",
    ...(target.length ? ["    target:", ...target] : []),
    "    data:",
    "      rgb_color: [255, 152, 0]",
  ];

  // Written the old way on purpose: the template checks say so.
  if (templateEntity) {
    lines.push(
      "  - action: persistent_notification.create",
      "    data:",
      `      message: "{{ states.${templateEntity}.state }}"`,
    );
  }
  return `${lines.join("\n")}\n`;
}
