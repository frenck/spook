import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  ALL_HINT_KINDS,
  findHints,
  type HintKind,
  installInlayHints,
  type LabelNames,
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
  devices: {
    abc123: { id: "abc123", name: "Hue bridge", name_by_user: "Attic hub" },
    def456: { id: "def456", name: " Thermostat ", name_by_user: null },
    nameless: { id: "nameless", name: null, name_by_user: null },
  },
  floors: {
    ground: { floor_id: "ground", name: "Begane grond" },
    upstairs: { floor_id: "upstairs", name: "Upstairs" },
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

describe("findHints of devices, floors and labels", () => {
  const LABELS = {
    evening: { name: "Evening" },
    xmas: { name: "Christmas" },
  };
  const withLabels = (text: string, kinds = ALL_HINT_KINDS) =>
    findHints(text, true, HASS, MAX_HINTS, kinds, LABELS).map(
      ({ at, text: name }) => `${name}@${at}`,
    );

  it("hints a device by the name somebody gave it, before its own", () => {
    const text = "device_id: abc123\ndevice_id: def456";
    expect(withLabels(text)).toEqual([
      `Attic hub@${end(text, "abc123")}`,
      `Thermostat@${end(text, "def456")}`,
    ]);
  });

  it("hints a floor and a label, in lists and flow lists", () => {
    const text = [
      "target:",
      "  floor_id:",
      "    - ground",
      "    - upstairs",
      "  label_id: [xmas, 'evening']",
    ].join("\n");
    expect(withLabels(text)).toEqual([
      `Begane grond@${end(text, "ground")}`,
      `Christmas@${end(text, "xmas")}`,
    ]);
  });

  it("hints nothing for one Home Assistant does not have, or without a name", () => {
    expect(
      withLabels(
        "device_id: gone\ndevice_id: nameless\nfloor_id: attic\nlabel_id: gone",
      ),
    ).toEqual([]);
  });

  it("hints nothing where the name is only the ID with spaces", () => {
    expect(withLabels("floor_id: upstairs\nlabel_id: evening")).toEqual([]);
  });

  it("hints them only under their own key, and never in a template", () => {
    const text = [
      "name: abc123",
      "area_id: ground",
      "device: abc123",
      "labels: xmas",
      "message: \"{{ device_attr('abc123', 'name') }} {{ label_name('xmas') }}\"",
    ].join("\n");
    expect(withLabels(text)).toEqual([]);
  });

  it("hints no label before the labels are known", () => {
    expect(findHints("label_id: xmas", true, HASS)).toEqual([]);
  });

  it("hints only the kinds asked for, and every other kind still", () => {
    const text = [
      "entity_id: light.hallway",
      "area_id: lounge",
      "device_id: abc123",
      "floor_id: ground",
      "label_id: xmas",
      "message: \"{{ states('light.hallway') }}\"",
    ].join("\n");
    const all = withLabels(text);
    expect(all).toHaveLength(6);

    for (const kind of ALL_HINT_KINDS) {
      const others = new Set([...ALL_HINT_KINDS].filter((one) => one !== kind));
      const name = {
        entity: "Hall light",
        area: "Living room",
        device: "Attic hub",
        floor: "Begane grond",
        label: "Christmas",
      }[kind];
      expect(withLabels(text, others)).toEqual(
        all.filter((hint) => !hint.startsWith(`${name}@`)),
      );
    }
    expect(withLabels(text, new Set())).toEqual([]);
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
    // The switch of it all, the switch of each kind, and the labels.
    const switchedOn = {
      on,
      kinds: new Set<HintKind>(ALL_HINT_KINDS),
      labels: undefined as LabelNames | undefined,
    };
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
        kinds: () => (switchedOn.on ? switchedOn.kinds : new Set()),
        hass: () => hass.current as HomeAssistant,
        labels: () => switchedOn.labels,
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

  it("takes one kind off when its switch flips, live, and leaves the rest", () => {
    const text = "entity_id: light.hallway\nlabel_id: xmas";
    const { refresh, switchedOn } = install(text, { current: HASS });
    expect(drawn[0]).toEqual([{ at: 24, text: "Hall light" }]);

    // The labels come in.
    switchedOn.labels = { xmas: { name: "Christmas" } };
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([
      { at: 24, text: "Hall light" },
      { at: text.length, text: "Christmas" },
    ]);

    switchedOn.kinds = new Set(["label"]);
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[2]).toEqual([{ at: text.length, text: "Christmas" }]);

    switchedOn.kinds = new Set(["entity"]);
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[3]).toEqual([{ at: 24, text: "Hall light" }]);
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
