import assert from "node:assert/strict";
import type { Address } from "../../../src/connection/home.ts";
import { registerHooks } from "node:module";
import test from "node:test";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, env={}, window={}, workspace={}, Uri={}, ColorThemeKind={},
    CompletionItemKind={}, Location={}, Position={}, SignatureInformation={},
    SignatureHelp={}, ParameterInformation={}, Disposable={from(){}};
  export const languages = {
    registerCompletionItemProvider(_, provider){this.completion ??= provider},
    registerHoverProvider(_, provider){this.hover=provider},
    registerSignatureHelpProvider(){}
  };
  export class Range {constructor(start,end){this.start=start;this.end=end}}
  export class SnippetString {constructor(value){this.value=value}}
  export class CompletionItem {constructor(label){this.label=label}}
  export class Hover {constructor(contents,range){this.contents=contents;this.range=range}}
  export class MarkdownString {
    constructor(value){this.value=value}
    appendText(text){this.value+=text;return this}
    appendMarkdown(text){return this.appendText(text)}
  }
`);
const { languages } = await import(stub);
const yaml = new URL(import.meta.resolve("yaml"));
const countedYaml =
  "data:text/javascript," +
  encodeURIComponent(`
  export * from "${yaml}";
  import * as yaml from "${yaml}";
  export let parses = 0;
  export function parseDocument(...args) {
    parses++;
    return yaml.parseDocument(...args);
  }
`);
const counter = await import(countedYaml);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name === "yaml") return { url: countedYaml, shortCircuit: true };
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerActionCompletion } =
  await import("../../../src/editor/completion/action-completion.ts");
hooks.deregister();

test("offline linked navigation resolves titles and paths only in navigation slots", async () => {
  const text = `views:
  - title: /home
    subview: true
    back_path: '/home?tab=2#popup'`;
  const start = 80;
  const doc = { positionAt: (i: number) => i, offsetAt: (i: number) => i };
  let reads = 0;
  registerActionCompletion(
    () => undefined,
    async () => ({
      text,
      start,
      kind: "dashboard",
      current: () => true,
      dashboardRoutes: () => {
        reads++;
        return [{ path: "/home", title: "Kitchen", start: 0, end: 1 }];
      },
    }),
  );
  const title = start + text.indexOf("/home");
  const path = start + text.lastIndexOf("/home");
  const complete = (i: number) =>
    languages.completion.provideCompletionItems(doc, i, {});
  const hover = (i: number) => languages.hover.provideHover(doc, i, {});
  assert.equal(await complete(title + 1), undefined);
  assert.equal(await hover(title + 1), undefined);
  assert.equal(reads, 0);
  const [item] = await complete(path + 2);
  assert.equal(item.insertText, "/home");
  assert.equal(item.filterText, "/home Kitchen");
  assert.deepEqual([item.range.start, item.range.end], [path, path + 5]);
  const result = await hover(path + 2);
  assert.match(result.contents.value, /Kitchen/);
  assert.match(result.contents.value, /Dashboard/);
  assert.doesNotMatch(result.contents.value, /popup/);
  assert.equal(reads, 2);
});

test("dashboard gestures complete offline and explain quoted actions without moving the range", async () => {
  let text = `views:
  - cards:
      - type: button
        hold_action:
          action: 'navigate'
          nav`;
  const start = 21;
  const doc = { positionAt: (i: number) => i, offsetAt: (i: number) => i };
  languages.completion = undefined;
  registerActionCompletion(
    () => undefined,
    async () => ({ text, start, kind: "dashboard", current: () => true }),
  );
  const complete = (i: number) =>
    languages.completion.provideCompletionItems(doc, start + i, {});
  const before = counter.parses;
  const field = await complete(text.length);
  assert.equal(counter.parses - before, 1);
  assert.ok(
    field.some(
      (item: { insertText: string }) => item.insertText === "navigation_path: ",
    ),
  );
  assert.ok(
    !field.some(
      (item: { insertText: string }) => item.insertText === "action: ",
    ),
  );
  text = text.replace("          nav", "          navigation_path: /rooms");
  const key = text.indexOf("navigation_path");
  const keys = await complete(key + 2);
  assert.ok(
    keys.some(
      (item: { insertText: string }) => item.insertText === "navigation_path",
    ),
  );
  const at = text.indexOf("navigate");
  const values = await complete(at + 2);
  assert.equal(values.length, 7);
  const option = values.find(
    (item: { insertText: string }) => item.insertText === "more-info",
  );
  assert.deepEqual(
    [option.range.start, option.range.end],
    [start + at, start + at + 8],
  );
  const hover = await languages.hover.provideHover(doc, start + at + 2, {});
  assert.deepEqual(
    [hover.range.start, hover.range.end],
    [start + at, start + at + 8],
  );
  assert.match(hover.contents[0].value, /Navigate/);
  assert.match(hover.contents[1].value, /Home Assistant documentation/);
  text = text.replace("button", "custom:button");
  assert.equal(await complete(text.indexOf("navigate") + 2), undefined);
});

function completionProvider(
  source: Omit<CompletionSource, "current">,
  current = () => true,
) {
  const doc = { positionAt: (i: number) => i, offsetAt: (i: number) => i };
  languages.completion = undefined;
  registerActionCompletion(
    () => undefined,
    async () => ({ ...source, current }),
  );
  return () =>
    languages.completion.provideCompletionItems(
      doc,
      source.start + source.text.length,
      {},
    );
}

function checkSeconds(
  items:
    | {
        label: string;
        insertText: string;
        range: { start: number; end: number };
      }[]
    | undefined,
  start: number,
  end: number,
) {
  const seconds = items?.find((item) => item.label === "seconds");
  assert.ok(seconds, "Expected a seconds completion");
  assert.equal(seconds.insertText, "seconds: ");
  assert.deepEqual([seconds.range.start, seconds.range.end], [start, end]);
}

test("offline delay completion replaces just the partial unit in a linked script", async () => {
  const text = "sequence:\n  - delay:\n      minutes: 5\n      se";
  const start = 87;
  const complete = completionProvider({ text, start, kind: "script" });
  const items = await complete();
  const end = start + text.length;
  checkSeconds(items, end - 2, end);
  assert.ok(!items.some((item: { label: string }) => item.label === "minutes"));
});

test("offline blank delay offers a seconds value mapping", async () => {
  const text = "sequence:\n  - delay: ";
  const items = await completionProvider({ text, start: 0, kind: "script" })();
  const seconds = items?.find(
    (item: { label: string }) => item.label === "seconds",
  );

  assert.ok(seconds, "Expected a seconds completion");
  assert.equal(seconds.insertText, "\n      seconds: ");
  assert.equal(seconds.keepWhitespace, true);
  assert.deepEqual(
    [seconds.range.start, seconds.range.end],
    [text.lastIndexOf(":") + 1, text.length],
  );

  const unrelated = "sequence:\n  - action: light.turn_on\n    data: ";
  const unrelatedItems = await completionProvider({
    text: unrelated,
    start: 0,
    kind: "script",
  })();
  assert.ok(
    !unrelatedItems?.some(
      (item: { label: string }) => item.label === "seconds",
    ),
  );
});

test("action duration completions use the registered selector for that field", async () => {
  const { homeData } = await import("../../../src/editor/home/home-data.ts");
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      return {
        timer: {
          start: {
            fields: {
              duration: {
                selector: { duration: { enable_millisecond: true } },
              },
              message: { selector: { text: {} } },
            },
          },
        },
      } as T;
    },
  });
  const source = {
    text: "actions:\n  - action: timer.start\n    data:\n      duration:\n        ",
    start: 0,
    kind: "automation" as const,
    data,
  };
  const complete = completionProvider(source);
  const items = await complete();
  checkSeconds(items, source.text.length, source.text.length);
  assert.ok(
    items.some((item: { label: string }) => item.label === "milliseconds"),
  );
  source.text = source.text.replace("duration:", "message:");
  assert.ok(!(await complete())?.length);
});

test("a blank script launch mapping starts an input from the renamed target at the file offset", async () => {
  const { homeData } = await import("../../../src/editor/home/home-data.ts");
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "spook/editor/ownership")
          return [
            {
              entity_id: "script.lamp",
              script_key: "original",
              ownership: "managed",
            },
          ] as T;
        assert.equal(type, "get_services");
        return {
          script: {
            turn_on: {},
            original: {
              fields: {
                room: {
                  name: "Room",
                  selector: { select: { options: ["hall", "porch"] } },
                },
              },
            },
          },
        } as T;
      },
    },
    ["editor.ownership"],
  );
  const text =
    "actions:\n  - action: script.turn_on\n    target: {entity_id: script.lamp}\n    data:\n      variables: ";
  const start = 48;
  const [field] = await completionProvider({
    text,
    start,
    kind: "automation",
    data,
  })();
  assert.equal(field.label, "room");
  assert.equal(field.insertText, "\n        room: ");
  assert.equal(field.keepWhitespace, true);
  assert.equal(field.command.command, "editor.action.triggerSuggest");
  assert.deepEqual(
    [field.range.start, field.range.end],
    [start + text.length - 1, start + text.length],
  );
});

test("script fields, selector settings, hovers and defaults work without a connection", async () => {
  const start = 83;
  const root = "fields:\n  lamp:\n    ";
  const selector = root + "selector:\n      ";
  const number = selector + "number:\n        ";
  const complete = (text: string) =>
    completionProvider({ text, start, kind: "script" })();
  const find = async (text: string, label: string) =>
    (await complete(text)).find(
      (item: { label: string }) => item.label === label,
    );
  assert.match((await find(root + "req", "required")).detail, /required/);
  assert.match(
    (await find(selector + "num", "number")).insertText.value,
    /^number:/,
  );
  assert.match((await find(number + "mo", "mode")).detail, /slider/);
  const entity = selector + "entity:\n        ";
  const filter = await find(entity + "fil", "filter");
  assert.equal(filter.insertText.value, "filter:\n          $0");
  assert.equal(filter.command.command, "editor.action.triggerSuggest");
  const domain = await find(entity + "filter:\n          - do", "domain");
  assert.equal(domain.insertText.value, "domain: $0");
  assert.equal(domain.command.command, "editor.action.triggerSuggest");
  assert.ok(await find(entity + "filter:\n          domain: li", "light"));

  const nested =
    selector + "object:\n        fields:\n          speed:\n            ";
  assert.match((await find(nested, "selector")).detail, /^Required/);
  assert.equal(
    (await find(nested + "selector:\n              nu", "number")).insertText
      .value,
    "number:\n                $0",
  );

  const value = await find(number + "mode: sl", "slider");
  assert.equal(value.insertText, "slider");
  assert.equal(value.range.start, start + number.length + 6);
  const hover = await languages.hover.provideHover(
    { positionAt: (i: number) => i, offsetAt: (i: number) => i },
    start + number.length + 1,
    {},
  );
  assert.match(hover.contents.value, /number.mode/);
  assert.equal(hover.range.start, start + number.length);
  assert.equal((await find(root + "advanced: ", "true")).insertText, "true");
  assert.equal(
    (
      await find(
        selector + 'select:\n        options: ["on", "off"]\n    default: o',
        "on",
      )
    ).insertText,
    '"on"',
  );
});

const visibility = `views:
  - cards:
      - type: tile
        entity: input_select.unrelated
        visibility:
          - condition: `;

test("dashboard visibility offers frontend condition types without a home", async () => {
  const start = 47;
  const text = visibility + "nu";
  const items = await completionProvider({ text, start, kind: "dashboard" })();
  const numeric = items?.find(
    (item: { label: string }) => item.label === "numeric_state",
  );
  assert.ok(numeric, "Expected a numeric state condition");
  assert.equal(numeric.insertText, "numeric_state");
  assert.deepEqual(
    [numeric.range.start, numeric.range.end],
    [start + visibility.length, start + text.length],
  );
});

test("dashboard state and state_not suggest only the condition entity's states", async () => {
  let reads = 0;
  const data = {
    async stateLabels() {
      return (_: unknown, value: string) =>
        value === "off" ? "Uit" : undefined;
    },
    async entities() {
      reads++;
      return [
        { id: "input_select.unrelated", state: "Unrelated" },
        {
          id: "input_select.mode",
          state: "Home",
          options: ["Home", "Guests", "off"],
        },
      ];
    },
  } as unknown as CompletionSource["data"];
  const start = 31;
  for (const key of ["state", "state_not"]) {
    const text =
      visibility +
      `state
            entity: input_select.mode
            ${key}: o`;
    const items = await completionProvider({
      text,
      start,
      kind: "dashboard",
      data,
    })();
    const off = items?.find((item: { label: string }) => item.label === "off");
    assert.ok(off, "Missing off for " + key);
    assert.equal(off.insertText, '"off"');
    assert.equal(off.detail, "input_select.mode · Uit · Advertised option");
    const home = items.find((item: { label: string }) => item.label === "Home");
    assert.match(home.detail, /Current state/);
    assert.deepEqual(
      [off.range.start, off.range.end],
      [start + text.length - 1, start + text.length],
    );
    assert.ok(items.some((item: { label: string }) => item.label === "Guests"));
    assert.ok(
      !items.some((item: { label: string }) => item.label === "Unrelated"),
    );
  }
  assert.equal(reads, 2);
});

test("visibility completion closes a started quote and skips states already listed", async () => {
  const data = {
    async entities() {
      return [
        {
          id: "input_select.mode",
          state: "Home",
          options: ["Home", "I'm away"],
        },
      ];
    },
  } as unknown as CompletionSource["data"];
  const text =
    visibility +
    `state
            entity: input_select.mode
            state:
              - Home
              - 'I`;
  const items = await completionProvider({
    text,
    start: 0,
    kind: "dashboard",
    data,
  })();
  assert.deepEqual(
    items?.map((item: { insertText: string }) => item.insertText),
    ["I''m away'"],
  );
});

test("dashboard location only suggests unselected zones and attributes use the condition entity", async () => {
  const data = {
    async targets() {
      return undefined;
    },
    async entities() {
      return [
        { id: "zone.home", state: "0" },
        { id: "zone.work", state: "1" },
        {
          id: "light.hall",
          state: "off",
          attributeNames: ["brightness", "on"],
        },
      ];
    },
  } as unknown as CompletionSource["data"];
  for (const [condition, expected] of [
    [
      "location\n            target:\n              entity_id:\n                - zone.home\n                - z",
      ["zone.work"],
    ],
    [
      "numeric_state\n            entity: light.hall\n            attribute: ",
      ["brightness", '"on"'],
    ],
    [
      "state\n            entity: light.hall\n            attribute: ",
      ["brightness", '"on"'],
    ],
  ] as const) {
    const items = await completionProvider({
      text: visibility + condition,
      start: 0,
      kind: "dashboard",
      data,
    })();
    assert.deepEqual(
      items?.map((item: { insertText: string }) => item.insertText),
      expected,
    );
  }
});

test("dashboard visibility offers typed weekday and location options offline", async () => {
  for (const [condition, label, insert] of [
    ["time\n            weekdays: ", "mon", "[mon]"],
    [
      "time\n            weekdays:\n              - tue\n              - m",
      "mon",
      "mon",
    ],
    ["location\n            match_mode: a", "active_zone", "active_zone"],
    ["location\n            away: 't", "true", "true"],
  ]) {
    const text = visibility + condition;
    const items = await completionProvider({
      text,
      start: 0,
      kind: "dashboard",
    })();
    const pick = items?.find((item: { label: string }) => item.label === label);
    assert.equal(pick?.insertText, insert, condition);
    if (condition.includes("tue"))
      assert.ok(!items.some((item: { label: string }) => item.label === "tue"));
    if (label === "true") assert.equal(pick.range.start, text.indexOf("'t"));
  }
});

test("dashboard card suggestions use YAML IDs, retain source offsets and leave custom types alone", async () => {
  const base = "views:\n  - cards:\n      - type: ";
  const start = 41;
  const complete = (word: string) =>
    completionProvider({ text: base + word, start, kind: "dashboard" })();
  const items = await complete("if");
  const webpage = items.find(
    (item: { insertText: string }) => item.insertText === "iframe",
  );
  assert.match(webpage.filterText, /Webpage/);
  assert.equal(webpage.detail, "Dashboard card");
  assert.deepEqual(
    [webpage.range.start, webpage.range.end],
    [start + base.length, start + base.length + 2],
  );
  assert.equal(await complete("custom:my-card"), undefined);
});

test("dashboard fields start a blank card and prioritize missing inputs without duplicates", async () => {
  const base = "views:\n  - cards:\n      - ";
  const complete = (content: string) =>
    completionProvider({
      text: base + content,
      start: 17,
      kind: "dashboard",
    })();
  const [type] = await complete("ty");
  assert.equal(type.insertText, "type: ");
  assert.equal(type.command.command, "editor.action.triggerSuggest");
  const items = await complete("type: tile\n        name: Hall\n        en");
  const entity = items.find(
    (item: { label: string }) => item.label === "entity",
  );
  assert.equal(entity.detail, "Tile card");
  assert.equal(entity.insertText, "entity: ");
  assert.equal(entity.sortText, "!entity");
  assert.ok(!items.some((item: { label: string }) => item.label === "name"));
  assert.equal(await complete("type: custom:widget\n        en"), undefined);
});

test("thermostat and picture cards offer only compatible entities", async () => {
  const data = {
    async targets() {
      return undefined;
    },
    async entities() {
      return [
        "light.hall",
        "climate.home",
        "water_heater.boiler",
        "person.guest",
        "image.entry",
        "camera.front",
        "calendar.home",
        "calendar.work",
      ].map((id) => ({ id, state: "unknown" }));
    },
  } as unknown as CompletionSource["data"];
  for (const [type, field, expected] of [
    ["thermostat", "entity", ["climate.home", "water_heater.boiler"]],
    ["picture", "image_entity", ["person.guest", "image.entry"]],
    ["light", "entity", ["light.hall"]],
    ["picture-glance", "camera_image", ["camera.front"]],
    [
      "calendar",
      "entities:\n          - calendar.home\n          - ",
      ["calendar.work"],
    ],
  ] as const) {
    const text = `views:\n  - cards:\n      - type: ${type}\n        ${field}${field.endsWith(" ") ? "" : ": "}`;
    const items = await completionProvider({
      text,
      start: 0,
      kind: "dashboard",
      data,
    })();
    assert.deepEqual(
      items.map((item: { insertText: string }) => item.insertText),
      expected,
    );
  }
});

test("an entity list offers the settings of a row before the entity IDs", async () => {
  const data = {
    async targets() {
      return undefined;
    },
    async entities() {
      return [{ id: "light.hall", state: "off" }];
    },
  } as unknown as CompletionSource["data"];
  const base =
    "views:\n  - cards:\n      - type: glance\n        entities:\n          - ";
  const complete = (suffix: string, home?: typeof data) =>
    completionProvider({
      text: base + suffix,
      start: 9,
      kind: "dashboard",
      ...(home && { data: home }),
    })();
  type Item = {
    label: string;
    insertText: string;
    sortText?: string;
    range: object;
  };

  const items: Item[] = await complete("", data);
  const light = items.at(-1)!;
  assert.equal(light.insertText, "light.hall");
  const settings = items.slice(0, -1);
  assert.deepEqual(
    settings.slice(0, 2).map((item) => item.insertText),
    ["entity: ", "name: "],
  );
  // VS Code orders by sortText, or by the label without one.
  for (const item of settings) {
    assert.ok(item.sortText! < "light.hall");
    assert.deepEqual(item.range, light.range);
  }

  const labels = (found: Item[]) => found.map((item) => item.label);
  assert.ok(labels(await complete("")).includes("entity"));
  const rest = labels(await complete("entity: light.hall\n            "));
  assert.ok(rest.includes("show_state"));
  assert.ok(!rest.includes("entity"));
  assert.deepEqual(
    labels(await complete("entity: light.hall\n            show_state: ")),
    ["true", "false"],
  );
  // A finished ID is no place for a setting.
  assert.deepEqual(
    (await complete("light.hall", data)).map((item: Item) => item.insertText),
    ["light.hall"],
  );
});

test("energy cards reuse collection keys offline and quote names with spaces", async () => {
  const text =
    "views:\n  - cards:\n      - type: energy-date-selection\n        collection_key: 'energy_main house'\n      - type: energy-usage-graph\n        collection_key: energy_m";
  const [item] = await completionProvider({
    text,
    start: 12,
    kind: "dashboard",
  })();
  assert.equal(item.insertText, '"energy_main house"');
  assert.deepEqual(
    [item.range.start, item.range.end],
    [12 + text.lastIndexOf("energy_m"), 12 + text.length],
  );
});

test("activity cards offer registry target fields without looking up an action", async () => {
  const text =
    "views:\n  - cards:\n      - type: logbook\n        target:\n          area_id: hall\n          ";
  const data = {
    supportsTargets: true,
    async targets() {
      return undefined;
    },
    async entities() {
      return [{ id: "light.hall", state: "off" }];
    },
  } as unknown as CompletionSource["data"];
  const complete = (suffix: string) =>
    completionProvider({
      text: text + suffix,
      start: 0,
      kind: "dashboard",
      data,
    })();
  const labels = (items: { label: string }[]) =>
    items.map((item) => item.label);
  assert.deepEqual(labels(await complete("")).sort(), [
    "device_id",
    "entity_id",
    "floor_id",
    "label_id",
  ]);
  assert.equal((await complete("entity_id: "))[0].insertText, "light.hall");
});

test("dashboard options follow field completion offline with file-relative ranges", async () => {
  const base = "views:\n  - cards:\n      - type: tile\n        ";
  const start = 31;
  const complete = (suffix: string) =>
    completionProvider({ text: base + suffix, start, kind: "dashboard" })();
  const key = (await complete("hi")).find(
    (item: { label: string }) => item.label === "hide_state",
  );
  assert.equal(key.command.command, "editor.action.triggerSuggest");
  const text = key.insertText + "tr";
  const [choice] = await complete(text);
  assert.equal(choice.insertText, "true");
  assert.equal(choice.detail, "Tile card");
  assert.equal(choice.range.start, start + base.length + text.length - 2);
  assert.equal(choice.range.end, start + base.length + text.length);
});

test("filtering includes the opening quote when converting a string to a boolean", async () => {
  const text =
    "views:\n  - cards:\n      - type: button\n        show_state: 'f";
  const items = await completionProvider({
    text,
    start: 0,
    kind: "dashboard",
  })();
  const choice = items.find(
    (item: { label: string }) => item.label === "false",
  );
  assert.equal(choice.filterText, "'false");
  assert.equal(text.slice(choice.range.start, choice.range.end), "'f");
  assert.equal(choice.insertText, "false");
});

test("live card options use only the selected entity, respect lists and quote YAML strings", async () => {
  const data = {
    supportsTargets: true,
    async targets() {
      return {
        contextFields: (id: string) =>
          id === "sensor.test" ? ["area_name"] : [],
      };
    },
    async entities() {
      return [
        { id: "sensor.other", attributeNames: ["unrelated"] },
        {
          id: "sensor.test",
          attributeNames: ["state", "on", "pct", "mode"],
          numericAttributeNames: ["pct"],
        },
        { id: "weather.home", attributeNames: ["temperature", "local_index"] },
      ];
    },
  } as unknown as CompletionSource["data"];
  const complete = (type: string, field: string, entity = "sensor.test") =>
    completionProvider({
      text: `views:\n  - cards:\n      - type: ${type}\n        entity: ${entity}\n        ${field}`,
      data,
      start: 13,
      kind: "dashboard",
    })();
  const values = (items: { insertText: string }[]) =>
    items.map((item) => item.insertText);
  assert.deepEqual(values(await complete("entity", "attribute: ")), [
    "state",
    '"on"',
    "pct",
    "mode",
  ]);
  assert.deepEqual(values(await complete("gauge", "attribute: ")), ["pct"]);
  assert.deepEqual(
    values(
      await complete(
        "weather-forecast",
        "secondary_info_attribute: ",
        "weather.home",
      ),
    ),
    ["temperature", "local_index"],
  );
  assert.deepEqual(
    values(
      await complete("tile", "state_content:\n          - mode\n          - "),
    ),
    ["state", "last_changed", "last_updated", '"on"', "pct", "area_name"],
  );
});

test("card attribute hover stays on the exact name and late lookups cannot follow a home switch", async () => {
  const text =
    "views:\n  - cards:\n      - type: entity\n        entity: light.test\n        attribute: 'brightness'";
  const start = 49;
  const cursor = start + text.indexOf("brightness");
  const doc = { positionAt: (i: number) => i, offsetAt: (i: number) => i };
  let current = true;
  let switchHome = false;
  const data = {
    async entities() {
      if (switchHome) current = false;
      return [{ id: "light.test", attributeNames: ["brightness"] }];
    },
  } as unknown as CompletionSource["data"];
  languages.completion = undefined;
  registerActionCompletion(
    () => undefined,
    async () => ({
      text,
      start,
      kind: "dashboard",
      data,
      current: () => current,
    }),
  );
  const hover = () => languages.hover.provideHover(doc, cursor + 2, {});
  const complete = () =>
    languages.completion.provideCompletionItems(doc, cursor + 2, {});
  const hit = await hover();
  assert.deepEqual([hit.range.start, hit.range.end], [cursor, cursor + 10]);
  assert.match(hit.contents[0].value, /light.test/);
  const [item] = await complete();
  assert.equal(item.insertText, "brightness");
  assert.deepEqual([item.range.start, item.range.end], [cursor, cursor + 10]);
  switchHome = true;
  assert.equal(await complete(), undefined);
  current = true;
  assert.equal(await hover(), undefined);
});

test("tile options survive failed state reads without sharing custom card values", async () => {
  let reads = 0;
  const data = {
    async entities() {
      reads++;
      throw new Error();
    },
  } as unknown as CompletionSource["data"];
  for (const type of ["custom:tile", "tile"]) {
    const items = await completionProvider({
      text: `views:\n  - cards:\n      - type: ${type}\n        entity: light.hall\n        state_content: `,
      data,
      start: 0,
      kind: "dashboard",
    })();
    if (type === "tile")
      assert.ok(
        items.some((item: { label: string }) => item.label === "state"),
      );
    else assert.equal(items, undefined);
  }
  assert.equal(reads, 1);
});

test("script examples complete multiple choices offline without repeats", async () => {
  const text = `fields:
  mode:
    selector:
      select:
        multiple: true
        options: ["on", "off"]
    example:
      - "on"
      - o`;
  const start = 42;
  const items = await completionProvider({ text, start, kind: "script" })();
  assert.equal(items.length, 1);
  assert.equal(items[0].insertText, '"off"');
  assert.equal(items[0].range.start, start + text.length - 1);
});

test("direct and renamed script calls use unsaved nested target settings", async () => {
  const data = {
    async scripts() {
      return {
        action: (id: string) =>
          id === "script.lamp" ? "script.original" : undefined,
      };
    },
    async actions() {
      return {
        services: {
          script: {
            original: {
              fields: {
                lamps: {
                  selector: { target: { entity: { domain: "light" } } },
                },
              },
            },
          },
        },
        draftScripts: new Set(["script.original"]),
      };
    },
    async entities() {
      return [
        { id: "light.hall", state: "on" },
        { id: "switch.porch", state: "off" },
      ];
    },
    async targets() {
      return undefined;
    },
  } as unknown as CompletionSource["data"];
  for (const body of [
    "script.original\n    data:\n      lamps:\n        entity_id: light.",
    "script.turn_on\n    target: {entity_id: script.lamp}\n    data:\n      variables:\n        lamps:\n          entity_id: light.",
  ]) {
    const text = "actions:\n  - action: " + body;
    const items = await completionProvider({
      text,
      start: 24,
      kind: "automation",
      data,
    })();
    assert.equal(items.length, 1);
    assert.equal(items[0].insertText, "light.hall");
    assert.match(items[0].detail, /Unsaved script/);
    assert.equal(items[0].range.start, 24 + text.length - 6);
  }
});

test("script selector choices are discarded if the linked section changes during lookup", async () => {
  for (const stage of ["catalog", "registry"]) {
    let current = true;
    const text =
      "sequence:\n  - action: script.original\n    data:\n      lamps:\n        - light.";
    const data = {
      async actions() {
        if (stage === "catalog") current = false;
        return {
          services: {
            script: {
              original: {
                fields: { lamps: { selector: { entity: { multiple: true } } } },
              },
            },
          },
        };
      },
      async entities() {
        return [{ id: "light.hall", state: "on" }];
      },
      async targets() {
        current = false;
        return undefined;
      },
    } as unknown as CompletionSource["data"];
    languages.completion = undefined;
    registerActionCompletion(
      () => undefined,
      async () => ({
        text,
        start: 0,
        kind: "script",
        data,
        current: () => current,
      }),
    );
    const items = await languages.completion.provideCompletionItems(
      { positionAt: (i: number) => i, offsetAt: (i: number) => i },
      text.length,
      {},
    );
    assert.equal(current, false);
    assert.equal(items, undefined);
  }
});

test("offline calls complete input keys and selector values without duplicating local script names", async () => {
  const start = 75;
  const root = "actions:\n  - action: script.";
  const base = root + "welcome\n    data:\n      ";
  const readScript = async (action: string) =>
    action === "script.welcome"
      ? {
          first: {},
          roomName: {
            name: "Greeting location",
            description: "Pick a room.",
            required: true,
            selector: { select: { options: ["on", "porch"] } },
          },
          enabled: { selector: { boolean: {} } },
        }
      : undefined;
  const complete = (text: string) =>
    completionProvider({
      text,
      start,
      kind: "automation",
      readScript,
    })();
  assert.equal(
    await complete("actions:\n  - action: input_number.set"),
    undefined,
  );
  assert.equal(await complete(root + "we"), undefined);
  const fields = await complete(base + "first: yes\n      roo");
  assert.deepEqual(fields.map((f: { label: string }) => f.label).sort(), [
    "enabled",
    "roomName",
  ]);
  const field = fields.find((f: { label: string }) => f.label === "roomName");
  assert.equal(field.insertText, "roomName: ");
  assert.match(field.detail, /Required/);
  const choices = await complete(base + "roomName: o");
  assert.equal(choices[0].insertText, '"on"');
  assert.equal(choices[0].range.start, start + base.length + 10);
  const hover = await languages.hover.provideHover(
    { positionAt: (i: number) => i, offsetAt: (i: number) => i },
    start + base.length + 1,
    {},
  );
  assert.match(hover.contents.value, /Pick a room/);
  assert.match(hover.contents.value, /Local script/);
  assert.equal(hover.range.start, start + base.length);
  assert.equal(hover.range.end, start + base.length + 8);
  assert.deepEqual(
    (await complete(base + "enabled: ")).map(
      (item: { insertText: string }) => item.insertText,
    ),
    ["true", "false"],
  );
});

test("offline calls never infer script identity from a launch target or prose", async () => {
  let reads = 0;
  for (const text of [
    "sequence:\n  - action: script.turn_on\n    target: {entity_id: script.welcome}\n    data:\n      variables:\n        room: ",
    "sequence:\n  - variables:\n      action: script.welcome\n      data:\n        ro",
  ]) {
    await completionProvider({
      text,
      start: 0,
      kind: "script",
      readScript: async () => {
        reads++;
        return {};
      },
    })();
  }
  assert.equal(reads, 0);
});

test("permission loss suppresses a valid service list already queued for completion", async () => {
  const { connectEditor } = await import("../../../src/protocol/client.ts");
  const { homeData } = await import("../../../src/editor/home/home-data.ts");
  const sent = new Map<string, number>();
  const socket = {
    send(raw: string) {
      const { type, id } = JSON.parse(raw);
      sent.set(type, id);
    },
    close() {},
  } as unknown as WebSocket;
  function receive(message: object) {
    socket.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(message) }),
    );
  }
  const contract = {
    protocol_min: 1,
    protocol_max: 1,
    homeassistant_min: "2026.12.1",
  };
  const { Session } = await import("../../../src/connection/session.ts");
  const session = new Session(() => {});
  const ready = session.switchTo(async (closed) => ({
    home: "https://example.test",
    address: "https://example.test" as Address,
    name: "Test",
    client: await connectEditor(socket, "test", {
      version: "1.0.0",
      contract,
      closed,
    }),
  }));
  receive({ type: "auth_required" });
  receive({ type: "auth_ok", ha_version: contract.homeassistant_min });
  receive({
    type: "result",
    id: 1,
    success: true,
    result: {
      ...contract,
      version: "1.0.0",
      protocol: 1,
      reason: null,
      capabilities: ["editor.ownership"],
    },
  });
  const remote = await ready;
  const { client } = remote;
  const data = homeData(client);
  const complete = completionProvider(
    {
      text: "sequence:\n  - action: light.",
      start: 0,
      kind: "script",
      data,
    },
    () => session.current === remote,
  );
  const pending = complete();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(sent.has("get_services"));
  const denied = client.request("spook/editor/ownership");
  // Deliver both frames before the completion provider resumes.
  receive({
    type: "result",
    id: sent.get("get_services"),
    success: true,
    result: { light: { turn_on: {} } },
  });
  receive({
    type: "result",
    id: sent.get("spook/editor/ownership"),
    success: false,
    error: { code: "unauthorized", message: "Denied" },
  });
  await assert.rejects(denied, { code: "unauthorized" });
  assert.equal(session.current, undefined);
  assert.equal((await data.actions()).actions[0].id, "light.turn_on");
  assert.equal(await pending, undefined);
});

test("dashboard suggestions distinguish Ceiling lights by ID and inherited or overridden room", async () => {
  const { targetRegistry } =
    await import("../../../src/editor/targets/target-registry.ts");
  const registry = targetRegistry({
    entities: [
      { id: "light.one", device_id: "lamp" },
      { id: "light.two", device_id: "lamp", area_id: "work" },
    ],
    devices: [{ id: "lamp", name: "Dimmer", area_id: "hall" }],
    areas: [
      { id: "hall", name: "Hall", floor_id: "ground" },
      { id: "work", name: "Office" },
    ],
    floors: [{ id: "ground", name: "Ground floor" }],
  });
  const data = {
    async targets() {
      return registry;
    },
    async entities() {
      return [
        { id: "light.one", name: "Ceiling", state: "off" },
        { id: "light.two", name: "Ceiling", state: "on" },
        { id: "sensor.temp", state: "19", unit: "°C" },
      ];
    },
  } as unknown as CompletionSource["data"];
  const items = await completionProvider({
    text: "views:\n  - cards:\n      - type: entities\n        entities:\n          - ",
    start: 0,
    kind: "dashboard",
    data,
  })();
  const [first, second, temp] = items.slice(-3);
  assert.deepEqual(first.label, {
    label: "light.one",
    description: "Hall · Ceiling · Ground floor",
  });
  assert.deepEqual(second.label, {
    label: "light.two",
    description: "Office · Ceiling",
  });
  assert.equal(first.insertText, "light.one");
  assert.match(second.filterText, /Office/);
  assert.equal(first.documentation, undefined);
  const card = (item: unknown) =>
    languages.completion.resolveCompletionItem(item).documentation.value;
  assert.match(
    card(first),
    /Ceiling.*off.*Device.*Dimmer.*Area.*Hall.*Floor.*Ground floor/s,
  );
  assert.doesNotMatch(card(second), /Ground floor|Hall/);
  assert.match(card(temp), /19 °C/);
});

test("script hover shares the template tree with action lookup and numeric ranges", async () => {
  const text = `sequence:
  - action: light.turn_on
    data:
      transition: "{{ delay }}"
      brightness: 250`;
  const start = 10;
  completionProvider({
    text,
    start,
    kind: "script",
    data: {} as CompletionSource["data"],
  });
  const ranges: string[] = [];
  const doc = {
    positionAt: (i: number) => i,
    offsetAt: (i: number) => i,
    getText(range: { start: number; end: number }) {
      const value = text.slice(range.start - start, range.end - start);
      ranges.push(value);
      return value;
    },
  };
  const before = counter.parses;
  await languages.hover.provideHover(doc, start + text.length - 1, {});
  assert.deepEqual(ranges, ["250"]);
  assert.equal(counter.parses - before, 1);
});

test("a step of a script is not looked up among its inputs", async () => {
  const text = `fields:
  room:
    selector:
      text:
sequence:
  - action: script.lamp
  - li`;
  const complete = completionProvider({
    text,
    start: 10,
    kind: "script",
    data: {
      structure: async () => undefined,
    } as unknown as CompletionSource["data"],
  });
  const before = counter.parses;
  await complete();
  assert.equal(counter.parses - before, 4);
});

test("a hover in a dashboard reads the tree that is there already", async () => {
  const text = `views:
  - cards:
      - type: tile
        name: "{{ lamp }}"
        entity: light.lamp`;
  completionProvider({ text, start: 0, kind: "dashboard" });
  const doc = {
    version: 1,
    positionAt: (i: number) => i,
    offsetAt: (i: number) => i,
    getText: () => text,
  };
  const before = counter.parses;
  const hover = await languages.hover.provideHover(
    doc,
    text.indexOf("name") + 1,
    {},
  );
  assert.ok(hover);
  await languages.hover.provideHover(doc, text.indexOf("entity") + 1, {});
  assert.equal(counter.parses - before, 1);
});
