/**
 * One device under the What uses it lens, read: the places grouped by what
 * they do with it, each once, and the words of a place.
 */
import type {
  XrayImpact,
  XrayImpactPlace,
} from "@spook/shared/websocket/xray-impact";
import type { XrayPlaceKind } from "@spook/shared/websocket/xray-usage-counts";
import { describe, expect, it } from "vitest";
import { groupOf, readImpact } from "../src/xray-impact";
import {
  deviceGhostSentence,
  howSentence,
  rowSentence,
} from "../src/xray-impact-words";

/** Strings as keys with their values, the way the page tests see them. */
const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const place = (
  id: string,
  overrides: Partial<XrayImpactPlace> = {},
): XrayImpactPlace => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  edit_url: null,
  off: null,
  blueprint: null,
  device: false,
  entities: [],
  through: [],
  unsure: [],
  roles: [],
  ...overrides,
});

const NO_PLACES = {
  automation: [],
  script: [],
  scene: [],
  group: [],
  helper: [],
  template: [],
  dashboard: [],
};

const impact = (
  uses: Partial<Record<XrayPlaceKind, XrayImpactPlace[]>> = {},
  notRead: Partial<XrayImpact["not_read"]> = {},
): XrayImpact => ({
  thing: { device_id: "motion", entity_id: null },
  devices: ["motion"],
  uses: {
    automation: [],
    script: [],
    scene: [],
    group: [],
    helper: [],
    template: [],
    dashboard: [],
    ...uses,
  },
  behind: {
    devices: [],
    another_network: [],
    uses: NO_PLACES,
    reached: NO_PLACES,
  },
  not_read: {
    dashboards_not_loaded: [],
    dashboards_drawn_by_home_assistant: [],
    disabled: { automation: 0, script: 0 },
    unsure: [],
    devices_read_in: ["automation", "script"],
    yaml_template_entities_read_for: ["area", "floor", "label"],
    ...notRead,
  },
});

describe("readImpact", () => {
  it("groups the places in a fixed order, and leaves out a group without one", () => {
    const reading = readImpact(
      impact({
        automation: [
          place("night", { roles: ["starts"] }),
          place("away", { roles: ["checks"] }),
        ],
        scene: [place("movie", { roles: ["does"] })],
        dashboard: [place("home", { roles: ["shows"] })],
        group: [place("motions")],
      }),
    );

    expect(reading.groups.map((group) => group.key)).toEqual([
      "starts",
      "checks",
      "does",
      "shows",
      "builds",
    ]);
  });

  it("counts a place with three roles once, in its group and in the totals", () => {
    const reading = readImpact(
      impact({
        automation: [place("night", { roles: ["starts", "checks", "does"] })],
      }),
    );

    expect(reading.groups).toHaveLength(1);
    expect(reading.groups[0]!.key).toBe("starts");
    expect(reading.groups[0]!.rows).toHaveLength(1);
    expect(reading.groups[0]!.rows[0]!.also).toEqual(["checks", "does"]);
    expect(reading.places).toBe(1);
    expect(reading.kinds).toEqual({ automation: 1 });
  });

  it("says groups, helpers and templates build on it, and an untold role only names it", () => {
    expect(groupOf("group", []).group).toBe("builds");
    expect(groupOf("helper", []).group).toBe("builds");
    expect(groupOf("template", []).group).toBe("builds");
    // Not read, so never claimed: an automation whose role is not told.
    expect(groupOf("automation", []).group).toBe("names");
    expect(groupOf("script", []).group).toBe("names");
  });

  it("puts a template from YAML with triggers where its role says, like an automation", () => {
    expect(groupOf("template", ["starts", "does"])).toEqual({
      group: "starts",
      also: ["does"],
    });
  });

  it("splits what was not read in the home the way the whole home does", () => {
    const reading = readImpact(
      impact(
        {},
        {
          disabled: { automation: 2, script: 1 },
          unsure: [
            {
              kind: "automation",
              id: "a",
              name: "Vacation lights",
              unsure: ["template"],
            },
            { kind: "script", id: "b", name: "Broken", unsure: ["not_loaded"] },
          ],
        },
      ),
    );

    expect(reading.unsure.map((each) => each.name)).toEqual([
      "Vacation lights",
    ]);
    expect(reading.notLoaded.map((each) => each.name)).toEqual(["Broken"]);
    expect(reading.disabled).toBe(3);
  });

  it("does not doubt a place it already shows as using the device", () => {
    const reading = readImpact(
      impact(
        { script: [place("path", { roles: ["checks"] })] },
        {
          unsure: [
            {
              kind: "script",
              id: "path",
              name: "Night path",
              unsure: ["worked_out_when_it_runs"],
            },
            {
              kind: "dashboard",
              id: "map",
              name: "Map",
              unsure: ["drawn_when_opened"],
            },
          ],
        },
      ),
    );

    expect(reading.unsure.map((each) => each.name)).toEqual(["Map"]);
  });
});

describe("the words of a place", () => {
  const name = (entityId: string) => `«${entityId}»`;

  it("says how a place reaches it: its entities, the device, an area", () => {
    const [row] = readImpact(
      impact({
        automation: [
          place("night", {
            roles: ["starts"],
            entities: ["binary_sensor.motion"],
            device: true,
            through: [{ kind: "area", id: "landing", name: "Landing" }],
          }),
        ],
      }),
    ).groups[0]!.rows;

    expect(howSentence(row!, name, "en", t)).toBe(
      'xray.uses.device.how.entities {"names":"«binary_sensor.motion»"}, xray.uses.device.how.device, xray.uses.device.how.through {"ways":"xray.uses.device.way.area {\\"name\\":\\"Landing\\"}"}',
    );
  });

  it("says its other roles, and when it is not working", () => {
    const [row] = readImpact(
      impact({
        automation: [
          place("night", {
            roles: ["starts", "checks"],
            device: true,
            off: "switched_off",
          }),
        ],
      }),
    ).groups[0]!.rows;

    const said = rowSentence(row!, "starts", name, "en", t);
    expect(said).toContain(
      'xray.uses.device.also {"roles":"xray.uses.device.roles.checks"}',
    );
    expect(said).toContain("xray.uses.device.off.switched_off");
    expect(said).not.toContain("xray.uses.device.how_unknown");
  });

  it("says how is not told for a place that only names it", () => {
    const [row] = readImpact(
      impact({ script: [place("odd", { device: true })] }),
    ).groups[0]!.rows;

    expect(rowSentence(row!, "names", name, "en", t)).toContain(
      "xray.uses.device.how_unknown",
    );
  });

  it("says found nowhere on its own, the way the whole home does", () => {
    expect(deviceGhostSentence(readImpact(impact()), "en", t)).toBe(
      "xray.uses.side.nowhere_short",
    );
    expect(
      deviceGhostSentence(
        readImpact(impact({ automation: [place("night")] })),
        "en",
        t,
      ),
    ).toBe(
      'xray.uses.side.used_by {"kinds":"xray.uses.kinds.automation {\\"count\\":1}"}',
    );
  });
});
