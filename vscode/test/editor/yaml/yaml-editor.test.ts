import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument } from "vscode";

import { homeData } from "../../../src/editor/home/home-data.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { turns } from "../../wait-for.ts";

const published = new Map<string, any[]>();
// How many warnings there were, each time they were shown.
const history: number[] = [];

// Has everything there is to register, and does nothing with it.
const quiet = (own: Record<string, any>) =>
  new Proxy(own, {
    get: (all, name: string) => all[name] ?? (() => ({ dispose() {} })),
  });
class Unused {}
const workspace = quiet({ textDocuments: [] });
fakeVscode({
  commands: quiet({}),
  languages: quiet({
    createDiagnosticCollection: (name: string) => ({
      set(_: unknown, issues: unknown[]) {
        published.set(name, issues);
        if (name === "spook") history.push(issues.length);
      },
      delete() {},
      clear() {},
      dispose() {},
    }),
  }),
  window: quiet({ visibleTextEditors: [], tabGroups: quiet({ all: [] }) }),
  workspace,

  // Loaded with the checks, and nothing here is about them.
  Color: Unused,
  ColorInformation: Unused,
  ColorPresentation: Unused,
  CompletionList: Unused,
  DocumentSymbol: Unused,
  SelectionRange: Unused,
  SemanticTokensBuilder: Unused,
  SemanticTokensLegend: Unused,
  SnippetTextEdit: Unused,
  TextEdit: Unused,
});
const { missingIn } =
  await import("../../../src/editor/targets/ignore/missing.ts");
const { registerYamlEditor } =
  await import("../../../src/editor/yaml/yaml-editor.ts");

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
    await turns();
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
  await turns();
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
    await turns();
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
