import { describe, expect, it } from "vitest";
import { codeEditorSample } from "../src/code-editor-sample";

const state = (entityId: string, name: string) => ({
  entity_id: entityId,
  state: "on",
  attributes: { friendly_name: name },
});

const HASS = {
  states: {
    "sensor.temperature": state("sensor.temperature", "Temperature"),
    "light.living_room": state("light.living_room", "Living Room"),
    "light.kitchen": state("light.kitchen", "Kitchen island"),
  },
  areas: {
    living_room: { area_id: "living_room", name: "Living Room" },
    kitchen: { area_id: "kitchen", name: "Keuken" },
  },
  devices: {
    nameless: { id: "nameless", name: null },
    abc: { id: "abc", name: "Hue bridge" },
  },
  floors: { ground: { floor_id: "ground", name: "Ground" } },
} as never;

describe("the sample of the code editor's preview", () => {
  it("names a light, an area, a device, a floor and a label of this home", () => {
    const sample = codeEditorSample(
      HASS,
      [{ label_id: "xmas", name: "Christmas" }],
      "Evening lights",
    );

    expect(sample).toBe(
      [
        'alias: "Evening lights"',
        "triggers:",
        "  - trigger: state",
        "    entity_id: light.kitchen",
        '    to: "on"',
        "actions:",
        "  - variables:",
        "      icon: mdi:lightbulb-on",
        "  - action: light.turn_on",
        "    target:",
        "      entity_id: light.kitchen",
        "      area_id: kitchen",
        "      device_id: abc",
        "      floor_id: ground",
        "      label_id: xmas",
        "    data:",
        "      rgb_color: [255, 152, 0]",
        "  - action: persistent_notification.create",
        "    data:",
        '      message: "{{ states.light.kitchen.state }}"',
        "",
      ].join("\n"),
    );
  });

  it("takes the shortest ID of those whose name says more, so lines fit", () => {
    const sample = codeEditorSample(
      {
        states: {
          "light.hallway_ceiling_spots": state(
            "light.hallway_ceiling_spots",
            "Spots",
          ),
          "light.desk": state("light.desk", "Desk"),
          "light.bar": state("light.bar", "Bar stools"),
        },
        areas: {
          upstairs_bathroom: { area_id: "upstairs_bathroom", name: "Badkamer" },
          bath: { area_id: "bath", name: "Bath" },
          hall: { area_id: "hall", name: "Gang" },
        },
        devices: {},
        floors: {},
      } as never,
      [],
      "Spook",
    );

    expect(sample).toContain("entity_id: light.bar\n");
    expect(sample).toContain("area_id: hall\n");
  });

  it("takes the shortest ID when no name says more than its ID", () => {
    const sample = codeEditorSample(
      {
        states: { "switch.fan": state("switch.fan", "Fan") },
        areas: {},
        devices: {},
        floors: { ground: { floor_id: "ground", name: "Ground" } },
      } as never,
      [],
      "Spook",
    );

    expect(sample).toContain("entity_id: switch.fan");
    expect(sample).toContain("floor_id: ground");
  });

  it("writes the template with an entity the dots of Jinja reach", () => {
    const home = (states: Record<string, unknown>) =>
      codeEditorSample(
        { states, areas: {}, devices: {}, floors: {} } as never,
        [],
        "Spook",
      );

    // `states.sensor.3d_printer` does not read: the template takes another.
    const sample = home({
      "sensor.3d_printer": state("sensor.3d_printer", "Printer of things"),
      "sensor.temperature": state("sensor.temperature", "Hallway warmth"),
    });
    expect(sample).toContain("entity_id: sensor.3d_printer");
    expect(sample).toContain('"{{ states.sensor.temperature.state }}"');
    expect(sample).not.toContain("states.sensor.3d_printer");

    // None the dots reach: no template at all.
    const numbered = home({
      "sensor.3d_printer": state("sensor.3d_printer", "Printer of things"),
    });
    expect(numbered).toContain("entity_id: sensor.3d_printer");
    expect(numbered).not.toContain("{{");
  });

  it("leaves out a line whose kind this home does not have", () => {
    const sample = codeEditorSample(
      { states: {}, areas: {}, devices: {}, floors: {} } as never,
      [],
      "Spook",
    );

    expect(sample).not.toMatch(/entity_id|area_id|device_id|floor_id|label_id/);
    expect(sample).not.toContain("target:");
    expect(sample).toContain("triggers: []");
    expect(sample).toContain("icon: mdi:lightbulb-on");
    expect(sample).toContain("rgb_color: [255, 152, 0]");
  });
});
