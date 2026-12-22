import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";
import { project } from "../../../../src/editor/configuration/project.ts";
import { instances } from "../../../../src/editor/configuration/blueprints/inputs.ts";
import {
  blueprintProblems,
  instanceReferences,
  requiredInputs,
  resolveBlueprint,
} from "../../../../src/editor/configuration/blueprints/usage.ts";

// A small VS Code host for the real local providers. Positions are offsets.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const CompletionItemKind={}, Disposable={}, FileType={}, FileSystemError={}, Diagnostic={}, DiagnosticSeverity={}, CodeActionKind={QuickFix:{}}, SnippetTextEdit={insert:(position,snippet)=>({position,snippet})};
export class SnippetString {
  constructor(value = "") { this.value=value }
  appendText(text){this.value+=text;return this}
  appendTabstop(){this.value+="<tab>";return this}
}
export const CodeActionTriggerKind={Invoke:1,Automatic:2};
export class CodeAction { constructor(title,kind){Object.assign(this,{title,kind})} }
export class WorkspaceEdit extends Map {
  insert(uri,position,newText,metadata){this.replace(uri,new Range(position,position),newText,metadata)}
  replace(uri,range,newText,metadata){this.set(uri,[...(this.get(uri)??[]),{range,newText,metadata}])}
}
export const ColorThemeKind={},window={},commands={},env={},languages = {}, workspace = {}, Uri = {joinPath: (_, ...parts) => parts.join("/")};
export class CompletionItem { constructor(label) {this.label=label} }
export class Position { constructor(line,character){Object.assign(this,{line,character})} }
export class Location { constructor(uri,range){Object.assign(this,{uri,range})} }
export class Range {
  constructor(start,end) {Object.assign(this,{start,end})}
  isEqual(other){return this.start===other.start && this.end===other.end}
}
export class MarkdownString {
  constructor(value){this.value=value}
  appendText(text){this.value+=text;return this}
  appendMarkdown(text){return this.appendText(text)}
}
export class Hover { constructor(contents, range){Object.assign(this,{contents,range})} }
`);
const { languages, workspace, Range, CodeActionTriggerKind } = await import(
  api
);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerBlueprints } =
  await import("../../../../src/editor/configuration/blueprints/editor.ts").finally(
    () => hooks.deregister(),
  );

const path = "homeassistant/inverted_binary_sensor.yaml";
const definition = "blueprints/template/" + path;
const model = `blueprint:
  name: Invert a binary sensor
  description: Show the opposite state of a sensor.
  domain: template
  input:
    reference_entity:
      name: Binary sensor to invert
      selector:
        entity:
          domain: binary_sensor
variables:
  reference_entity: !input reference_entity
`;
const body = `template:
  - use_blueprint:
      path: ${path}
      input:
        reference_entity: binary_sensor.front`;

async function fixture(
  merged: boolean,
  blueprintText = model,
  live?: Parameters<typeof registerBlueprints>[3],
  instance = body,
  included: Record<string, string> = {},
) {
  const file = "packages/entry.yaml";
  const text = merged ? "door:\n" + instance.replace(/^/gm, "  ") : instance;
  const config =
    "homeassistant:\n  packages: !include_dir_" +
    (merged ? "merge_named" : "named") +
    " packages";
  const files = new Map([
    ["configuration.yaml", config],
    [file, text],
    [definition, blueprintText],
    ...Object.entries(included),
  ]);
  const data = await project({
    async read(name) {
      return files.get(name)!;
    },
    async list(name) {
      const prefix = name ? name + "/" : "";
      return [...files.keys()]
        .filter((f) => f.startsWith(prefix))
        .map((f) => {
          const [name, child] = f.slice(prefix.length).split("/");
          return { name, directory: !!child };
        });
    },
  });
  const source = {
    data,
    path: file,
    folder: { uri: "root" },
    current: () => true,
  };
  function document(text: string, uri = file) {
    return {
      uri,
      getText: (range?: { start: number; end: number }) =>
        range ? text.slice(range.start, range.end) : text,
      getWordRangeAtPosition(offset: number, pattern: RegExp) {
        const words = new RegExp(pattern.source, "gu");
        for (const match of text.matchAll(words)) {
          const start = match.index;
          const end = start + match[0].length;
          if (start <= offset && offset < end) return { start, end };
        }
      },
      offsetAt: (n: number) => n,
      positionAt: (n: number) => n,
      lineAt: (n: number) => ({ text: text.slice(0, n).split("\n").at(-1) }),
    };
  }
  workspace.openTextDocument = async (uri: string) => {
    const text = files.get(uri);
    if (text === undefined) throw new Error("Unknown document");
    return document(text, uri);
  };
  const providers: Record<string, any> = {};
  for (const kind of [
    "CodeActions",
    "Reference",
    "Definition",
    "Hover",
    "CompletionItem",
  ])
    languages["register" + kind + "Provider"] = (
      _: unknown,
      provider: unknown,
    ) => {
      providers[kind] = provider;
    };
  registerBlueprints(
    { subscriptions: [] } as unknown as ExtensionContext,
    [],
    {
      get: async (doc: { uri: string }) => ({
        ...source,
        path: doc.uri,
        links: data.links.get(doc.uri) ?? [],
      }),
    } as unknown as Parameters<typeof registerBlueprints>[2],
    live ??
      (async () => ({
        current: () => true,
        data: {
          entities: async () => [
            { id: "binary_sensor.front", state: "off" },
            { id: "light.hall", state: "on" },
          ],
          targets: async () => undefined,
        } as unknown as HomeData,
      })),
  );
  const complete = (prefix: string, uri = file) =>
    providers.CompletionItem.provideCompletionItems(
      document(prefix, uri),
      prefix.length,
      {},
    );
  return { source, providers, doc: document(text), text, complete, document };
}

for (const merged of [false, true])
  test(
    "template blueprint providers in " +
      (merged ? "a map of packages" : "a package file"),
    async () => {
      const { source, providers, doc, text, complete } = await fixture(merged);
      assert.equal(
        source.data.area(source.path),
        merged ? "packages" : "package",
      );
      const entity = await providers.Hover.provideHover(
        doc,
        text.lastIndexOf("front"),
      );
      assert.match(entity.contents.value, /binary_sensor.front/);
      assert.match(entity.contents.value, /off/);
      const pathStart = text.indexOf(path);
      const inputStart = text.indexOf("reference_entity");
      const files = await complete(text.slice(0, pathStart) + "homeassistant/");
      assert.equal(files[0].insertText, path);
      const keys = await complete(text.slice(0, inputStart) + "ref");
      assert.equal(keys[0].insertText, "reference_entity: ");
      assert.equal(keys[0].command.command, "editor.action.triggerSuggest");
      const values = await complete(text.slice(0, text.indexOf("front")));
      assert.deepEqual(
        values.map((item: { insertText: string }) => item.insertText),
        ["binary_sensor.front"],
      );
      for (const start of [pathStart, inputStart]) {
        const hover = await providers.Hover.provideHover(doc, start + 1);
        assert.equal(hover.range.start, start);
        assert.ok(
          hover.contents.value.includes(
            start === pathStart ? path : "Binary sensor to invert",
          ),
        );
        if (start === pathStart) {
          assert.match(hover.contents.value, /Invert a binary sensor/);
          assert.match(hover.contents.value, /opposite state/);
        } else assert.match(hover.contents.value, /entity · Required/);
        const target = await providers.Definition.provideDefinition(
          doc,
          start + 1,
        );
        assert.equal(target.uri, definition);
        if (start === inputStart)
          assert.equal(target.range.start, model.indexOf("reference_entity"));
      }
      assert.equal(
        instanceReferences(source.data, definition, "reference_entity")[0].path,
        source.path,
      );
      assert.deepEqual(await blueprintProblems(source, text), []);
      const wrong = text.replace("reference_entity", "typo");
      const issues = await blueprintProblems(source, wrong);
      assert.deepEqual(
        issues.map(({ start, end }) => wrong.slice(start, end)),
        ["typo", "input"],
      );
      const area = source.data.area(source.path);
      const [entry] = instances(wrong, undefined, area);
      const target = await resolveBlueprint(source, entry);
      assert.ok(requiredInputs(wrong, entry, target!.model!, area));
    },
  );

test("only inspect named packages in a package container", () => {
  const nested = "door:\n" + body.replace(/^/gm, "  ");
  assert.deepEqual(instances(nested, undefined, "root"), []);
  assert.deepEqual(instances(nested, undefined, "package"), []);
  const inline = "packages:\n" + nested.replace(/^/gm, "  ");
  assert.equal(
    instances(inline, undefined, "homeassistant")[0].domain,
    "template",
  );
  assert.equal(
    instances(
      "homeassistant:\n" + inline.replace(/^/gm, "  "),
      undefined,
      "root",
    )[0].domain,
    "template",
  );
  assert.deepEqual(
    instances(
      "action:\n  - data:\n" + nested.replace(/^/gm, "      "),
      undefined,
      "root",
    ),
    [],
  );
});

test("keep unrelated fragments and script variables out of blueprint discovery", () => {
  assert.deepEqual(instances(body, undefined, "fragment"), []);
  const script =
    "variables:\n  use_blueprint: {path: ignored.yaml}\nsequence: []";
  assert.deepEqual(instances(script, undefined, "script:named"), []);
  assert.equal(
    instances(
      "use_blueprint: {path: script.yaml}",
      undefined,
      "script:named",
    )[0].domain,
    "script",
  );
});

test("local input keys and substitutions retain searchable section and field labels", async () => {
  const sectioned = `blueprint:
  name: Invert
  domain: template
  input:
    devices:
      name: Door sensors
      input:
        reference_entity:
          name: Contact to invert
          selector: {entity: {domain: binary_sensor}}
variables:
  sensor: !input reference_entity`;
  const { providers, doc, text, complete, source, document } = await fixture(
    false,
    sectioned,
  );
  const at = text.indexOf("reference_entity");
  const [key] = await complete(text.slice(0, at) + "Con");
  assert.equal(key.insertText, "reference_entity: ");
  assert.equal(key.detail, "Required · Door sensors · Contact to invert");
  assert.match(key.filterText, /Contact to invert/);
  assert.match(key.filterText, /Door sensors/);
  const hover = await providers.Hover.provideHover(doc, at + 1);
  assert.match(hover.contents.value, /entity · Door sensors · Required/);

  source.path = definition;
  const draft = document(sectioned, definition);
  const ref = sectioned.lastIndexOf("reference_entity");
  const [substitution] = await providers.CompletionItem.provideCompletionItems(
    draft,
    ref + 2,
    {},
  );
  assert.match(substitution.filterText, /Contact to invert/);
  assert.match(substitution.filterText, /Door sensors/);
  assert.equal(substitution.insertText, "reference_entity");
  const local = await providers.Hover.provideHover(draft, ref + 2);
  assert.equal(local.contents.value, hover.contents.value);
});

const registryInputs = `blueprint:
  name: Location
  domain: template
  input:
    controller:
      selector: {device: {filter: {integration: hue}}}
    room:
      selector: {area: {}}
    level:
      selector: {floor: {}}
    tags:
      selector: {label: {multiple: true}}
    destination:
      selector: {target: {}}
    message:
      selector: {text: {}}
`;

function linkedRegistry(calls: string[]) {
  const registry = targetRegistry({
    devices: [
      { id: "bridge", name: "Lighting bridge", integrations: ["hue"] },
      { id: "plug", name: "Smart plug", integrations: ["mqtt"] },
      { id: "old", integrations: ["hue"], disabled: true },
    ],
    areas: [{ id: "work", name: "Office" }],
    floors: [{ id: "upper", name: "Upstairs" }],
    labels: [
      { id: "reading", name: "Reading" },
      { id: "night", name: "Night light" },
    ],
  });
  return async () => ({
    current: () => true,
    data: {
      targets: async () => {
        calls.push("registry");
        return registry;
      },
      entities: async () => {
        calls.push("states");
        return [];
      },
    } as unknown as HomeData,
  });
}

test("linked package selectors use registry IDs and respect device integration and existing labels", async () => {
  const calls: string[] = [];
  const { complete, text } = await fixture(
    true,
    registryInputs,
    linkedRegistry(calls),
  );
  const prefix = text.slice(0, text.indexOf("reference_entity"));
  for (const [suffix, expected, name] of [
    ["controller: br", "bridge", "Lighting bridge"],
    ["room: wo", "work", "Office"],
    ["level: up", "upper", "Upstairs"],
    ["tags:\n            - reading\n            - ni", "night", "Night light"],
  ] as const) {
    const draft = prefix + suffix;
    const items = await complete(draft);
    assert.deepEqual(
      items?.map((item: { insertText: string }) => item.insertText),
      [expected],
      suffix,
    );
    assert.equal(items[0].detail, name);
    assert.equal(
      draft.slice(items[0].range.start, items[0].range.end),
      suffix.slice(-2),
    );
  }
  assert.deepEqual(calls, Array(4).fill("registry"));
});

test("unlinked packages offer local input keys without suggesting registry IDs", async () => {
  const { complete, text } = await fixture(
    false,
    registryInputs,
    async () => undefined,
  );
  const prefix = text.slice(0, text.indexOf("reference_entity"));
  assert.ok(
    (await complete(prefix + "con")).some(
      (item: { insertText: string }) => item.insertText === "controller: ",
    ),
  );
  for (const suffix of [
    "controller: br",
    "room: wo",
    "level: up",
    "tags:\n          - ni",
  ])
    assert.equal((await complete(prefix + suffix))?.length ?? 0, 0, suffix);
});

test("linked package hovers resolve only registry selectors and nested target IDs", async () => {
  const calls: string[] = [];
  const instance = body.replace(
    "reference_entity: binary_sensor.front",
    `controller: bridge
        destination:
          area_id: work
        message: bridge`,
  );
  const { providers, doc, text } = await fixture(
    true,
    registryInputs,
    linkedRegistry(calls),
    instance,
  );
  const hover = (offset: number) =>
    providers.Hover.provideHover(doc, offset + 2);
  assert.equal(await hover(text.lastIndexOf("bridge")), undefined);
  assert.deepEqual(calls, []);
  for (const [id, name] of [
    ["bridge", "Lighting bridge"],
    ["work", "Office"],
  ]) {
    const start = text.indexOf(id);
    const item = await hover(start);
    assert.ok(item?.contents.value.includes(name), id);
    assert.equal(item.range.start, start);
    assert.equal(item.range.end, start + id.length);
  }
  assert.deepEqual(calls, ["registry", "registry"]);
});

const inputFile = "inputs/entry.yaml";

function includedFixture(values: string) {
  const instance = `template:
  - use_blueprint:
      path: ${path}
      input: !include ../inputs/entry.yaml`;
  return fixture(true, model, undefined, instance, { [inputFile]: values });
}

test("package blueprint paths and separately included input keys keep their own hover and definition ranges", async () => {
  const values = "# Input values\r\nreference_entity: binary_sensor.front\r\n";
  const { source, providers, doc, document, text } =
    await includedFixture(values);
  assert.ok(source.data.links.has(inputFile));
  const pathStart = text.indexOf(path);
  const title = await providers.Hover.provideHover(doc, pathStart + 1);
  assert.ok(title, "Blueprint path hover in the package");
  assert.match(title.contents.value, /Invert a binary sensor/);
  assert.equal(text.slice(title.range.start, title.range.end), path);
  const blueprint = await providers.Definition.provideDefinition(
    doc,
    pathStart + 1,
  );
  assert.equal(blueprint.uri, definition);
  assert.deepEqual({ ...blueprint.range }, { line: 0, character: 0 });

  const inputs = document(values, inputFile);
  const key = "reference_entity";
  const offset = values.indexOf(key) + 1;
  const hover = await providers.Hover.provideHover(inputs, offset);
  assert.ok(hover, "Blueprint input hover in the included mapping");
  assert.match(hover.contents.value, /Binary sensor to invert/);
  assert.equal(values.slice(hover.range.start, hover.range.end), key);
  const target = await providers.Definition.provideDefinition(inputs, offset);
  assert.equal(target.uri, definition);
  assert.equal(target.range.start, model.indexOf(key));
  assert.equal(model.slice(target.range.start, target.range.end), key);
  assert.equal(
    await providers.Definition.provideDefinition(
      inputs,
      values.indexOf("front"),
    ),
    undefined,
  );
});

for (const [prefix, typed, expected] of [
  ["# Input values\r\n", "ref", "reference_entity: "],
  [
    "# Input values\r\nreference_entity: ",
    "binary_sensor.fr",
    "binary_sensor.front",
  ],
] as const)
  test("included blueprint mapping completes " + typed, async () => {
    const draft = prefix + typed;
    const { complete } = await includedFixture(draft);
    const items = await complete(draft, inputFile);
    assert.deepEqual(
      items?.map((item: { insertText: string }) => item.insertText),
      [expected],
      typed,
    );
    assert.equal(items[0].range.start, prefix.length);
    assert.equal(items[0].range.end, draft.length);
    if (typed === "ref")
      assert.equal(items[0].command.command, "editor.action.triggerSuggest");
  });

test("offline selector keys complete and explain section inputs without querying a home", async () => {
  const { complete, document, providers } = await fixture(
    false,
    model,
    async () => assert.fail("offline"),
  );
  const prefix =
    "blueprint:\n  domain: script\n  input:\n    section:\n      input:\n        lamp:\n          selector:\n            ";
  const file = "blueprints/script/test/lamp.yaml";
  const items = await complete(prefix + "en", file);
  const entity = items.find((x: { label: string }) => x.label === "entity");
  assert.equal(entity.insertText.value, "entity:\n              $0");
  assert.deepEqual(
    { ...entity.range },
    { start: prefix.length, end: prefix.length + 2 },
  );
  assert.match(entity.documentation.value, /Home Assistant selectors/);
  for (const type of items) {
    const keys = await complete(
      prefix + type.label + ":\n              ",
      file,
    );
    assert.ok(keys.length > 0, type.label);
    for (const key of keys)
      assert.ok(key.detail.length > 10, type.label + "." + key.label);
  }
  const configured =
    prefix + "entity:\n              filter: {domain: light}\n              ";
  const options = await complete(configured + "mul", file);
  assert.ok(
    !options.some((x: { label: string }) =>
      ["filter", "domain", "integration"].includes(x.label),
    ),
  );
  assert.equal(
    options.find((x: { label: string }) => x.label === "multiple").insertText
      .value,
    "multiple: $0",
  );
  const text = configured + "multiple: true";
  const doc = document(text, file);
  const hover = await providers.Hover.provideHover(
    doc,
    configured.length + 2,
    {},
  );
  assert.match(hover.contents.value, /Allow more than one selection/);
  assert.equal(doc.getText(hover.range), "multiple");
  const keys = await providers.CompletionItem.provideCompletionItems(
    doc,
    configured.length + 2,
    {},
  );
  assert.equal(
    keys.find((x: { label: string }) => x.label === "multiple").insertText,
    "multiple",
  );
  assert.deepEqual(
    await complete(configured + "unknown:\n            ", file),
    [],
  );
  const select = await complete(prefix + "select:\n              ", file);
  assert.match(
    select.find((x: { label: string }) => x.label === "options").detail,
    /^Required/,
  );
});

test("offline filters complete their keys, domains and matching device classes", async () => {
  const { complete, document, providers } = await fixture(
    false,
    model,
    async () => assert.fail("offline"),
  );
  const prefix =
    "blueprint:\n  domain: script\n  input:\n    lamp:\n      selector:\n        entity:\n          ";
  const labels = (items: { label: string }[]) =>
    items.map(({ label }) => label);

  const options = await complete(prefix + "fil", definition);
  const filter = options.find((x: { label: string }) => x.label === "filter");
  assert.equal(filter.insertText.value, "filter:\n            $0");
  assert.equal(filter.command.command, "editor.action.triggerSuggest");

  const keys = await complete(prefix + "filter:\n            - ", definition);
  assert.deepEqual(labels(keys).sort(), [
    "capabilities",
    "device",
    "device_class",
    "domain",
    "integration",
    "supported_features",
    "unit_of_measurement",
  ]);
  const device = keys.find((x: { label: string }) => x.label === "device");
  assert.equal(device.insertText.value, "device:\n                $0");

  const domains = await complete(
    prefix +
      "filter:\n            domain:\n              - light\n              - ",
    definition,
  );
  assert.ok(labels(domains).includes("switch"));
  assert.ok(!labels(domains).includes("light"));

  const classes = await complete(
    prefix + "filter:\n            domain: cover\n            device_class: ",
    definition,
  );
  assert.ok(labels(classes).includes("curtain"));
  assert.ok(!labels(classes).includes("motion"));

  const text = prefix + "filter:\n            - domain: light";
  const hover = await providers.Hover.provideHover(
    document(text, definition),
    text.indexOf("domain: light") + 2,
    {},
  );
  assert.match(hover.contents.value, /^\*\*domain\*\*/);
});

test("offline selector option values follow the declared type and preserve surrounding YAML", async () => {
  const { document, providers } = await fixture(false, model, async () =>
    assert.fail("offline"),
  );
  const prefix =
    "blueprint:\n  domain: template\n  input:\n    lamp:\n      selector:\n        ";
  async function choices(raw: string) {
    const text = prefix + raw.replace("¦", "");
    const items = await providers.CompletionItem.provideCompletionItems(
      document(text, definition),
      prefix.length + raw.indexOf("¦"),
      {},
    );
    const edited = new Map<string, string>();
    for (const item of items ?? []) {
      assert.equal(item.insertText, item.label, raw);
      edited.set(
        item.label,
        text.slice(0, item.range.start) +
          item.insertText +
          text.slice(item.range.end),
      );
    }
    return edited;
  }
  const number = await choices("number:\n          mode: 's¦' # keep");
  assert.deepEqual([...number.keys()].sort(), ["box", "slider"]);
  assert.equal(
    number.get("slider"),
    prefix + "number:\n          mode: 'slider' # keep",
  );
  const multiple = await choices('device:\n          multiple: "tr¦" # keep');
  assert.deepEqual([...multiple.keys()].sort(), ["false", "true"]);
  assert.equal(
    multiple.get("true"),
    prefix + "device:\n          multiple: true # keep",
  );
  const types = await choices("text:\n          type: em¦");
  assert.equal(types.get("email"), prefix + "text:\n          type: email");
  assert.ok(types.has("datetime-local"));
  for (const raw of [
    "unknown:\n          multiple: ¦",
    "number:\n          unknown: ¦",
    "entity:\n          filter:\n            multiple: ¦",
  ])
    assert.equal((await choices(raw)).size, 0, raw);
});

test("offline missing inputs can be reviewed as YAML or inserted with tab stops", async () => {
  const instance = `template:\r\n  - use_blueprint:\r\n      path: ${path} # keep`;
  const { providers, doc, source } = await fixture(
    false,
    model,
    async () => undefined,
    instance,
  );
  const { start, end } = source.data.instanceIndex(doc.uri)!.items[0]
    .missingInputSpan;
  const range = new Range(start, end);
  const diagnostic = {
    source: "Spook",
    code: "missing-blueprint-input",
    range,
  };
  const actions = (triggerKind: number) =>
    providers.CodeActions.provideCodeActions(
      doc,
      range,
      { diagnostics: [diagnostic], triggerKind },
      {},
    );
  const [direct, review] = await actions(CodeActionTriggerKind.Invoke);
  const [edit] = direct.edit.get(doc.uri);
  const yaml = "\r\n      input:\r\n        reference_entity: ";
  assert.equal(edit.position, instance.length);
  assert.equal(edit.snippet.value, yaml + "<tab>");
  assert.equal(edit.keepWhitespace, true);
  assert.equal(review.title, "Review missing blueprint inputs…");
  assert.deepEqual(review.diagnostics, [diagnostic]);
  assert.deepEqual(review.edit.get(doc.uri), [
    {
      range: new Range(instance.length, instance.length),
      newText: yaml,
      metadata: { label: direct.title, needsConfirmation: true },
    },
  ]);
  assert.deepEqual(await actions(CodeActionTriggerKind.Automatic), [direct]);
});

test("selector quick fixes replace only a current Spook diagnostic on a blueprint option", async () => {
  const text = model.replace("domain: binary_sensor", "mutiple: true # keep");
  const { providers, document } = await fixture(false, text);
  const start = text.indexOf("mutiple");
  const range = new Range(start, start + "mutiple".length);
  const diagnostic = { source: "Spook", code: "blueprint.selector", range };
  async function actions(
    issue = diagnostic,
    file = definition,
    content = text,
    triggerKind = CodeActionTriggerKind.Invoke,
  ) {
    return (
      (await providers.CodeActions.provideCodeActions(
        document(content, file),
        issue.range,
        { diagnostics: [issue], triggerKind },
        {},
      )) ?? []
    );
  }
  const fixes = await actions();
  assert.equal(fixes.length, 2);
  assert.equal(fixes[0].title, "Replace “mutiple” with “multiple”");
  const { edit } = fixes[0];
  assert.deepEqual([...edit.keys()], [definition]);
  const change = { range, newText: "multiple" };
  assert.deepEqual(edit.get(definition), [{ ...change, metadata: undefined }]);
  assert.equal(fixes[1].title, "Review “mutiple” → “multiple”…");
  assert.deepEqual(fixes[1].diagnostics, [diagnostic]);
  assert.deepEqual([...fixes[1].edit.keys()], [definition]);
  assert.deepEqual(fixes[1].edit.get(definition), [
    {
      ...change,
      metadata: { label: "mutiple → multiple", needsConfirmation: true },
    },
  ]);
  assert.deepEqual(
    await actions(
      diagnostic,
      definition,
      text,
      CodeActionTriggerKind.Automatic,
    ),
    [fixes[0]],
  );
  for (const issue of [
    { ...diagnostic, source: "YAML" },
    { ...diagnostic, code: "other" },
    { ...diagnostic, range: new Range(start + 1, range.end) },
    { ...diagnostic, range: new Range(start, range.end - 1) },
  ])
    assert.deepEqual(await actions(issue), []);
  assert.deepEqual(await actions(diagnostic, "packages/entry.yaml"), []);
  assert.deepEqual(
    await actions(
      diagnostic,
      definition,
      text.replace("# keep", "# keep\n          multiple: false"),
    ),
    [],
  );
});
