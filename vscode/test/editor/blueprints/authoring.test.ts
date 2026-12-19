import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { CancellationToken, TextDocument } from "vscode";
import type { InstalledBlueprint } from "../../../src/editor/blueprints/catalog.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";

// Just enough of VS Code to run the real providers. Positions are offsets.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const providers = {};
  export const CompletionItemKind = { File: 16, Field: 4, EnumMember: 19, Reference: 17 };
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
  blueprintHover,
  blueprintIndex,
  blueprintPosition,
  blueprintSuggestions,
  registerBlueprintAuthoring,
} = await import("../../../src/editor/blueprints/authoring.ts");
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
    "auto",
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
      ["auto", "Automatic"],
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
  assert.deepEqual(labels(header + "  input:\n    light_target: |\n"), []);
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
  options: { kind?: string; scheme?: string } = {},
) {
  const { text, offset } = at(source);
  let current = true;
  let cancelled = false;
  const requests: string[] = [];
  const doc = {
    uri: { scheme: options.scheme ?? "spook" },
    getText: () => text,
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
  const disposable = registerBlueprintAuthoring(async () => resolved);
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
  assert.deepEqual(vscode.providers.completion.triggers, [" ", "/"]);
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
  assert.equal((await script.complete()).length, 2);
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
