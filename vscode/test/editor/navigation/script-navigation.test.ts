import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const FileType={},FileSystemError={},Uri={},workspace={},Location={};
 export const CompletionItemKind={Function:1,Reference:2};
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class CompletionItem {constructor(label,kind){this.label=label;this.kind=kind}}
 export const Disposable={from(){}};
 export const languages={
   registerCompletionItemProvider(_,provider){this.complete=provider.provideCompletionItems},
   registerDefinitionProvider(){},
   registerReferenceProvider(){},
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
const { registerScriptNavigation } =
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
  ] as unknown as Parameters<typeof registerScriptNavigation>;
  registerScriptNavigation(...args);
  const complete = (value: string) => {
    const text = files[path].replace("script.we", value);
    return languages.complete(
      {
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
