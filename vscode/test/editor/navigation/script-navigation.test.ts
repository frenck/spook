import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const FileType={},FileSystemError={},Uri={joinPath:(_, ...parts)=>parts.join("/")},workspace={};
 export class Location {constructor(uri,range){this.uri=uri;this.range=range}}
 export const CompletionItemKind={Function:1,Reference:2};
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class CompletionItem {constructor(label,kind){this.label=label;this.kind=kind}}
 export const Disposable={from(){}};
 export const languages={
   registerCompletionItemProvider(_,provider){this.complete=provider.provideCompletionItems},
   registerDefinitionProvider(_,provider){this.definition=provider.provideDefinition},
   registerReferenceProvider(_,provider){this.references=provider.provideReferences},
 };
`);
const { languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerScriptNavigation, registerScriptCompletion } =
  await import("../../../src/editor/navigation/script-navigation.ts");
hooks.deregister();

test("directory scripts complete local actions once, preserving aliases, source paths and home filtering", async () => {
  const path = "scripts/example.yaml";
  const files: Record<string, string> = {
    [configuration]: "script: !include_dir_named scripts",
    [path]: "sequence:\n  - action: script.we",
    "scripts/welcome.yaml": "alias: Greet visitors\nsequence: []",
  };
  const data = await project({
    async read(name) {
      return files[name];
    },
    async list(folder) {
      if (!folder)
        return [
          { name: configuration, directory: false },
          { name: "scripts", directory: true },
        ];
      return folder === "scripts"
        ? ["example.yaml", "welcome.yaml"].map((name) => ({
            name,
            directory: false,
          }))
        : [];
    },
  });
  const home = {
    actions: async () => ({ actions: [{ id: "script.welcome" }] }),
  };
  let connected = false;
  const args = [
    { source: async () => ({ data, path, current: () => true }) },
    async () => (connected ? home : undefined),
  ] as unknown as Parameters<typeof registerScriptCompletion>;
  registerScriptCompletion(...args);
  registerScriptNavigation(...args);
  const complete = (value: string) => {
    const text = files[path].replace("script.we", value);
    return languages.complete(
      {
        version: 1,
        getText: () => text,
        offsetAt: () => text.length,
        positionAt: (i: number) => i,
      },
      text.length,
      {},
    );
  };
  const rows = await complete("script.we");
  const matches = rows.filter(
    (row: { label: { label: string } }) => row.label.label === "script.welcome",
  );
  assert.equal(matches.length, 1);
  const [item] = matches;
  assert.equal(item.label.description, "Greet visitors");
  assert.equal(item.detail, "scripts/welcome.yaml");
  assert.equal(item.filterText, "script.welcome Greet visitors");
  assert.equal(
    files[path].slice(item.range.start, item.range.end),
    "script.we",
  );
  assert.equal(await complete("input_number.set"), undefined);
  connected = true;
  const online = await complete("script.");
  assert.deepEqual(
    online.map((row: { label: { label: string } }) => row.label.label),
    ["script.example"],
  );
});

const yaml = `script:
  welcome:
    alias: Greet visitors
    sequence: []
  porch:
    sequence: []
automation:
  - actions:
      - action: script.porch
      - action: script.welcome
      - action: script.turn_on
        target:
          entity_id: script.porch`;
const row = {
  entity_id: "script.porch",
  script_key: "welcome",
  ownership: "file",
};

async function fixture() {
  const data = await project({
    async read() {
      return yaml;
    },
    async list() {
      return [{ name: configuration, directory: false }];
    },
  });
  const ids = scriptIdentities([row]);
  let reads = 0;
  const home = {
    supportsScriptIdentities: true,
    async scripts() {
      return ids;
    },
    async actions() {
      return { actions: [] };
    },
    async entities(): Promise<{ id: string }[]> {
      return [];
    },
  };
  let active: typeof home | undefined = home;
  const args = [
    {
      source: async () => ({
        data,
        path: configuration,
        folder: { uri: "/" },
        current: () => true,
      }),
    },
    async () => {
      reads++;
      return active;
    },
  ] as unknown as Parameters<typeof registerScriptCompletion>;
  registerScriptCompletion(...args);
  registerScriptNavigation(...args);
  const doc = {
    version: 1,
    getText: () => yaml,
    offsetAt: (i: number) => i,
    positionAt: (i: number) => i,
  };
  const direct = yaml.indexOf("script.porch");
  const target = yaml.lastIndexOf("script.porch");
  return {
    home,
    doc,
    reads: () => reads,
    disconnect() {
      active = undefined;
    },
    define: (entity = true) =>
      languages.definition(doc, entity ? target : direct, {}),
    references: (word: string) =>
      languages.references(
        doc,
        yaml.indexOf(word),
        { includeDeclaration: false },
        {},
      ),
    complete: async (entity = true) => {
      const rows = await languages.complete(
        doc,
        (entity ? target : direct) + 7,
        {},
      );
      return rows?.map((row: { label: { label: string } }) => row.label.label);
    },
  };
}

test("F12 stays local for direct actions, navigation follows renamed targets and preserves offline spelling", async () => {
  const f = await fixture();
  const lines = (locations: { range: { start: number } }[]) =>
    locations.map((l) => l.range.start);
  assert.deepEqual(lines(await f.define(false)), [4]);
  assert.equal(f.reads(), 0);
  assert.deepEqual(lines(await f.define()), [1]);
  assert.deepEqual(lines(await f.references("welcome:")), [9, 12]);
  assert.deepEqual(lines(await f.references("porch:")), [8]);
  f.disconnect();
  assert.deepEqual(lines(await f.define()), [4]);
  assert.deepEqual(lines(await f.references("porch:")), [8, 12]);
});

test("target suggestions follow ownership, omit unknowns and deduplicate registered entities", async () => {
  const f = await fixture();
  assert.deepEqual(await f.complete(), ["script.porch"]);
  assert.deepEqual(await f.complete(false), ["script.welcome", "script.porch"]);
  const renamed = scriptIdentities([{ ...row, entity_id: "script.greet" }]);
  f.home.scripts = async () => renamed;
  assert.deepEqual(await f.complete(), ["script.greet"]);
  f.home.entities = async () => [{ id: "script.greet" }];
  assert.deepEqual(await f.complete(), []);
  f.disconnect();
  assert.deepEqual(await f.complete(), ["script.welcome", "script.porch"]);
});

test("a space elsewhere in a file does not even ask for the project", async () => {
  let asked = 0;
  registerScriptCompletion({
    selector: [],
    source: async () => void asked++,
  } as unknown as Parameters<typeof registerScriptCompletion>[0]);
  const complete = (offset: number) =>
    languages.complete(
      { version: 1, getText: () => yaml, offsetAt: (i: number) => i },
      offset,
      {},
    );
  await complete(yaml.indexOf("visitors"));
  assert.equal(asked, 0);
  await complete(yaml.indexOf("script.porch"));
  assert.equal(asked, 1);
});

test("failed, ambiguous or stale ownership cannot navigate or suggest an unrelated script", async () => {
  const f = await fixture();
  const ambiguous = scriptIdentities([
    row,
    { ...row, entity_id: "script.greeting" },
  ]);
  f.home.scripts = async () => ambiguous;
  assert.equal(await f.define(), undefined);
  assert.deepEqual(await f.complete(), []);
  f.home.scripts = async () => {
    throw new Error("unavailable");
  };
  assert.equal(await f.define(), undefined);
  assert.deepEqual(await f.complete(), []);
  assert.equal((await f.references("welcome:")).length, 1);
  f.home.scripts = async () => scriptIdentities([row]);
  assert.equal(await f.define(), undefined);
  assert.equal(await f.complete(), undefined);
  f.home.scripts = async () => {
    f.doc.version++;
    return ambiguous;
  };
  assert.equal(await f.define(), undefined);
  assert.equal(await f.complete(), undefined);
});
