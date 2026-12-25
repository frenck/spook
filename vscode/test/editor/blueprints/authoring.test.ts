import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { CancellationToken, Position, TextDocument } from "vscode";
import type { InstalledBlueprint } from "../../../src/editor/blueprints/catalog.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";

// Just enough of VS Code to run the real providers. Positions are offsets.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const providers = {};
  export const CompletionItemKind = { File: 16, Folder: 18, Field: 4, EnumMember: 19, Reference: 17 };
  export class SnippetString {
    value = "";
    appendText(text) {this.value += text; return this}
    appendTabstop(index) {this.value += "$"+index; return this}
  }
  export class CompletionItem { constructor(label, kind) { this.label = label; this.kind = kind; } }
  export class Range { constructor(start, end) { this.start = start; this.end = end; } }
  export class Hover { constructor(contents, range) { this.contents = contents; this.range = range; } }
  export class MarkdownString {
    constructor(value = "") { this.value = value; }
    appendMarkdown(value) { this.value += value; return this; }
    appendText(value) { this.value += value; return this; }
  }
  export const Disposable = { from: (...items) => ({ dispose: () => items.forEach((i) => i.dispose()) }) };
  export const languages = {
    registerCompletionItemProvider(selector, provider, ...triggers) {
      providers.completion = { selector, provider, triggers };
      return { dispose() { delete providers.completion; } };
    },
    registerHoverProvider(selector, provider) {
      providers.hover = { selector, provider };
      return { dispose() { delete providers.hover; } };
    },
  };
`);
const vscode = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const {
  blueprintSuggestions,
  registerBlueprintAuthoring,
  localPathCompletions,
} = await import("../../../src/editor/blueprints/authoring.ts");
const { blueprintHover } =
  await import("../../../src/editor/blueprints/cards.ts");
const { blueprintIndex } =
  await import("../../../src/editor/blueprints/catalog.ts");
const { managedInputTarget } =
  await import("../../../src/editor/blueprints/input-target.ts");
const { blueprintPosition } =
  await import("../../../src/editor/blueprints/position.ts");
const { valueCompletions } =
  await import("../../../src/editor/blueprints/value-suggestions.ts");
hooks.deregister();

const motion: InstalledBlueprint = {
  path: "homeassistant/motion_light.yaml",
  name: "Motion-activated Light",
  description: "Turn on a light when motion is detected.",
  inputs: [
    {
      id: "motion_entity",
      name: "Motion Sensor",
      required: true,
      selector: {
        entity: {
          filter: [{ domain: "binary_sensor", device_class: "motion" }],
        },
      },
    },
    {
      id: "light_target",
      name: "Light",
      required: true,
      selector: { target: { entity: { domain: "light" } } },
    },
    {
      id: "no_motion_wait",
      name: "Wait time",
      required: false,
      default: 120,
      section: "Timing",
      selector: { number: { min: 0, max: 3600 } },
    },
    {
      id: "mode",
      name: "Mode",
      required: false,
      default: "on",
      selector: {
        select: {
          options: ["on", "off", { value: "auto", label: "Automatic" }],
        },
      },
    },
    {
      id: "enabled",
      name: "Enabled",
      required: false,
      selector: { boolean: {} },
    },
  ],
};
const notify: InstalledBlueprint = {
  path: "frenck/notify.yaml",
  name: "Notify",
  inputs: [],
};
const index = blueprintIndex([motion, notify]);

const entities = [
  {
    id: "binary_sensor.hallway",
    state: "off",
    name: "Hallway",
    deviceClass: "motion",
  },
  { id: "binary_sensor.door", state: "off", deviceClass: "door" },
  { id: "light.hallway", state: "on" },
] as Entity[];

// The bar marks the cursor.
function at(source: string) {
  const offset = source.indexOf("|");
  return { text: source.replace("|", ""), offset };
}

function position(source: string) {
  const { text, offset } = at(source);
  return blueprintPosition(text, offset);
}

function labels(source: string) {
  const hit = position(source);
  return (
    hit && blueprintSuggestions(hit, index, entities).map((item) => item.label)
  );
}

const header =
  "alias: Hallway\nuse_blueprint:\n  path: homeassistant/motion_light.yaml\n";

test("the path completes from installed blueprints, quoted or plain", () => {
  assert.deepEqual(labels("use_blueprint:\n  path: |\n"), [
    motion.path,
    notify.path,
    "homeassistant/",
    "frenck/",
  ]);
  const quoted = position('use_blueprint:\n  path: "home|"\n');
  assert.equal(quoted?.kind, "path");
  const { text } = at('use_blueprint:\n  path: "home|"\n');
  assert.equal(text.slice(quoted!.start, quoted!.end), '"home"');
  const [first] = blueprintSuggestions(quoted!, index);
  assert.equal(first.insertText, '"' + motion.path + '"');
  assert.equal(first.detail, motion.name);
});

test("only the use_blueprint of the document root completes", () => {
  assert.equal(
    position("variables:\n  use_blueprint:\n    path: |\n"),
    undefined,
  );
  assert.equal(
    position(
      "actions:\n  - action: x.y\n    data:\n      use_blueprint:\n        path: |\n",
    ),
    undefined,
  );
  assert.equal(position("use_blueprint:\n  path: |trailing\n"), undefined);
  assert.equal(position("use_blueprint:\n  path: '|\"\n"), undefined);
});

test("input keys complete with what is still missing, required first", () => {
  const hit = position(
    header + "  input:\n    motion_entity: binary_sensor.hallway\n    |\n",
  );
  assert.equal(hit?.kind, "input");
  const items = blueprintSuggestions(hit!, index);
  assert.deepEqual(
    items.map((item) => item.label),
    ["light_target", "no_motion_wait", "mode", "enabled"],
  );
  assert.equal(items[0].insertText, "light_target: ");
  assert.equal(items[0].sortText, "0light_target");
  assert.equal(items[1].sortText, "1no_motion_wait");
  assert.deepEqual(items[1].card?.lines, [
    "Wait time · no_motion_wait",
    "number · Timing · Optional",
    "Default: 120",
  ]);
});

test("optional inputs expand empty draft maps without losing comments or line endings", () => {
  for (const cursor of ["| {}", " {|}", " {}|"]) {
    for (const newline of ["\n", "\r\n"]) {
      const prefix = header.replaceAll("\n", newline);
      const source =
        prefix +
        "  input:" +
        cursor +
        " # defaults" +
        newline +
        "mode: single" +
        newline;
      const hit = position(source)!;
      const option = blueprintSuggestions(hit, index).find(
        (item) => item.label === "no_motion_wait",
      )!;
      const { text } = at(source);
      assert.equal(
        text.slice(0, hit.start) + option.insertText + text.slice(hit.end),
        prefix +
          "  input: # defaults" +
          newline +
          "    no_motion_wait: " +
          newline +
          "mode: single" +
          newline,
      );
    }
  }
  assert.equal(position(header + "  input: {} # |note"), undefined);
  assert.equal(position(header + "  input: {mode: |slow}"), undefined);
  assert.equal(position(header + "  input:\n    input: {|}"), undefined);
  assert.equal(position(header + "  input: &inputs {|}"), undefined);
});

test("input keys need an input mapping of a known blueprint", () => {
  assert.equal(position(header + "  |\n"), undefined);
  assert.equal(
    position("use_blueprint:\n  path: ../escape.yaml\n  input:\n    |\n"),
    undefined,
  );
  const unknown = position(
    "use_blueprint:\n  path: frenck/gone.yaml\n  input:\n    |\n",
  );
  assert.equal(unknown?.kind, "input");
  assert.deepEqual(blueprintSuggestions(unknown!, index), []);
  // Broken YAML elsewhere makes the document ambiguous.
  assert.equal(position(header + "  input:\n    |\nalias: [\n"), undefined);
});

test("values complete from select options, booleans and entities", () => {
  assert.deepEqual(labels(header + "  input:\n    mode: |\n"), [
    "on",
    "off",
    "Automatic",
  ]);
  const mode = position(header + "  input:\n    mode: |\n")!;
  assert.deepEqual(
    blueprintSuggestions(mode, index).map((item) => [
      item.insertText,
      item.detail,
    ]),
    [
      ['"on"', undefined],
      ['"off"', undefined],
      ["auto", "auto"],
    ],
  );
  const quoted = position(header + "  input:\n    mode: 'o|'\n")!;
  assert.equal(blueprintSuggestions(quoted, index)[0].insertText, "'on'");
  assert.deepEqual(labels(header + "  input:\n    enabled: |\n"), [
    "true",
    "false",
  ]);
  assert.deepEqual(labels(header + "  input:\n    'motion_entity': bin|\n"), [
    "binary_sensor.hallway",
  ]);
  // A target selector takes a mapping, not an entity ID.
  assert.deepEqual(labels(header + "  input:\n    light_target: |\n"), [
    "entity_id",
    "device_id",
    "area_id",
    "floor_id",
    "label_id",
  ]);
  assert.deepEqual(labels(header + "  input:\n    no_motion_wait: |\n"), []);
});

test("an input named path completes as a value, not a blueprint path", () => {
  const named = blueprintIndex([
    {
      path: "frenck/route.yaml",
      name: "Route",
      inputs: [
        {
          id: "path",
          name: "Path",
          required: true,
          selector: { select: { options: ["north"] } },
        },
      ],
    },
  ]);
  const hit = position(
    "use_blueprint:\n  path: frenck/route.yaml\n  input:\n    path: |\n",
  );
  assert.equal(hit?.kind, "value");
  assert.deepEqual(
    blueprintSuggestions(hit!, named).map((item) => item.label),
    ["north"],
  );
});

test("values outside the input mapping do not complete", () => {
  assert.equal(position(header + "  input:\n    mode: [|\n"), undefined);
  assert.equal(position(header + "mode: |\n"), undefined);
  assert.equal(
    position(header + "  input:\n    nested:\n      mode: |\n"),
    undefined,
  );
});

test("a path listed twice is ambiguous and left out", () => {
  const twice = blueprintIndex([motion, { ...motion, name: "Other" }, notify]);
  assert.deepEqual([...twice.keys()], [notify.path]);
});

test("hover explains the blueprint and its inputs", () => {
  const text =
    header +
    "  input:\n    motion_entity: binary_sensor.hallway\n    unknown: 1\n";
  const path = blueprintHover(text, text.indexOf("motion_light"), index);
  assert.equal(text.slice(path!.start, path!.end), motion.path);
  assert.deepEqual(path!.card.lines, [
    motion.name,
    motion.path,
    "5 inputs, 2 required",
    motion.description,
  ]);
  const input = blueprintHover(text, text.indexOf("motion_entity") + 2, index);
  assert.equal(text.slice(input!.start, input!.end), "motion_entity");
  assert.deepEqual(input!.card.lines, [
    "Motion Sensor · motion_entity",
    "entity · Required",
  ]);
  assert.equal(blueprintHover(text, text.indexOf("unknown"), index), undefined);
  assert.equal(blueprintHover(text, text.indexOf("Hallway"), index), undefined);
  const gone = "use_blueprint:\n  path: frenck/gone.yaml\n";
  assert.deepEqual(
    blueprintHover(gone, gone.indexOf("gone"), index)?.card.lines,
    ["frenck/gone.yaml", "Not installed in this Home Assistant."],
  );
  assert.equal(
    blueprintHover(text + "alias: [\n", text.indexOf("motion_light"), index),
    undefined,
  );
});

// Run the registered providers against a fake document and home.
function harness(
  source: string,
  options: {
    kind?: string;
    scheme?: string;
    renderTarget?: Parameters<typeof registerBlueprintAuthoring>[1];
  } = {},
) {
  const { text, offset } = at(source);
  let current = true;
  let cancelled = false;
  const requests: string[] = [];
  const doc = {
    uri: { scheme: options.scheme ?? "spook" },
    getText: (range?: { start: number; end: number }) =>
      range ? text.slice(range.start, range.end) : text,
    getWordRangeAtPosition(position: number, pattern: RegExp) {
      for (const match of text.matchAll(new RegExp(pattern.source, "gu"))) {
        const start = match.index;
        const end = start + match[0].length;
        if (start <= position && position < end)
          return new vscode.Range(start, end);
      }
    },
    offsetAt: (value: number) => value,
    positionAt: (value: number) => value,
  } as unknown as TextDocument;
  const data = {
    async blueprints(kind: string) {
      requests.push("blueprints:" + kind);
      return [motion, notify];
    },
    async targets() {
      requests.push("targets");
      return targetRegistry({});
    },
    async entities() {
      requests.push("entities");
      return entities;
    },
  };
  const resolved = {
    text,
    start: 0,
    kind: options.kind ?? "automation",
    data,
    current: () => current,
  } as unknown as CompletionSource;
  const disposable = registerBlueprintAuthoring(
    async () => resolved,
    options.renderTarget,
  );
  const token = {
    get isCancellationRequested() {
      return cancelled;
    },
  } as CancellationToken;
  return {
    offset,
    requests,
    disposable,
    data,
    stale: () => (current = false),
    cancel: () => (cancelled = true),
    target: () =>
      managedInputTarget(
        doc,
        offset as unknown as Position,
        resolved,
        () => !cancelled,
      ),
    complete: () =>
      vscode.providers.completion.provider.provideCompletionItems(
        doc,
        offset,
        token,
      ),
    hover: () =>
      vscode.providers.hover.provider.provideHover(doc, offset, token),
  };
}

test("the providers complete and hover only managed spook documents", async () => {
  const run = harness(header + "  input:\n    motion_entity: |\n");
  assert.deepEqual(vscode.providers.completion.selector, { scheme: "spook" });
  assert.deepEqual(vscode.providers.completion.triggers, [" ", "/", '"', "'"]);
  const items = await run.complete();
  assert.deepEqual(
    items.map((item: { label: string }) => item.label),
    ["binary_sensor.hallway"],
  );
  assert.deepEqual(
    { ...items[0].range },
    { start: run.offset, end: run.offset },
  );
  assert.deepEqual(run.requests, [
    "blueprints:automation",
    "entities",
    "targets",
  ]);
  run.disposable.dispose();
  assert.equal(vscode.providers.completion, undefined);
  assert.equal(vscode.providers.hover, undefined);

  const script = harness("use_blueprint:\n  path: |\n", { kind: "script" });
  assert.equal((await script.complete()).length, 4);
  assert.deepEqual(script.requests, ["blueprints:script"]);
  script.disposable.dispose();

  for (const options of [{ kind: "dashboard" }, { scheme: "file" }]) {
    const other = harness("use_blueprint:\n  path: |\n", options);
    assert.equal(await other.complete(), undefined);
    assert.equal(await other.hover(), undefined);
    assert.deepEqual(other.requests, []);
    other.disposable.dispose();
  }
});

test("results for an edited or cancelled request are dropped", async () => {
  const edited = harness("use_blueprint:\n  path: home|\n");
  const blueprints = edited.data.blueprints;
  edited.data.blueprints = async (kind: string) => {
    const result = await blueprints(kind);
    edited.stale();
    return result;
  };
  assert.equal(await edited.complete(), undefined);
  assert.equal(await edited.hover(), undefined);
  edited.disposable.dispose();

  const cancelled = harness(header + "  input:\n    motion_entity: |\n");
  cancelled.data.entities = async () => {
    cancelled.cancel();
    return entities;
  };
  assert.equal(await cancelled.complete(), undefined);
  cancelled.disposable.dispose();

  const failing = harness("use_blueprint:\n  path: |\n");
  failing.data.blueprints = async () => {
    throw new Error("offline");
  };
  assert.equal(await failing.complete(), undefined);
  assert.equal(await failing.hover(), undefined);
  failing.disposable.dispose();
});

test("hover through the provider covers the path in the document", async () => {
  const source = "use_blueprint:\n  path: frenck/no|tify.yaml\n";
  const start = source.indexOf("frenck");
  const run = harness(source);
  const hover = await run.hover();
  assert.match(
    hover.contents.value,
    /\*\*Blueprint\*\*\n\nNotify\n\nfrenck\/notify\.yaml\n\n0 inputs/,
  );
  assert.deepEqual(
    { ...hover.range },
    { start, end: start + "frenck/notify.yaml".length },
  );
  run.disposable.dispose();
});

test("entity completions honor integration filters, exclusions and disabled registry entries", async () => {
  const run = harness(header + "  input:\n    motion_entity: |\n");
  const input = {
    ...motion.inputs[0],
    selector: {
      entity: {
        filter: [
          { domain: "binary_sensor", integration: "hue" },
          { domain: "light", integration: "demo" },
        ],
        exclude_entities: ["binary_sensor.door"],
      },
    },
  };
  run.data.blueprints = async () => [{ ...motion, inputs: [input] }];
  run.data.entities = async () => [
    ...entities,
    { id: "light.disabled", state: "off" },
  ];
  run.data.targets = async () =>
    targetRegistry({
      entities: [
        { id: "binary_sensor.hallway", integrations: ["hue"] },
        { id: "binary_sensor.door", integrations: ["hue"] },
        { id: "light.hallway", integrations: ["hue"] },
        { id: "light.disabled", integrations: ["demo"], disabled: true },
      ],
    });
  const items = await run.complete();
  assert.deepEqual(
    items.map((item: { label: string }) => item.label),
    ["binary_sensor.hallway"],
  );
  run.disposable.dispose();
});

const lists: InstalledBlueprint = {
  path: "frenck/lists.yaml",
  name: "Lists",
  inputs: [
    {
      id: "lights",
      name: "Lights",
      required: true,
      selector: { entity: { multiple: true, domain: "light" } },
    },
    {
      id: "sensor",
      name: "Sensor",
      required: true,
      selector: { entity: { domain: "binary_sensor" } },
    },
    {
      id: "rooms",
      name: "Rooms",
      required: false,
      selector: { target: { entity: { domain: "light" } } },
    },
    {
      id: "days",
      name: "Days",
      required: false,
      selector: {
        select: {
          multiple: true,
          options: ["mon", { value: "tue", label: "Tuesday" }, "on"],
        },
      },
    },
  ],
};
const listIndex = blueprintIndex([lists]);
const listHeader = "use_blueprint:\n  path: frenck/lists.yaml\n  input:\n";
const registry = targetRegistry({
  entities: [
    { id: "light.hallway", area_id: "hall", name: "Hallway light" },
    { id: "light.kitchen", area_id: "kitchen", disabled: true },
    { id: "binary_sensor.hallway", area_id: "hall" },
  ],
  devices: [{ id: "abc123", name: "Hue bridge", integrations: ["hue"] }],
  areas: [
    { id: "hall", name: "Hall" },
    { id: "garage", name: "Garage" },
  ],
});
const homeEntities = [
  ...entities,
  { id: "light.kitchen", state: "off" },
  { id: "light.porch", state: "off", name: "Porch" },
] as Entity[];

function listItems(source: string) {
  const { text, offset } = at(source);
  const hit = blueprintPosition(text, offset);
  return {
    text,
    hit,
    items: hit
      ? blueprintSuggestions(hit, listIndex, homeEntities, registry)
      : undefined,
  };
}

function listLabels(source: string) {
  return listItems(source).items?.map((item) => item.label);
}

test("a multiple entity input completes list items, without what is listed", () => {
  assert.deepEqual(
    listLabels(listHeader + "    lights:\n      - light.hallway\n      - |\n"),
    ["light.porch"],
  );
  const { hit, items } = listItems(listHeader + "    lights:\n      - '|'\n");
  assert.equal(hit?.kind, "value");
  assert.equal(items?.[0].insertText, "'light.hallway'");
  // Items at the indent of their key are a list just the same.
  assert.deepEqual(listLabels(listHeader + "    lights:\n    - |\n"), [
    "light.hallway",
    "light.porch",
  ]);
  // A single entity takes no list.
  assert.deepEqual(listLabels(listHeader + "    sensor:\n      - |\n"), []);
});

test("a blank multiple value starts a block list on the next line", () => {
  const { text, hit, items } = listItems(listHeader + "    lights: |\n");
  assert.deepEqual(
    items?.map((item) => [item.label, item.insertText, item.filterText]),
    [
      [
        "light.hallway",
        "\n      - light.hallway",
        "light.hallway Hallway light hall Hall",
      ],
      ["light.porch", "\n      - light.porch", "light.porch Porch"],
    ],
  );
  // Replace from the colon, so no trailing space stays behind.
  assert.equal(text.slice(items![0].start, hit!.end), " ");
  // Quoted is a scalar, which a list cannot be.
  assert.deepEqual(listLabels(listHeader + '    lights: "|"\n'), []);
  // A single entity value stays a plain scalar.
  const single = listItems(listHeader + "    sensor: |\n").items;
  assert.deepEqual(
    single?.map((item) => [item.insertText, item.start]),
    [
      ["binary_sensor.hallway", undefined],
      ["binary_sensor.door", undefined],
    ],
  );
});

test("a multiple select completes list items from its options", () => {
  const first = listItems(listHeader + "    days: |\n").items![1];
  assert.equal(first.label, "Tuesday");
  assert.equal(first.detail, "tue");
  assert.equal(first.filterText, "tue Tuesday");
  assert.deepEqual(
    listLabels(listHeader + "    days:\n      - tue\n      - |\n"),
    ["mon", "on"],
  );
  assert.deepEqual(
    listItems(listHeader + "    days:\n      - mon\n      - |\n").items?.map(
      (item) => item.insertText,
    ),
    ["tue", '"on"'],
  );
  assert.deepEqual(
    listItems(listHeader + "    days: |\n").items?.map(
      (item) => item.insertText,
    ),
    ["\n      - mon", "\n      - tue", '\n      - "on"'],
  );
});

test("a target input completes its fields and their IDs from the home", () => {
  const blank = listItems(listHeader + "    rooms: |\n");
  assert.equal(blank.items?.[0].insertText, "\n      entity_id: ");
  assert.equal(blank.text.slice(blank.items![0].start, blank.hit!.end), " ");
  assert.deepEqual(listLabels(listHeader + "    rooms:\n      |\n"), [
    "entity_id",
    "device_id",
    "area_id",
    "floor_id",
    "label_id",
  ]);
  const key = listItems(
    listHeader + "    rooms:\n      area_id: hall\n      |\n",
  );
  assert.equal(key.hit?.kind, "field");
  assert.deepEqual(
    key.items?.map((item) => [item.label, item.insertText]),
    [
      ["entity_id", "entity_id: "],
      ["device_id", "device_id: "],
      ["floor_id", "floor_id: "],
      ["label_id", "label_id: "],
    ],
  );
  // Entities follow the entity filter of the target, without disabled ones.
  assert.deepEqual(
    listLabels(listHeader + "    rooms:\n      entity_id: |\n"),
    ["light.hallway", "light.porch"],
  );
  assert.deepEqual(
    listLabels(
      listHeader +
        "    rooms:\n      entity_id:\n        - light.porch\n        - |\n",
    ),
    ["light.hallway"],
  );
  // Areas with no light of their own are left out, but unknown ones stay.
  const areas = listItems(listHeader + "    rooms:\n      area_id: |\n").items;
  assert.deepEqual(
    areas?.map((item) => [item.label, item.detail]),
    [
      ["garage", "Garage"],
      ["hall", "Hall"],
    ],
  );
  assert.deepEqual(
    listLabels(listHeader + "    rooms:\n      device_id: |\n"),
    ["abc123"],
  );
});

test("nested values outside a target or a list do not complete", () => {
  assert.deepEqual(listLabels(listHeader + "    sensor:\n      |\n"), []);
  assert.deepEqual(
    listLabels(listHeader + "    lights:\n      entity_id: |\n"),
    [],
  );
  assert.equal(
    listItems(listHeader + "    rooms:\n      entity_id: [|\n").hit,
    undefined,
  );
  assert.equal(
    listItems(listHeader + "    rooms:\n      other:\n        - |\n").hit,
    undefined,
  );
  assert.equal(listItems("variables:\n  lights:\n    - |\n").hit, undefined);
});

test("the provider replaces from the colon and keeps the indent of a list", async () => {
  const source = header + "  input:\n    light_target: |\n";
  const run = harness(source);
  const items = await run.complete();
  const colon = source.indexOf("light_target:") + "light_target:".length;
  assert.deepEqual({ ...items[0].range }, { start: colon, end: run.offset });
  assert.equal(items[0].insertText, "\n      entity_id: ");
  assert.equal(items[0].filterText, "entity_id");
  assert.equal(items[0].keepWhitespace, true);
  // Field names need nothing from the home.
  assert.deepEqual(run.requests, ["blueprints:automation"]);
  run.disposable.dispose();

  const values = harness(
    header + "  input:\n    light_target:\n      entity_id: |\n",
  );
  assert.deepEqual(
    (await values.complete()).map((item: { label: string }) => item.label),
    ["light.hallway"],
  );
  assert.deepEqual(values.requests, [
    "blueprints:automation",
    "entities",
    "targets",
  ]);
  values.disposable.dispose();
});

test("linked inputs complete offline with section-relative ranges and YAML-safe values", async () => {
  const base = 42;
  const doc = {
    positionAt: (offset: number) => offset,
  } as unknown as TextDocument;
  async function complete(id: string, value: string) {
    const hit = position(header + "  input:\n    " + id + ":" + value + "\n")!;
    const input = motion.inputs.find((item) => item.id === id)!;
    return valueCompletions(doc, hit, input, undefined, () => true, base);
  }
  assert.deepEqual(
    (await complete("enabled", " |"))?.map((item) => item.insertText),
    ["true", "false"],
  );
  assert.deepEqual(
    (await complete("mode", " |"))?.map((item) => item.insertText),
    ['"on"', '"off"', "auto"],
  );
  assert.equal((await complete("mode", " 'o|'"))?.[0].insertText, "'on'");
  const labeled = (await complete("mode", " 'a|'"))![2];
  assert.equal(labeled.label, "Automatic");
  assert.equal(labeled.insertText, "'auto'");
  assert.equal(labeled.detail, "auto");
  assert.equal(labeled.filterText, "'auto' Automatic");
  const target = (await complete("light_target", " |"))![0];
  const colon = base + (header + "  input:\n    light_target:").length;
  assert.deepEqual({ ...target.range }, { start: colon, end: colon + 1 });
  assert.equal(target.insertText, "\n      entity_id: ");
  assert.equal(target.keepWhitespace, true);
  assert.equal(
    (await complete("light_target", "\n      ent|"))?.[0].insertText,
    "entity_id: ",
  );
  assert.equal(await complete("motion_entity", " |"), undefined);
  assert.equal(
    await complete("light_target", "\n      entity_id: |"),
    undefined,
  );
});

test("browse one folder at a time and retrigger inside a quoted path", async () => {
  const run = harness('use_blueprint:\r\n  path: "ho|" # keep\r\n');
  run.data.blueprints = async () => [
    motion,
    { ...motion, path: "homeassistant/sub/path.yaml" },
    notify,
  ];
  const items = await run.complete();
  const folders = items.filter((item: { kind: number }) => item.kind === 18);
  assert.deepEqual(
    folders.map((item: { label: string }) => item.label),
    ["homeassistant/", "frenck/"],
  );
  assert.equal(folders[0].command.command, "editor.action.triggerSuggest");
  assert.equal(folders[0].insertText.value, '"homeassistant/$0"');
  assert.equal(folders[0].filterText, '"homeassistant/"');
  assert.deepEqual(
    { ...folders[0].range },
    { start: run.offset - 3, end: run.offset + 1 },
  );
  run.disposable.dispose();

  const nested = harness("use_blueprint:\n  path: homeassistant/|\n");
  nested.data.blueprints = run.data.blueprints;
  const [file, deep, folder] = await nested.complete();
  assert.equal(file.label, "motion_light.yaml");
  assert.equal(file.detail, motion.name);
  assert.equal(file.insertText, motion.path);
  assert.equal(file.command.command, "spook.completeRequiredInputs");
  assert.equal(deep.label, "sub/path.yaml");
  assert.equal(folder.label, "sub/");
  assert.equal(folder.insertText, "homeassistant/sub/");
  assert.equal(folder.command.command, "editor.action.triggerSuggest");
  nested.disposable.dispose();
});

test("local path completions share quoted folder and file insertion", () => {
  const doc = {
    positionAt: (offset: number) => offset,
  } as unknown as TextDocument;
  const paths = ["Mamá's lights/porch.yaml", "Mamá's lights/kitchen.yaml"];
  const start = position("use_blueprint:\n  path: '|");
  assert.ok(start?.kind === "path");
  const folder = localPathCompletions(doc, start, paths, "script").at(-1)!;
  assert.equal(folder.kind, 18);
  assert.equal(folder.command?.command, "editor.action.triggerSuggest");
  assert.equal(
    (folder.insertText as { value: string }).value,
    "'Mamá''s lights/$0'",
  );
  const next = position("use_blueprint:\n  path: 'Mamá''s lights/p|' # note");
  assert.ok(next?.kind === "path");
  const [file] = localPathCompletions(doc, next, paths, "script");
  assert.equal(file.label, "porch.yaml");
  assert.equal(file.detail, "script blueprint");
  assert.equal(file.insertText, "'Mamá''s lights/porch.yaml'");
  assert.equal(file.command?.command, "spook.completeRequiredInputs");
});

test("complete standalone registry selectors without fetching entity states", async () => {
  for (const [selector, value, expected] of [
    [{ device: { filter: [{ integration: "hue" }] } }, "|", ["bridge"]],
    [{ area: {} }, "|", ['"on"']],
    [{ floor: null }, "'|'", ["'upstairs'"]],
    [
      { label: { multiple: true } },
      "|",
      ["\n      - garden", "\n      - porch"],
    ],
    [{ label: { multiple: true } }, "\n      - garden\n      - |", ["porch"]],
  ] as const) {
    const run = harness(header + "  input:\n    destination: " + value + "\n");
    run.data.blueprints = async () => [
      {
        ...motion,
        inputs: [
          { id: "destination", name: "Destination", required: true, selector },
        ],
      },
    ];
    run.data.targets = async () =>
      targetRegistry({
        devices: [
          { id: "bridge", integrations: ["hue"] },
          { id: "ignored", integrations: ["other"] },
          { id: "disabled", integrations: ["hue"], disabled: true },
        ],
        areas: [{ id: "on", name: "Office" }],
        floors: [{ id: "upstairs", name: "Upstairs" }],
        labels: [
          { id: "garden", name: "Garden" },
          { id: "porch", name: "Porch" },
        ],
      });
    try {
      const items = await run.complete();
      assert.deepEqual(
        items.map((item: { insertText: string }) => item.insertText),
        expected,
      );
      assert.ok(!run.requests.includes("entities"));
    } finally {
      run.disposable.dispose();
    }
  }
});

test("managed blueprint target hovers pass only the exact registry ID to the renderer", async () => {
  for (const [line, expected, identifier] of [
    [
      "motion_entity: binary_sensor.hall|way",
      "entity",
      "binary_sensor.hallway",
    ],
    ["light_target:\n      area_id: 'up|stairs' # keep", "area", "upstairs"],
  ] as const) {
    const source = header + "  input:\n    " + line;
    const calls: unknown[] = [];
    const run = harness(source, {
      async renderTarget(data, kind, id, range, current) {
        calls.push([data, kind, id, current()]);
        return new vscode.Hover("Target", range);
      },
    });
    const hover = await run.hover();
    const start = at(source).text.indexOf(identifier);
    assert.deepEqual(calls, [[run.data, expected, identifier, true]]);
    assert.equal(hover.contents, "Target");
    assert.deepEqual(
      { ...hover.range },
      { start, end: start + identifier.length },
    );
    run.disposable.dispose();
  }
});

test("managed blueprint hovers ignore text, comments and partial IDs", async () => {
  for (const line of [
    "message: binary_sensor.hall|way",
    "motion_entity: binary_sensor.door # binary_sensor.hall|way",
    "motion_entity: 'kitchen binary_sensor.hall|way'",
    "light_target:\n      area_id: 'up|stairs office'",
  ]) {
    const calls: string[] = [];
    const run = harness(header + "  input:\n    " + line, {
      async renderTarget(_data, _kind, id) {
        calls.push(id);
        return new vscode.Hover("Unexpected");
      },
    });
    run.data.blueprints = async () => [
      {
        ...motion,
        inputs: [
          ...motion.inputs,
          {
            id: "message",
            name: "Message",
            required: false,
            selector: { text: {} },
          },
        ],
      },
    ];
    assert.equal(await run.hover(), undefined, line);
    assert.deepEqual(calls, [], line);
    run.disposable.dispose();
  }
});

test("managed blueprint hover freshness follows edits and cancellation during rendering", async () => {
  for (const reason of ["stale", "cancel"] as const) {
    const checks: boolean[] = [];
    const run = harness(
      header + "  input:\n    motion_entity: binary_sensor.hall|way",
      {
        async renderTarget(_data, _kind, _id, _range, current) {
          checks.push(current());
          await Promise.resolve();
          run[reason]();
          checks.push(current());
          return undefined;
        },
      },
    );
    assert.equal(await run.hover(), undefined);
    assert.deepEqual(checks, [true, false]);
    run.disposable.dispose();
  }
});

test("F12 resolves exact managed selector IDs without rendering a hover", async () => {
  for (const [line, kind, id] of [
    [
      "motion_entity: 'binary_sensor.hall|way'",
      "entity",
      "binary_sensor.hallway",
    ],
    ["light_target:\n      area_id:\n        - up|stairs", "area", "upstairs"],
    ["light_target: {entity_id: [light.ha|ll]}", "entity", "light.hall"],
    ["destination: 'caf|é'", "label", "café"],
  ] as const) {
    const source = header + "  input:\n    " + line;
    const run = harness(source, { kind: "script" });
    run.data.blueprints = async () => [
      {
        ...motion,
        inputs: [
          ...motion.inputs,
          {
            id: "destination",
            name: "Destination",
            required: false,
            selector: { label: {} },
          },
        ],
      },
    ];
    const target = await run.target();
    assert.ok(target, line);
    assert.equal(target.kind, kind);
    assert.equal(target.id, id);
    const start = at(source).text.indexOf(id);
    assert.deepEqual({ ...target.range }, { start, end: start + id.length });
    assert.deepEqual(run.requests, []);
    run.disposable.dispose();
  }
});

test("F12 skips unrelated documents, stale catalogs and non-target inputs", async () => {
  for (const options of [{ scheme: "file" }, { kind: "dashboard" }]) {
    const run = harness(
      header + "  input:\n    motion_entity: binary_sensor.ha|ll",
      options,
    );
    assert.equal(await run.target(), undefined);
    assert.deepEqual(run.requests, []);
    run.disposable.dispose();
  }
  for (const reason of ["cancel", "stale"] as const) {
    const run = harness(
      header + "  input:\n    motion_entity: binary_sensor.ha|ll",
    );
    const result = run.target();
    run[reason]();
    assert.equal(await result, undefined);
    assert.deepEqual(run.requests, ["blueprints:automation"]);
    run.disposable.dispose();
  }
  for (const line of [
    "mode: binary_sensor.ha|ll",
    "motion_entity: 'binary_sensor.ha|ll extra'",
    "motion_entity: light.hall # binary_sensor.ha|ll",
    "motion_entity: 'binary_sensor.ha|ll",
  ]) {
    const run = harness(header + "  input:\n    " + line);
    assert.equal(await run.target(), undefined, line);
    run.disposable.dispose();
  }
});
