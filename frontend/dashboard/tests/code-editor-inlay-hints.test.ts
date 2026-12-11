import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  findHints,
  installInlayHints,
  MAX_HINTS,
} from "../src/code-editor/inlay-hints";
import { yamlTargetAt, yamlValues } from "../src/code-editor/navigate";

/* eslint-disable @typescript-eslint/no-explicit-any -- a fake of Home
   Assistant's CodeMirror, as loose as the real one is to Spook. */

// The layer draws into `drawn`: what decorations.ts would hand CodeMirror.
const drawn: { at: number; text: string }[][] = [];
vi.mock("../src/code-editor/decorations", () => ({
  installDecorationLayer: () => ({
    kit: {
      Decoration: {
        widget: ({ widget }: any) => ({
          range: (at: number) => ({ at, text: widget.text }),
        }),
      },
      EditorView: { updateListener: { of: (listener: unknown) => listener } },
      StateEffect: { appendConfig: { of: (extension: unknown) => extension } },
    },
    set: (decorations: { at: number; text: string }[]) =>
      drawn.push(decorations),
  }),
  inlay: (_kit: unknown, text: string) => ({ text }),
}));

const state = (entityId: string, friendlyName?: string) => ({
  entity_id: entityId,
  state: "on",
  attributes: friendlyName ? { friendly_name: friendlyName } : {},
});

const hassWith = (
  states: ReturnType<typeof state>[] = [
    state("light.kitchen_main", "Kitchen light"),
    state("light.hallway", "Hall light"),
    state("sensor.temp", "Living room temperature"),
    state("script.morning", "Morning routine"),
  ],
): any => ({
  states: Object.fromEntries(states.map((one) => [one.entity_id, one])),
  entities: {
    "switch.no_state": { entity_id: "switch.no_state", name: "Coffee maker" },
    "switch.no_name": { entity_id: "switch.no_name", name: null },
  },
  areas: {
    lounge: { area_id: "lounge", name: "Living room" },
    kitchen: { area_id: "kitchen", name: "Kitchen" },
  },
  formatEntityName: (stateObj: any) => stateObj.attributes.friendly_name,
});

const HASS = hassWith();

/** The hints of a text, as `name@where the ID ends`. */
const hints = (text: string, yaml = true, hass = HASS) =>
  findHints(text, yaml, hass).map(({ at, text: name }) => `${name}@${at}`);

/** Where a value ends in the text: the place of its hint. */
const end = (text: string, value: string, from = 0) =>
  text.indexOf(value, from) + value.length;

describe("findHints in YAML", () => {
  it("hints the entity of an action's target, and of a trigger", () => {
    const text = [
      "triggers:",
      "  - trigger: state",
      "    entity_id: light.hallway",
      "actions:",
      "  - action: light.turn_on",
      "    target:",
      "      entity_id:",
      "        - light.kitchen_main",
      "        - 'sensor.temp'",
    ].join("\n");
    expect(hints(text)).toEqual([
      `Hall light@${end(text, "light.hallway")}`,
      `Kitchen light@${end(text, "light.kitchen_main")}`,
      `Living room temperature@${end(text, "sensor.temp")}`,
    ]);
  });

  it("hints every entity of a flow list", () => {
    const text = "entity_id: [light.kitchen_main, 'light.hallway']";
    expect(hints(text)).toEqual([
      `Kitchen light@${end(text, "light.kitchen_main")}`,
      `Hall light@${end(text, "light.hallway")}`,
    ]);
  });

  it("hints the entity of a dashboard card", () => {
    const text = "type: tile\nentity: light.kitchen_main\n";
    expect(hints(text)).toEqual([
      `Kitchen light@${end(text, "light.kitchen_main")}`,
    ]);
  });

  it("hints an area by the name in Home Assistant, only under `area_id`", () => {
    const text = [
      "target:",
      "  area_id:",
      "    - lounge",
      "    - attic",
      "name: lounge",
    ].join("\n");
    expect(hints(text)).toEqual([`Living room@${end(text, "lounge")}`]);
  });

  it("hints nothing for what Home Assistant does not have", () => {
    expect(hints("entity_id: light.gone\narea_id: attic")).toEqual([]);
    expect(hints("entity_id: switch.no_name")).toEqual([]);
  });

  it("hints an entity without a state by its name in the registry", () => {
    const text = "entity_id: switch.no_state";
    expect(hints(text)).toEqual([`Coffee maker@${text.length}`]);
  });

  it("hints nothing where the name is only the ID with spaces", () => {
    const hass = hassWith([state("light.living_room", "Living Room")]);
    expect(hints("entity_id: light.living_room", true, hass)).toEqual([]);
    expect(hints("area_id: kitchen")).toEqual([]);
  });

  it("hints nothing for a value that goes on on the lines below", () => {
    const text = [
      "entity_id: light.hallway",
      "  and more words",
      "target:",
      "  entity_id:",
      "    - light.kitchen_main",
      "      and more",
      "  area_id: 'lounge",
      "    and more'",
      "entity_id: [light.hallway,",
      "  sensor.temp]",
    ].join("\n");
    expect(hints(text)).toEqual([]);
    expect(yamlTargetAt(text, text.indexOf("light.hallway"), 1)).toBe(
      undefined,
    );
    expect(yamlTargetAt(text, text.indexOf("light.kitchen_main"), 1)).toBe(
      undefined,
    );
  });

  it("hints a value with a blank line and the next key after it", () => {
    const text = "entity_id: light.hallway\n\nname: x";
    expect(hints(text)).toEqual([`Hall light@${end(text, "light.hallway")}`]);
  });

  it("hints nothing in a key, a comment, a block of text or the action", () => {
    const text = [
      "light.kitchen_main: on",
      "# entity_id: light.kitchen_main",
      "description: |",
      "  light.kitchen_main",
      "action: script.morning",
    ].join("\n");
    expect(hints(text)).toEqual([]);
  });
});

describe("findHints in a template", () => {
  it("hints a string that is an entity, and `states.<domain>.<id>`", () => {
    const text =
      "{{ states('light.kitchen_main') }} {{ states.light.hallway }}";
    expect(hints(text, false)).toEqual([
      `Kitchen light@${end(text, "light.kitchen_main")}`,
      `Hall light@${end(text, "light.hallway")}`,
    ]);
  });

  it("hints a template in YAML", () => {
    const text = "value_template: \"{{ is_state('light.hallway', 'on') }}\"";
    expect(hints(text)).toEqual([`Hall light@${end(text, "light.hallway")}`]);
  });

  it("hints nothing outside a template, nor an area in one", () => {
    expect(
      hints("light.kitchen_main {{ area_name('lounge') }}", false),
    ).toEqual([]);
  });

  it("hints nothing for `states` a template makes itself", () => {
    const text = "{% set states = x %}{{ states.light.hallway }}";
    expect(hints(text, false)).toEqual([]);
  });
});

describe("findHints on a huge text", () => {
  it(`stops at ${MAX_HINTS} hints, the first ones`, () => {
    const text = Array.from(
      { length: MAX_HINTS + 100 },
      () => "- entity: light.kitchen_main",
    ).join("\n");
    const found = findHints(text, true, HASS);
    expect(found).toHaveLength(MAX_HINTS);
    expect(found[0].at).toBe(end(text, "light.kitchen_main"));
  });
});

describe("findHints with a cap", () => {
  // Values of YAML and templates in between, so the cap has to count both
  // in the order they are written.
  const text = [
    "entity_id: light.hallway",
    "value_template: \"{{ states('light.kitchen_main') }}\"",
    "entity_id: sensor.temp",
    "value_template: \"{{ states('light.hallway') }}\"",
    "entity_id: [light.kitchen_main, switch.no_state]",
  ].join("\n");

  it("keeps the first hints of both kinds, the way it would without one", () => {
    const all = findHints(text, true, HASS, Infinity);
    expect(all).toHaveLength(6);
    for (let limit = 1; limit <= 6; limit++) {
      expect(findHints(text, true, HASS, limit), `limit ${limit}`).toEqual(
        all.slice(0, limit),
      );
    }
  });
});

describe("yamlValues on long lists", () => {
  // Lists in lists, items with mappings, a list right on its key's column:
  // what a walk works out once is used again for each item.
  const text = [
    "actions:",
    "  - action: light.turn_on",
    "    target:",
    "      entity_id:",
    ...Array.from({ length: 30 }, (_, n) => `        - light.a_${n}`),
    "  - choose:",
    "      - conditions: []",
    "        sequence:",
    "          - action: light.toggle",
    "            entity_id:",
    ...Array.from({ length: 30 }, (_, n) => `            - light.b_${n}`),
    "entities:",
    ...Array.from({ length: 30 }, (_, n) =>
      n % 3 ? `- light.c_${n}` : `- entity: light.c_${n}\n  name: x`,
    ),
    // Cards whose tap performs an action: each asks whether its target
    // is what a step acts on, up through the same mappings.
    "cards:",
    ...Array.from({ length: 30 }, (_, n) =>
      [
        "  - type: button",
        `    entity: light.e_${n}`,
        "    tap_action:",
        n % 2 ? "      action: perform-action" : "      action: toggle",
        "      perform_action: light.turn_on",
        "      target:",
        `        entity_id: light.f_${n}`,
        "      data:",
        `        entity_id: script.g_${n}`,
      ].join("\n"),
    ),
    // Values that go on on the lines below: none is the ID on its line.
    "notes:",
    "  entity_id: light.k_1",
    "    and more words",
    "  name: 'light.k_2",
    "    and more'",
    "  entity_id: [light.k_3,",
    "    light.k_4]",
    "  more:",
    "    - light.k_5",
    "      and more",
    "  after: light.k_6",
    // A second document: the walk starts over there.
    "---",
    "- action: light.turn_on",
    "  target:",
    "    entity_id:",
    ...Array.from({ length: 30 }, (_, n) => `      - light.d_${n}`),
  ].join("\n");

  it("says what `yamlTargetAt` says about every value", () => {
    const walked = [...yamlValues(text)];
    expect(walked.length).toBeGreaterThan(90);
    for (const { named, target } of walked) {
      expect(target, `at ${named.from}`).toEqual(
        yamlTargetAt(text, named.from, 1),
      );
    }
  });

  it("finds a target at a place only where the walk has a value", () => {
    // The other way round: the start of every value written, read at its
    // place, has what the walk says there, and nothing where it has none.
    const walked = new Map(
      [...yamlValues(text)].map(({ named, target }) => [named.from, target]),
    );
    let start = 0;
    for (const line of text.split("\n")) {
      const value = /^[ -]*(?:[\w.]+: )?(\S)/.exec(line);
      if (value) {
        const at = start + value[0].length - 1;
        expect(yamlTargetAt(text, at, 1), `at ${at}: ${line}`).toEqual(
          walked.get(at),
        );
      }
      start += line.length + 1;
    }
    expect(walked.get(text.indexOf("light.k_6"))).toMatchObject({
      entityId: "light.k_6",
    });
  });
});

describe("installInlayHints", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    drawn.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const install = (text: string, hass: { current: any }, on = true) => {
    let listener: ((update: unknown) => void) | undefined;
    const switchedOn = { on };
    const view = {
      dom: { isConnected: true },
      state: { doc: { toString: () => text } },
      dispatch: ({ effects }: any) => {
        listener = effects;
      },
    };
    const editor = { mode: "yaml" } as any;
    const refresh = installInlayHints(
      editor,
      view,
      {},
      {
        on: () => switchedOn.on,
        hass: () => hass.current as HomeAssistant,
      },
    )!;
    const type = (next: string) => {
      text = next;
      listener?.({ docChanged: true });
    };
    return { refresh, type, switchedOn, editor };
  };

  it("draws anew after an edit that leaves the same hints", () => {
    // Enter right behind an ID: CodeMirror moved its hint to the next
    // line, where the same hint does not belong.
    const { type } = install("entity_id: light.hallway", { current: HASS });

    type("entity_id: light.hallway\n");
    vi.advanceTimersByTime(300);
    expect(drawn).toEqual([
      [{ at: 24, text: "Hall light" }],
      [{ at: 24, text: "Hall light" }],
    ]);
  });

  it("takes the hints off a view made read-only, and back once editable", () => {
    const { refresh, editor } = install("entity_id: light.hallway", {
      current: HASS,
    });

    editor.readOnly = true;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([]);

    editor.readOnly = false;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[2]).toEqual([{ at: 24, text: "Hall light" }]);
  });

  it("draws anew when Home Assistant names entities another way", () => {
    // A device or a floor renamed: `formatEntityName` is new, the states
    // are not.
    const hass = { current: HASS };
    const { refresh } = install("entity_id: light.hallway", hass);

    hass.current = {
      ...HASS,
      formatEntityName: (stateObj: any) =>
        `Hallway ${stateObj.attributes.friendly_name}`,
    };
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([{ at: 24, text: "Hallway Hall light" }]);
  });

  it("draws at once, and again a moment after the text changes", () => {
    const { type } = install("entity_id: light.hallway", { current: HASS });
    expect(drawn).toEqual([[{ at: 24, text: "Hall light" }]]);

    type("entity_id: light.kitchen_main");
    expect(drawn).toHaveLength(1);
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([{ at: 29, text: "Kitchen light" }]);
  });

  it("draws nothing anew when a state changed but no name did", () => {
    const hass = { current: HASS };
    const { refresh } = install("entity_id: light.hallway", hass);

    refresh();
    vi.advanceTimersByTime(1000);
    hass.current = { ...HASS, states: { ...HASS.states } };
    refresh();
    vi.advanceTimersByTime(1000);
    expect(drawn).toHaveLength(1);
  });

  it("draws anew when a name changed", () => {
    const hass = { current: HASS };
    const { refresh } = install("entity_id: light.hallway", hass);

    hass.current = hassWith([state("light.hallway", "Front hall")]);
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([{ at: 24, text: "Front hall" }]);
  });

  it("takes the hints off when switched off, and back on", () => {
    const { refresh, switchedOn } = install("entity_id: light.hallway", {
      current: HASS,
    });

    switchedOn.on = false;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([]);

    switchedOn.on = true;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[2]).toEqual([{ at: 24, text: "Hall light" }]);
  });
});
