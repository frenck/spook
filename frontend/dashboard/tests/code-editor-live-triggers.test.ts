import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  automationDraft,
  conditionMark,
  installLiveTriggers,
  listPlaces,
  liveItems,
  MAX_LIVE,
} from "../src/code-editor/live-triggers";

/* eslint-disable @typescript-eslint/no-explicit-any -- a fake of Home
   Assistant's CodeMirror and its connection, as loose as the real ones are
   to Spook. */

// The layer draws into `drawn`: what decorations.ts would hand CodeMirror,
// a line as `line:<class>@<where>`. The marks in the lint column into
// `marked`: a mark as `pass(<label>)@<where>` or `fail(...)`. Without
// `room`, the editor has no lint column (a read-only one).
const drawn: string[][] = [];
const marked: { marks: string[] }[] = [];
const gutter = { missing: false, room: true };
let plugin: any;
let createPlugin: () => unknown;
vi.mock("../src/code-editor/decorations", () => ({
  installDecorationLayer: () => ({
    kit: {
      Decoration: {
        line: ({ class: className }: any) => ({
          range: (at: number) => `line:${className}@${at}`,
        }),
      },
      StateEffect: { appendConfig: { of: (extension: unknown) => extension } },
      ViewPlugin: {
        define: (create: () => unknown) => {
          createPlugin = create;
          plugin = create();
          return plugin;
        },
      },
      WidgetType: class {},
    },
    set: (decorations: string[]) => drawn.push([...decorations].sort()),
  }),
  installLintColumnMarks: () =>
    gutter.missing
      ? undefined
      : {
          kit: {
            GutterMarker: class {
              range(this: any, at: number) {
                return `${this.passes ? "pass" : "fail"}${this.label ? `(${this.label})` : ""}@${at}`;
              }
            },
          },
          hasRoom: () => gutter.room,
          set: (marks: string[]) => marked.push({ marks: [...marks].sort() }),
        },
}));

const AUTOMATION = [
  "alias: Hallway",
  "triggers:",
  "  - trigger: state",
  "    entity_id: input_boolean.hallway",
  "  # every five minutes",
  "  - trigger: time_pattern",
  '    minutes: "/5"',
  "conditions:",
  "  - condition: state",
  "    entity_id: sun.sun",
  "    state: below_horizon",
  "  - \"{{ is_state('input_boolean.hallway', 'on') }}\"",
  "actions: []",
].join("\n");

const DRAFT = {
  alias: "Hallway",
  triggers: [
    { trigger: "state", entity_id: "input_boolean.hallway" },
    { trigger: "time_pattern", minutes: "/5" },
  ],
  conditions: [
    { condition: "state", entity_id: "sun.sun", state: "below_horizon" },
    "{{ is_state('input_boolean.hallway', 'on') }}",
  ],
  actions: [],
};

/** What the layer drew last. */
const last = () => drawn[drawn.length - 1];
/** The marks in the gutter last. */
const lastMarks = () => marked[marked.length - 1]?.marks;

/** The places of a list, as the text they hold. */
const placed = (text: string, keys: string[]) =>
  listPlaces(text, keys)?.map(({ from, to }) => text.slice(from, to));

describe("listPlaces", () => {
  it("places each item from its first line to its last", () => {
    expect(placed(AUTOMATION, ["triggers", "trigger"])).toEqual([
      "  - trigger: state\n    entity_id: input_boolean.hallway",
      '  - trigger: time_pattern\n    minutes: "/5"',
    ]);
    expect(placed(AUTOMATION, ["conditions", "condition"])).toEqual([
      "  - condition: state\n    entity_id: sun.sun\n    state: below_horizon",
      "  - \"{{ is_state('input_boolean.hallway', 'on') }}\"",
    ]);
  });

  it("places items on the column of their key, and the legacy key", () => {
    const text = "trigger:\n- platform: sun\n  event: sunset\nactions: []";
    expect(placed(text, ["triggers", "trigger"])).toEqual([
      "- platform: sun\n  event: sunset",
    ]);
  });

  it("keeps a block scalar in its item", () => {
    const text = [
      "conditions:",
      "  - condition: template",
      "    value_template: >",
      "      {{ true }}",
      "",
      "      # still the template",
      "  - condition: state",
    ].join("\n");
    expect(placed(text, ["conditions"])).toEqual([
      "  - condition: template\n    value_template: >\n      {{ true }}\n\n      # still the template",
      "  - condition: state",
    ]);
  });

  it("places nothing beside a key at the top it cannot read as a name", () => {
    const keys = ["triggers", "trigger"];
    // An explicit key is a list js-yaml reads too: which one Home
    // Assistant keeps, the text does not say.
    const explicit = [
      "trigger:",
      "  - trigger: event",
      "    event_type: a",
      "? triggers",
      ": - trigger: event",
      "    event_type: b",
    ].join("\n");
    expect(listPlaces(explicit, keys)).toBeUndefined();
    expect(
      listPlaces("<<: *base\ntriggers:\n  - a: 1", ["triggers"]),
    ).toBeUndefined();
    // A quoted key is still a name.
    expect(placed('"alias": x\ntriggers:\n  - a: 1', ["triggers"])).toEqual([
      "  - a: 1",
    ]);
  });

  it("places nothing past a quote in a flow collection that goes on to the next line", () => {
    // YAML closes the quote on the next line; Spook reads it as open to
    // the end, over the actions too.
    const text = [
      "triggers:",
      "  - trigger: event",
      '    event_data: {value: "first',
      '      second"}',
      "actions: []",
    ].join("\n");
    expect(listPlaces(text, ["triggers"])).toBeUndefined();

    // The same, on one line: fine.
    expect(
      placed(
        'triggers:\n  - trigger: event\n    event_data: {value: "first second"}\nactions: []',
        ["triggers"],
      ),
    ).toEqual(['  - trigger: event\n    event_data: {value: "first second"}']);
  });

  it("places nothing it is not certain of", () => {
    // None, twice, or both keys.
    expect(listPlaces("alias: x", ["triggers"])).toBeUndefined();
    expect(
      listPlaces("triggers:\n  - a: 1\ntriggers:\n  - b: 1", ["triggers"]),
    ).toBeUndefined();
    expect(
      listPlaces("trigger:\n  - a: 1\ntriggers:\n  - b: 1", [
        "triggers",
        "trigger",
      ]),
    ).toBeUndefined();
    // A flow list, a tag, an anchor, a mapping instead of a list.
    expect(listPlaces("triggers: [{a: 1}]", ["triggers"])).toBeUndefined();
    expect(listPlaces("triggers: !input t", ["triggers"])).toBeUndefined();
    expect(listPlaces("triggers: &t\n  - a: 1", ["triggers"])).toBeUndefined();
    expect(listPlaces("triggers:\n  trigger: state", ["triggers"])).toBe(
      undefined,
    );
    // An item further out than the first, or more than one document.
    expect(
      listPlaces("triggers:\n    - a: 1\n  - b: 1", ["triggers"]),
    ).toBeUndefined();
    expect(
      listPlaces("---\ntriggers:\n  - a: 1", ["triggers"]),
    ).toBeUndefined();
    // Only a key at the top.
    expect(
      listPlaces("actions:\n  - triggers:\n      - a: 1", ["triggers"]),
    ).toBeUndefined();
  });
});

describe("liveItems", () => {
  const described = (text: string, draft: unknown) =>
    liveItems(text, draft).map(
      ({ kind, config, place }) =>
        `${kind} ${JSON.stringify(config)} ${text.slice(place.from, place.to).split("\n")[0].trim()}`,
    );

  it("subscribes to every trigger and condition, a template as a template condition", () => {
    expect(described(AUTOMATION, DRAFT)).toEqual([
      'trigger {"trigger":"state","entity_id":"input_boolean.hallway"} - trigger: state',
      'trigger {"trigger":"time_pattern","minutes":"/5"} - trigger: time_pattern',
      'condition {"condition":"state","entity_id":"sun.sun","state":"below_horizon"} - condition: state',
      `condition {"condition":"template","value_template":"{{ is_state('input_boolean.hallway', 'on') }}"} - "{{ is_state('input_boolean.hallway', 'on') }}"`,
    ]);
  });

  it("skips a trigger condition, the way Home Assistant's editor does", () => {
    const text =
      "conditions:\n  - condition: trigger\n    id: x\n  - condition: sun";
    expect(
      described(text, {
        conditions: [{ condition: "trigger", id: "x" }, { condition: "sun" }],
      }),
    ).toEqual(['condition {"condition":"sun"} - condition: sun']);
  });

  it("subscribes to nothing of a blueprint", () => {
    expect(
      liveItems(AUTOMATION, { ...DRAFT, use_blueprint: { path: "x" } }),
    ).toEqual([]);
  });

  it("subscribes to nothing of a list whose count the text does not match", () => {
    const draft = { ...DRAFT, triggers: [DRAFT.triggers[0]] };
    expect(liveItems(AUTOMATION, draft).map(({ kind }) => kind)).toEqual([
      "condition",
      "condition",
    ]);
  });

  it("subscribes to nothing of a list with an item that holds itself", () => {
    // `- &self` with `extra: *self`: what Home Assistant parses it into.
    const cyclic: Record<string, unknown> = { trigger: "state" };
    cyclic.extra = cyclic;
    const draft = { ...DRAFT, triggers: [DRAFT.triggers[0], cyclic] };
    expect(liveItems(AUTOMATION, draft).map(({ kind }) => kind)).toEqual([
      "condition",
      "condition",
    ]);
  });

  it("never subscribes to a webhook trigger, nor a merged list with one", () => {
    const text = [
      "triggers:",
      "  - trigger: webhook",
      "    webhook_id: a",
      "  - triggers:",
      "      - platform: webhook",
      "        webhook_id: b",
      "  - trigger: state",
    ].join("\n");
    const draft = {
      triggers: [
        { trigger: "webhook", webhook_id: "a" },
        { triggers: [{ platform: "webhook", webhook_id: "b" }] },
        { trigger: "state" },
      ],
    };
    expect(described(text, draft)).toEqual([
      'trigger {"trigger":"state"} - trigger: state',
    ]);
  });

  it("counts every trigger of a merged list toward the first ones", () => {
    const text = `triggers:\n  - triggers: []\n${"  - trigger: homeassistant\n".repeat(10)}`;
    const merged = (count: number) => ({
      triggers: Array.from({ length: count }, () => ({ trigger: "event" })),
    });
    const flat = Array.from({ length: 10 }, () => ({
      trigger: "homeassistant",
    }));

    // 15 of the merged list, then 5 more.
    expect(liveItems(text, { triggers: [merged(15), ...flat] })).toHaveLength(
      6,
    );
    // One more than fits: nothing from there on.
    expect(
      liveItems(text, { triggers: [merged(MAX_LIVE + 1), ...flat] }),
    ).toEqual([]);
  });

  it("leaves a merged list without triggers out", () => {
    const text = `triggers:\n${"  - triggers: []\n".repeat(25)}`;
    expect(
      liveItems(text, {
        triggers: Array.from({ length: 25 }, () => ({ triggers: [] })),
      }),
    ).toEqual([]);
  });

  it("subscribes to nothing of a list with an item an alias makes huge", () => {
    // `&a [..]`, then `&b [*a, *a]` and so on: a few lines, written out
    // twice as big at every step.
    let shared: unknown = { event_type: "x" };
    for (let level = 0; level < 16; level++) {
      shared = { left: shared, right: shared };
    }
    const huge = { trigger: "event", event_data: shared };
    const draft = { ...DRAFT, triggers: [DRAFT.triggers[0], huge] };
    expect(liveItems(AUTOMATION, draft).map(({ kind }) => kind)).toEqual([
      "condition",
      "condition",
    ]);

    // Shared, but small: fine.
    let small: unknown = { event_type: "x" };
    for (let level = 0; level < 4; level++) {
      small = { left: small, right: small };
    }
    const fine = {
      ...DRAFT,
      triggers: [DRAFT.triggers[0], { ...huge, event_data: small }],
    };
    expect(liveItems(AUTOMATION, fine)).toHaveLength(4);
  });

  it("never subscribes to a trigger that changes what the house does", () => {
    const configs = [
      { trigger: "conversation", command: "turn on the kitchen light" },
      { triggers: [{ platform: "conversation", command: "hello" }] },
      { trigger: "samsungtv.turn_on", entity_id: "media_player.tv" },
      { trigger: "webostv.turn_on", entity_id: "media_player.tv" },
      { trigger: "lg_netcast.turn_on", entity_id: "media_player.tv" },
      { trigger: "device", domain: "philips_js", type: "turn_on" },
      { trigger: "device", domain: "samsungtv", type: "samsungtv.turn_on" },
      {
        trigger: "device",
        options: { domain: "webostv", type: "webostv.turn_on" },
      },
      { triggers: [{ trigger: "device", options: { domain: "lg_netcast" } }] },
      { trigger: "device", domain: "zha", type: "remote_button_short_press" },
      { trigger: "mqtt", topic: "a" },
    ];
    const text = `triggers:\n${configs.map(() => "  - trigger: x\n").join("")}`;
    expect(
      liveItems(text, { triggers: configs }).map(
        ({ config }) => (config as any).domain ?? (config as any).trigger,
      ),
    ).toEqual(["zha", "mqtt"]);
  });

  it("never subscribes to a trigger that holds one that changes the house", () => {
    const configs = [
      {
        trigger: "spook.debounce",
        options: {
          triggers: [{ trigger: "conversation", command: "hello" }],
          for: { seconds: 5 },
        },
      },
      {
        trigger: "spook.sequence",
        options: {
          steps: [
            { trigger: "state", entity_id: "light.kitchen" },
            { trigger: "webhook", webhook_id: "a" },
          ],
        },
      },
      {
        trigger: "spook.all_of",
        options: {
          triggers: [
            {
              trigger: "spook.debounce",
              options: {
                triggers: [
                  { trigger: "device", options: { domain: "samsungtv" } },
                ],
              },
            },
          ],
        },
      },
      {
        trigger: "spook.debounce",
        options: {
          triggers: [{ trigger: "state", entity_id: "light.kitchen" }],
        },
      },
    ];
    const text = `triggers:\n${configs.map(() => "  - trigger: x\n").join("")}`;
    expect(
      liveItems(text, { triggers: configs }).map(
        ({ config }) => (config as any).trigger,
      ),
    ).toEqual(["spook.debounce"]);
  });

  it("subscribes to nothing of a list with an item whose text an alias makes huge", () => {
    // One long string, repeated by an alias: few values, much text.
    const long = "x".repeat(20_000);
    const huge = {
      trigger: "event",
      event_data: Array.from({ length: 10 }, () => long),
    };
    const draft = { ...DRAFT, triggers: [DRAFT.triggers[0], huge] };
    expect(liveItems(AUTOMATION, draft).map(({ kind }) => kind)).toEqual([
      "condition",
      "condition",
    ]);

    // The same with a long key.
    const longKey = { [long]: 1 };
    const keyed = {
      ...DRAFT,
      triggers: [
        DRAFT.triggers[0],
        {
          ...huge,
          event_data: Array.from({ length: 10 }, () => longKey),
        },
      ],
    };
    expect(liveItems(AUTOMATION, keyed)).toHaveLength(2);

    // Once: fine.
    const fine = {
      ...DRAFT,
      triggers: [DRAFT.triggers[0], { ...huge, event_data: [long] }],
    };
    expect(liveItems(AUTOMATION, fine)).toHaveLength(4);
  });

  it("subscribes to the first ones only", () => {
    const count = MAX_LIVE + 5;
    const text = `triggers:\n${"  - trigger: homeassistant\n".repeat(count)}`;
    const draft = {
      triggers: Array.from({ length: count }, () => ({
        trigger: "homeassistant",
      })),
    };
    expect(liveItems(text, draft)).toHaveLength(MAX_LIVE);
  });
});

/** A code editor in the YAML mode of the automation editor, as on the page. */
function automationPage(config: unknown) {
  const automationEditor = document.createElement(
    "ha-automation-editor",
  ) as any;
  automationEditor.config = config;
  const yamlEditor = document.createElement("ha-yaml-editor");
  automationEditor.attachShadow({ mode: "open" }).append(yamlEditor);
  const editor = document.createElement("ha-code-editor") as any;
  yamlEditor.attachShadow({ mode: "open" }).append(editor);
  editor.mode = "yaml";
  document.body.append(automationEditor);
  return { automationEditor, editor };
}

describe("automationDraft", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("is the config of the automation editor around the YAML editor", () => {
    const { automationEditor, editor } = automationPage(DRAFT);
    expect(automationDraft(editor)).toBe(DRAFT);

    automationEditor.yamlErrors = "Bad indentation";
    expect(automationDraft(editor)).toBeUndefined();
  });

  it("is nothing for another editor", () => {
    const editor = document.createElement("ha-code-editor");
    document.body.append(editor);
    expect(automationDraft(editor)).toBeUndefined();

    const script = document.createElement("ha-script-editor") as any;
    script.config = DRAFT;
    const yamlEditor = document.createElement("ha-yaml-editor");
    script.attachShadow({ mode: "open" }).append(yamlEditor);
    const inScript = document.createElement("ha-code-editor");
    yamlEditor.attachShadow({ mode: "open" }).append(inScript);
    expect(automationDraft(inScript)).toBeUndefined();
  });
});

describe("conditionMark", () => {
  it("draws Home Assistant's check or cross, with its label", () => {
    const kit = { GutterMarker: class {} } as any;
    const pass = (conditionMark(kit, true, "Passes right now") as any).toDOM();
    expect(pass.dataset.state).toBe("pass");
    expect(pass.getAttribute("aria-label")).toBe("Passes right now");
    expect(pass.querySelector("path").getAttribute("d")).toMatch(/^M12 2C6\.5/);

    const fail = (conditionMark(kit, false, "") as any).toDOM();
    expect(fail.dataset.state).toBe("fail");
    expect(fail.hasAttribute("aria-label")).toBe(false);
    expect(fail.querySelector("path").getAttribute("d")).toMatch(/^M12,2C17/);

    const same = conditionMark(kit, true, "Passes right now") as any;
    expect(same.eq(conditionMark(kit, true, "Passes right now"))).toBe(true);
    expect(same.eq(conditionMark(kit, false, "Passes right now"))).toBe(false);
  });
});

/** A document like CodeMirror's, of what Spook reads of one. */
function docOf(text: string) {
  const rows = text.split("\n");
  const starts = rows.map((_, number) =>
    rows.slice(0, number).reduce((at, row) => at + row.length + 1, 0),
  );
  const line = (number: number) => ({
    number,
    from: starts[number - 1],
    to: starts[number - 1] + rows[number - 1].length,
  });
  return {
    length: text.length,
    lines: rows.length,
    toString: () => text,
    line,
    lineAt: (at: number) => line(starts.filter((start) => start <= at).length),
  };
}

interface Subscription {
  message: Record<string, unknown>;
  send: (message: unknown) => void;
  stopped: boolean;
}

describe("installLiveTriggers", () => {
  let subscriptions: Subscription[];
  let validated: unknown[];
  let hass: any;
  let strings: () => Promise<(key: string) => string>;
  let onReady: (() => void)[];
  let onDisconnected: (() => void)[];

  beforeEach(() => {
    vi.useFakeTimers();
    drawn.length = 0;
    marked.length = 0;
    gutter.missing = false;
    gutter.room = true;
    subscriptions = [];
    validated = [];
    strings = async () => (key: string) => key.split(".").pop()!;
    onReady = [];
    onDisconnected = [];
    hass = {
      user: { is_admin: true },
      callWS: async (message: any) => {
        validated.push(message.triggers);
        return { triggers: { valid: message.triggers.trigger !== "broken" } };
      },
      connection: {
        addEventListener: (type: string, callback: () => void) => {
          if (type === "ready") {
            onReady.push(callback);
          } else if (type === "disconnected") {
            onDisconnected.push(callback);
          }
        },
        removeEventListener: (type: string, callback: () => void) => {
          if (type === "ready") {
            onReady = onReady.filter((listener) => listener !== callback);
          } else if (type === "disconnected") {
            onDisconnected = onDisconnected.filter(
              (listener) => listener !== callback,
            );
          }
        },
        subscribeMessage: async (send: any, message: any) => {
          if (message.trigger?.trigger === "refused") {
            throw { code: "invalid_format" };
          }
          const subscription = { message, send, stopped: false };
          subscriptions.push(subscription);
          return async () => {
            subscription.stopped = true;
          };
        },
      },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  const install = (text = AUTOMATION, config: unknown = DRAFT) => {
    const page = automationPage(config);
    const switchedOn = { on: true };
    const view = {
      dom: { isConnected: true },
      state: { doc: docOf(text) },
      dispatch: () => {},
    };
    const refresh = installLiveTriggers(
      page.editor,
      view,
      {},
      {
        on: () => switchedOn.on,
        hass: () => hass,
        strings: () => strings(),
        stringKey: (key) => `component.spook.config_panel.code_editor.${key}`,
      },
    )!;

    // Typing: the document changes, and the draft with it when it parses.
    const type = (next: string, draft?: unknown) => {
      view.state.doc = docOf(next);
      if (draft === undefined) {
        page.automationEditor.yamlErrors = "Bad indentation";
      } else {
        page.automationEditor.yamlErrors = undefined;
        page.automationEditor.config = draft;
      }
      plugin.update({
        docChanged: true,
        changes: { mapPos: (at: number) => at },
      });
    };
    return { ...page, view, refresh, type, switchedOn };
  };

  const live = () =>
    subscriptions
      .filter(({ stopped }) => !stopped)
      .map(({ message }) => message);

  it("validates each trigger, then subscribes to it and to each condition", async () => {
    install();
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual(DRAFT.triggers);
    expect(live()).toEqual([
      { type: "subscribe_condition", condition: DRAFT.conditions[0] },
      {
        type: "subscribe_condition",
        condition: {
          condition: "template",
          value_template: DRAFT.conditions[1],
        },
      },
      { type: "subscribe_trigger", trigger: DRAFT.triggers[0] },
      { type: "subscribe_trigger", trigger: DRAFT.triggers[1] },
    ]);
  });

  it("subscribes to no trigger that is invalid, and shows nothing of one refused", async () => {
    const text = "triggers:\n  - trigger: broken\n  - trigger: refused\n";
    install(text, {
      triggers: [{ trigger: "broken" }, { trigger: "refused" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toHaveLength(2);
    expect(live()).toEqual([]);
    expect(drawn).toEqual([]);
  });

  it("validates a trigger again once the connection is back, when it went before core answered", async () => {
    const { callWS } = hass;
    let lost = true;
    hass.callWS = async (message: any) => {
      if (lost && message.triggers.trigger === "time_pattern") {
        throw { type: "result", success: false, error: { code: 3 } };
      }
      return callWS(message);
    };
    const text = "triggers:\n  - trigger: time_pattern\n  - trigger: broken\n";
    install(text, {
      triggers: [{ trigger: "time_pattern" }, { trigger: "broken" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toEqual([]);
    expect(onReady).toHaveLength(1);

    // Back: the one the connection cut off is tried again, the invalid
    // one is left alone, and nothing waits for the next time.
    lost = false;
    onReady[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual([
      { trigger: "broken" },
      { trigger: "time_pattern" },
    ]);
    expect(live()).toEqual([
      { type: "subscribe_trigger", trigger: { trigger: "time_pattern" } },
    ]);
    expect(onReady).toEqual([]);
  });

  it("keeps the typing delay when the connection comes back while an edit waits", async () => {
    const { callWS } = hass;
    let lost = true;
    hass.callWS = async (message: any) => {
      if (lost) {
        throw { type: "result", success: false, error: { code: 3 } };
      }
      return callWS(message);
    };
    const { type } = install();
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).toHaveLength(1);
    lost = false;

    // An edit, and the connection back while typing goes on.
    const draft = {
      ...DRAFT,
      triggers: [
        DRAFT.triggers[0],
        { trigger: "time_pattern", minutes: "/10" },
      ],
    };
    type(AUTOMATION.replace('"/5"', '"/10"'), draft);
    await vi.advanceTimersByTimeAsync(500);
    onReady[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual([]);

    await vi.advanceTimersByTimeAsync(500);
    expect(validated).toHaveLength(2);
    expect(
      live().filter(({ type: kind }) => kind === "subscribe_trigger"),
    ).toHaveLength(2);
  });

  it("sends nothing it no longer wants once the connection is back", async () => {
    hass.connection.connected = false;
    install();
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual([]);
    expect(subscriptions).toEqual([]);

    // The editor goes before the connection is back: nothing waits for it.
    plugin.destroy();
    expect(onReady).toEqual([]);
    hass.connection.connected = true;
    for (const ready of [...onReady]) {
      ready();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual([]);
    expect(subscriptions).toEqual([]);
    expect(onReady).toEqual([]);
  });

  it("sends once the connection is back what it still wants", async () => {
    hass.connection.connected = false;
    install();
    await vi.advanceTimersByTimeAsync(0);
    expect(subscriptions).toEqual([]);

    hass.connection.connected = true;
    for (const ready of [...onReady]) {
      ready();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toHaveLength(4);
  });

  it("takes a condition's mark away while the connection is down, until core answers again", async () => {
    install();
    await vi.advanceTimersByTimeAsync(0);
    const state = subscriptions.find(
      ({ message }) => message.type === "subscribe_condition",
    )!;
    state.send({ result: true });
    expect(lastMarks()).toHaveLength(1);

    expect(onDisconnected).toHaveLength(1);
    onDisconnected[0]();
    expect(lastMarks()).toEqual([]);

    // Subscribed anew by the connection: core answers again.
    state.send({ result: false });
    expect(lastMarks()).toEqual([
      `fail(fails)@${AUTOMATION.indexOf("  - condition: state")}`,
    ]);

    plugin.destroy();
    expect(onDisconnected).toEqual([]);
  });

  it("stops waiting for the connection when the editor goes", async () => {
    hass.callWS = async () => {
      throw { type: "result", success: false, error: { code: 3 } };
    };
    const text = "triggers:\n  - trigger: time_pattern\n";
    install(text, { triggers: [{ trigger: "time_pattern" }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).toHaveLength(1);

    plugin.destroy();
    expect(onReady).toEqual([]);
  });

  it("names a mark in English when Home Assistant's strings do not come", async () => {
    strings = () => Promise.reject(new Error("offline"));
    install();
    await vi.advanceTimersByTimeAsync(0);
    subscriptions
      .find(({ message }) => message.type === "subscribe_condition")!
      .send({ result: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(lastMarks()).toEqual([
      `pass(Passes right now)@${AUTOMATION.indexOf("  - condition: state")}`,
    ]);

    // Strings without these: the same.
    strings = async () => () => "";
    install();
    await vi.advanceTimersByTimeAsync(0);
    const conditions = subscriptions.filter(
      ({ message }) => message.type === "subscribe_condition",
    );
    // The first condition of the second editor.
    conditions[conditions.length - 2].send({ result: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(lastMarks()).toEqual([
      `fail(Does not pass right now)@${AUTOMATION.indexOf("  - condition: state")}`,
    ]);
  });

  it("flashes the lines of a trigger that fires, and fades it out", async () => {
    install();
    await vi.advanceTimersByTimeAsync(0);
    const time = subscriptions.find(
      ({ message }) => (message.trigger as any)?.trigger === "time_pattern",
    )!;

    time.send({ variables: { trigger: {} } });
    const first = AUTOMATION.indexOf("  - trigger: time_pattern");
    const second = AUTOMATION.indexOf('    minutes: "/5"');
    expect(last()).toEqual([
      `line:spook-live-trigger-a@${first}`,
      `line:spook-live-trigger-a@${second}`,
    ]);

    // Again while it fades: the other class, so it starts over.
    await vi.advanceTimersByTimeAsync(1000);
    time.send({ variables: { trigger: {} } });
    expect(last()).toEqual([
      `line:spook-live-trigger-b@${first}`,
      `line:spook-live-trigger-b@${second}`,
    ]);

    await vi.advanceTimersByTimeAsync(1499);
    expect(last()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toEqual([]);
  });

  it("marks a condition in the gutter on its first line, live, and nothing on an error", async () => {
    install();
    await vi.advanceTimersByTimeAsync(0);
    const [sun, template] = subscriptions.filter(
      ({ message }) => message.type === "subscribe_condition",
    );
    const sunLine = AUTOMATION.indexOf("  - condition: state");
    const templateLine = AUTOMATION.indexOf('  - "{{');

    // Nothing before the first answer.
    expect(marked).toEqual([]);

    sun.send({ result: true });
    template.send({ result: false, template_errors: ["x"] });
    expect(lastMarks()).toEqual([
      `fail(fails)@${templateLine}`,
      `pass(passes)@${sunLine}`,
    ]);

    sun.send({ result: false });
    template.send({ error: "Error rendering template" });
    expect(lastMarks()).toEqual([`fail(fails)@${sunLine}`]);

    // An error wins, like in Home Assistant's live test.
    sun.send({ result: true, error: "Error rendering template" });
    expect(lastMarks()).toEqual([]);

    // A condition switched off answers neither true nor false.
    sun.send({ result: null });
    expect(lastMarks()).toEqual([]);
    expect(drawn).toEqual([]);
  });

  it("subscribes to no condition without a column for its marks", async () => {
    gutter.missing = true;
    install();
    await vi.advanceTimersByTimeAsync(0);
    expect(live().map(({ type }) => type)).toEqual([
      "subscribe_trigger",
      "subscribe_trigger",
    ]);
  });

  it("subscribes to conditions only while the lint column gives them room", async () => {
    gutter.room = false;
    const { refresh } = install();
    await vi.advanceTimersByTimeAsync(0);
    expect(live().map(({ type }) => type)).toEqual([
      "subscribe_trigger",
      "subscribe_trigger",
    ]);

    // Editable again: Home Assistant puts the lint column back.
    gutter.room = true;
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toHaveLength(4);
    subscriptions
      .find(({ message }) => message.type === "subscribe_condition")!
      .send({ result: true });
    expect(lastMarks()).toHaveLength(1);

    // Read-only: the conditions stop, their marks go, the triggers stay.
    gutter.room = false;
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(live().map(({ type }) => type)).toEqual([
      "subscribe_trigger",
      "subscribe_trigger",
    ]);
    expect(lastMarks()).toEqual([]);
  });

  it("resubscribes a moment after the text changes, keeping what did not change", async () => {
    const { type } = install();
    await vi.advanceTimersByTimeAsync(0);
    const before = [...subscriptions];

    const text = AUTOMATION.replace('"/5"', '"/10"');
    const draft = {
      ...DRAFT,
      triggers: [
        DRAFT.triggers[0],
        { trigger: "time_pattern", minutes: "/10" },
      ],
    };
    type(text, draft);
    await vi.advanceTimersByTimeAsync(999);
    expect(subscriptions).toHaveLength(before.length);

    await vi.advanceTimersByTimeAsync(1);
    expect(
      before.filter(({ stopped }) => stopped).map(({ message }) => message),
    ).toEqual([{ type: "subscribe_trigger", trigger: DRAFT.triggers[1] }]);
    expect(live()).toContainEqual({
      type: "subscribe_trigger",
      trigger: { trigger: "time_pattern", minutes: "/10" },
    });
    expect(live()).toHaveLength(4);
  });

  it("moves what it draws along with an edit, before it reads the draft again", async () => {
    const { view } = install();
    await vi.advanceTimersByTimeAsync(0);
    const state = subscriptions.find(
      ({ message }) => (message.trigger as any)?.trigger === "state",
    )!;

    // A line typed above it all: the trigger is a line further down.
    const note = "# Hallway\n";
    view.state.doc = docOf(note + AUTOMATION);
    plugin.update({
      docChanged: true,
      changes: { mapPos: (at: number) => at + note.length },
    });
    state.send({ variables: { trigger: {} } });

    const first = note.length + AUTOMATION.indexOf("  - trigger: state");
    const second = note.length + AUTOMATION.indexOf("    entity_id: input_");
    expect(last()).toEqual([
      `line:spook-live-trigger-a@${first}`,
      `line:spook-live-trigger-a@${second}`,
    ]);
  });

  it("stops at once when the text stops parsing, however fast the typing", async () => {
    const { type } = install();
    await vi.advanceTimersByTimeAsync(0);
    const time = subscriptions.find(
      ({ message }) => (message.trigger as any)?.trigger === "time_pattern",
    )!;
    subscriptions[0].send({ result: true });
    time.send({ variables: { trigger: {} } });
    expect(lastMarks()).toHaveLength(1);
    expect(last()).toHaveLength(2);

    // Keys typed less than the delay apart: none of them waits for it.
    type(`${AUTOMATION}\n  b`);
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toEqual([]);
    expect(lastMarks()).toEqual([]);
    expect(last()).toEqual([]);

    type(`${AUTOMATION}\n  ba`);
    await vi.advanceTimersByTimeAsync(300);
    type(`${AUTOMATION}\n  bad: [`);
    await vi.advanceTimersByTimeAsync(300);
    expect(live()).toEqual([]);

    // Back to what parses: subscribed anew once typing stops.
    type(AUTOMATION, DRAFT);
    await vi.advanceTimersByTimeAsync(999);
    expect(live()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(live()).toHaveLength(4);
  });

  it("stops a trigger that changed at once, and subscribes to the new one once typing stops", async () => {
    const { type } = install();
    await vi.advanceTimersByTimeAsync(0);
    const time = subscriptions.find(
      ({ message }) => (message.trigger as any)?.trigger === "time_pattern",
    )!;

    type(AUTOMATION.replace('"/5"', '"/10"'), {
      ...DRAFT,
      triggers: [
        DRAFT.triggers[0],
        { trigger: "time_pattern", minutes: "/10" },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(time.stopped).toBe(true);
    expect(live()).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(1000);
    expect(live()).toHaveLength(4);
  });

  it("stops a list at once when an item of it holds itself, and never throws", async () => {
    const { type } = install();
    await vi.advanceTimersByTimeAsync(0);
    const time = subscriptions.find(
      ({ message }) => (message.trigger as any)?.trigger === "time_pattern",
    )!;
    subscriptions[0].send({ result: true });
    time.send({ variables: { trigger: {} } });
    expect(last()).toHaveLength(2);

    const cyclic: Record<string, unknown> = { trigger: "state" };
    cyclic.extra = cyclic;
    const draft = { ...DRAFT, triggers: [DRAFT.triggers[0], cyclic] };
    const text = AUTOMATION.replace(
      "  - trigger: time_pattern",
      "  - &self\n    trigger: state\n    extra: *self",
    ).replace('    minutes: "/5"\n', "");
    expect(() => type(text, draft)).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(live().map(({ type: kind }) => kind)).toEqual([
      "subscribe_condition",
      "subscribe_condition",
    ]);
    expect(last()).toEqual([]);
    expect(lastMarks()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(live()).toHaveLength(2);
  });

  it("stops everything while the text does not parse", async () => {
    const { type } = install();
    await vi.advanceTimersByTimeAsync(0);
    subscriptions[0].send({ result: true });
    expect(lastMarks()).toHaveLength(1);

    type(`${AUTOMATION}\n  bad: [`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(live()).toEqual([]);
    expect(lastMarks()).toEqual([]);

    type(AUTOMATION, DRAFT);
    await vi.advanceTimersByTimeAsync(1000);
    expect(live()).toHaveLength(4);
  });

  it("stops everything when switched off, out of YAML, or the view goes", async () => {
    const { refresh, switchedOn, editor } = install();
    await vi.advanceTimersByTimeAsync(0);

    switchedOn.on = false;
    refresh();
    expect(live()).toEqual([]);
    switchedOn.on = true;
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toHaveLength(4);

    editor.mode = "jinja2";
    refresh();
    expect(live()).toEqual([]);
    editor.mode = "yaml";
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toHaveLength(4);

    plugin.destroy();
    expect(live()).toEqual([]);
    refresh();
    await vi.advanceTimersByTimeAsync(5000);
    expect(live()).toEqual([]);
  });

  it("subscribes anew when CodeMirror makes the plugin again, after a new state", async () => {
    install();
    await vi.advanceTimersByTimeAsync(0);

    plugin.destroy();
    expect(live()).toEqual([]);
    plugin = createPlugin();
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toHaveLength(4);
  });

  it("stops a subscription that is confirmed after it is no longer wanted", async () => {
    // Core confirms only when the test says so.
    const { subscribeMessage } = hass.connection;
    let confirm!: () => void;
    const confirmed = new Promise<void>((resolve) => (confirm = resolve));
    hass.connection.subscribeMessage = async (...args: any[]) => {
      const stop = await subscribeMessage(...args);
      await confirmed;
      return stop;
    };
    const { switchedOn, refresh } = install();
    await vi.advanceTimersByTimeAsync(0);
    expect(subscriptions.length).toBeGreaterThan(0);

    switchedOn.on = false;
    refresh();
    confirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(live()).toEqual([]);
  });

  it("gives nobody but an administrator anything", async () => {
    hass.user.is_admin = false;
    install();
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual([]);
    expect(subscriptions).toEqual([]);
  });

  it("gives an automation from a blueprint nothing", async () => {
    install(AUTOMATION, { ...DRAFT, use_blueprint: { path: "x.yaml" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(subscriptions).toEqual([]);
  });

  it("subscribes to nothing of a list it cannot place", async () => {
    install("triggers: [{trigger: state}]", {
      triggers: [{ trigger: "state" }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(validated).toEqual([]);
    expect(subscriptions).toEqual([]);
  });
});
