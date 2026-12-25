import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import { homeData } from "../../../src/editor/home/home-data.ts";

// The checks reach many modules, and each of them loads something from VS Code.
const unused = [
  ..."CodeAction CodeActionKind CodeActionTriggerKind Color".split(" "),
  ..."ColorInformation ColorPresentation ColorThemeKind".split(" "),
  ..."CompletionItem CompletionItemKind CompletionList".split(" "),
  ..."Disposable DocumentSymbol FileSystemError FileType Hover".split(" "),
  ..."Location MarkdownString ProgressLocation Selection".split(" "),
  ..."SelectionRange SemanticTokensBuilder SemanticTokensLegend".split(" "),
  ..."SnippetString SnippetTextEdit SymbolKind TabInputText".split(" "),
  ..."TabInputTextDiff TextEdit Uri WorkspaceEdit env".split(" "),
];
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  const idle = () => ({dispose() {}});
  const quiet = (own) => new Proxy(own, {get: (all, name) => all[name] ?? idle});
  export const DiagnosticSeverity = {Error: 0, Warning: 1, Information: 2};
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class Diagnostic {
    constructor(range, message, severity) {
      Object.assign(this, {range, message, severity});
    }
  }
  export const published = new Map(), history = [];
  export const languages = quiet({
    createDiagnosticCollection: (name) => ({
      set(uri, issues) {
        published.set(name, issues);
        if (name === "spook") history.push(issues.length);
      },
      delete() {}, clear() {}, dispose() {},
    }),
  });
  export const commands = quiet({});
  export const window = quiet({visibleTextEditors: [], tabGroups: quiet({all: []})});
  export const workspace = quiet({textDocuments: []});
  ${unused.map((name) => `export class ${name} {static from() {}}`).join("\n")}
`);
const { history, published, workspace } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { missingIn } =
  await import("../../../src/editor/targets/ignore/missing.ts");
const { registerYamlEditor } =
  await import("../../../src/editor/yaml/yaml-editor.ts");
hooks.deregister();

test("with the check of names and fields off, values are not checked either", async () => {
  const text = `sequence:
  - action: light.turn_on
    data: {brightness_pct: 101, brightnes: 1}`;
  const doc = {
    uri: { scheme: "spook", toString: () => "spook:/script" },
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: Number,
  } as unknown as TextDocument;
  const data = homeData({ request: async <T>() => ({}) as T }, []);
  let requests = 0;
  Object.defineProperties(data, {
    supportsSchemas: { value: true },
    schema: {
      value: async () => {
        requests++;
        const range = { required: false, minimum: 0, maximum: 100 };
        return new Map([["brightness_pct", range]]);
      },
    },
  });

  let enabled = true;
  workspace.getConfiguration = (section: string) => ({
    get: (key: string, fallback: unknown) =>
      section + "." + key === "spook.checks.namesAndFields"
        ? enabled
        : fallback,
  });
  let open!: (doc: TextDocument) => void;
  workspace.onDidOpenTextDocument = (listener: typeof open) => {
    open = listener;
  };
  registerYamlEditor(
    { subscriptions: [] } as unknown as Parameters<
      typeof registerYamlEditor
    >[0],
    () =>
      ({ kind: "script" }) as ReturnType<
        Parameters<typeof registerYamlEditor>[1]
      >,
    () => data,
    async () => undefined,
    async () => undefined,
    {} as Parameters<typeof registerYamlEditor>[5],
  );
  async function messages() {
    published.clear();
    open(doc);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return [...published.values()].flat().map(({ message }) => message);
  }

  assert.match((await messages()).join("\n"), /brightness_pct.*0.*100/);
  assert.ok(requests);

  // Checking again asks the home again. What it said before stays meanwhile.
  const [found] = history.splice(0).slice(-1);
  assert.ok(found);
  await messages();
  assert.ok(history.length);
  assert.ok(history.every((count: number) => count === found));

  requests = 0;
  enabled = false;
  assert.deepEqual(await messages(), []);
  assert.equal(requests, 0);
});

test("an action and a trigger ID that are not there can be ignored like in the panel", async () => {
  const text = `triggers:
  - {trigger: state, entity_id: light.hall, id: start}
  - {trigger: state, entity_id: light.hall, id: off, enabled: false}
conditions:
  - {condition: trigger, id: gone}
  - {condition: trigger, id: "off"}
actions:
  - action: light.blink`;
  const doc = {
    uri: { scheme: "spook", toString: () => "spook:/automation" },
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: Number,
  } as unknown as TextDocument;
  const data = homeData(
    {
      request: async <T>(type: string) =>
        (type === "get_services" ? { light: { turn_on: {} } } : {}) as T,
    },
    [],
  );
  workspace.getConfiguration = () => ({
    get: (_: string, fallback: unknown) => fallback,
  });
  let open!: (doc: TextDocument) => void;
  workspace.onDidOpenTextDocument = (listener: typeof open) => {
    open = listener;
  };
  registerYamlEditor(
    { subscriptions: [] } as unknown as Parameters<
      typeof registerYamlEditor
    >[0],
    () =>
      ({ kind: "automation" }) as ReturnType<
        Parameters<typeof registerYamlEditor>[1]
      >,
    () => data,
    async () => undefined,
    async () => undefined,
    {} as Parameters<typeof registerYamlEditor>[5],
  );
  published.clear();
  open(doc);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const said = [...published.values()]
    .flat()
    .map((item) => [item.code, missingIn(item)])
    .sort();
  assert.deepEqual(said, [
    ["action.unknown", { finds: "action", id: "light.blink" }],
    ["disabled-trigger-id", undefined],
    ["unknown-trigger-id", { finds: "trigger_id", id: "gone" }],
  ]);
});

test("a request that fails leaves the warnings that were there", async () => {
  let text = `sequence:
  - action: light.blink
  - action: light.turn_on
    data: {brightness_pct: 101}`;
  const doc = {
    uri: { scheme: "spook", toString: () => "spook:/script" },
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: Number,
  };
  let fails = false;
  let services: Record<string, unknown> = { turn_on: {} };
  const data = homeData(
    {
      async request<T>(type: string) {
        if (fails) throw new Error("Request timed out");
        return (
          type === "get_services"
            ? { light: services }
            : { schema: { properties: { brightness_pct: { maximum: 100 } } } }
        ) as T;
      },
    },
    ["action.schema"],
  );
  workspace.getConfiguration = () => ({
    get: (_: string, fallback: unknown) => fallback,
  });
  let open!: (doc: TextDocument) => void;
  workspace.onDidOpenTextDocument = (listener: typeof open) => {
    open = listener;
  };
  registerYamlEditor(
    { subscriptions: [] } as unknown as Parameters<
      typeof registerYamlEditor
    >[0],
    () =>
      ({ kind: "script" }) as ReturnType<
        Parameters<typeof registerYamlEditor>[1]
      >,
    () => data,
    async () => undefined,
    async () => undefined,
    {} as Parameters<typeof registerYamlEditor>[5],
  );
  async function codes() {
    published.clear();
    open(doc as unknown as TextDocument);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return [...published.values()].flat().map(({ code }) => code);
  }
  const both = ["input.value", "action.unknown"];
  assert.deepEqual(await codes(), both);

  // The home is asked again after a change, and does not answer.
  fails = true;
  data.invalidateActions();
  assert.deepEqual(await codes(), both);

  // Somebody solves one of them meanwhile. The other one stays.
  text = text.replace("101", "80");
  doc.version++;
  assert.deepEqual(await codes(), ["action.unknown"]);

  // The next answer counts, also when it takes the last warning away.
  fails = false;
  services = { turn_on: {}, blink: {} };
  assert.deepEqual(await codes(), []);
});

test("a new script does not make the automation it came from out of date", () => {
  let open!: (doc: TextDocument) => void;
  workspace.onDidOpenTextDocument = (listener: typeof open) => {
    open = listener;
  };
  const script = { kind: "script", key: "new:1", isNew: true };
  let changed = 0;
  registerYamlEditor(
    { subscriptions: [] } as unknown as Parameters<
      typeof registerYamlEditor
    >[0],
    () =>
      ({ ...script, ref: { id: "script.two_waits" } }) as ReturnType<
        Parameters<typeof registerYamlEditor>[1]
      >,
    () => undefined,
    async () => undefined,
    async () => undefined,
    {} as Parameters<typeof registerYamlEditor>[5],
    () => changed++,
  );
  const doc = {
    uri: { scheme: "spook", toString: () => "spook:/script" },
    version: 1,
    isClosed: false,
    getText: () => "sequence: []\n",
    positionAt: Number,
  } as unknown as TextDocument;

  // Moving steps opens the new script before it takes them out of the
  // automation. Nothing knows a script that the home does not have yet.
  open(doc);
  assert.equal(changed, 0);

  Object.assign(script, { key: "two_waits", isNew: false });
  open(doc);
  assert.equal(changed, 1);
});
