import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, Uri } from "vscode";
import { parse } from "yaml";

import type { Remote } from "../../../../src/connection/session.ts";
import { homeBlueprint } from "../../../../src/editor/blueprints/preview/source.ts";
import type { CompletionSource } from "../../../../src/editor/completion/source.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
const subscribe = () => ({ dispose() {} });
export const commands = {
  registerCommand(id, callback) { commands[id] = callback; return subscribe(); },
};
export const window = { onDidChangeActiveTextEditor: subscribe };
export const workspace = {
  registerTextDocumentContentProvider(scheme, provider) {
    workspace.provider = provider;
    return subscribe();
  },
  onDidChangeTextDocument: subscribe,
  onDidCloseTextDocument: subscribe,
};
export class EventEmitter { event = subscribe; fire() {} dispose() {} }
export const ViewColumn = { Beside: -2 };
export const Uri = { from: (uri) => ({ ...uri, toString: () => uri.authority }) };
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerBlueprintPreview } =
  await import("../../../../src/editor/blueprints/preview/command.ts");
hooks.deregister();

const instance = "use_blueprint: {path: author/test.yaml, input: {wait: 5}}";
const definition = `blueprint: {domain: automation, input: {wait: {}}}
actions: [{delay: !input wait}]`;

function host(source?: CompletionSource) {
  const warnings: string[] = [];
  const opened: Uri[] = [];
  const offsets: number[] = [];
  const position = { line: 2, character: 4 };
  const document = {
    uri: { scheme: source?.start ? "file" : "spook" },
    version: 1,
    isClosed: false,
    offsetAt: () => 42,
  };
  window.activeTextEditor = {
    document,
    selection: { active: position, start: position },
  };
  workspace.isTrusted = true;
  window.showWarningMessage = async (message: string) => {
    warnings.push(message);
  };
  window.showTextDocument = async (
    uri: Uri,
    options: { viewColumn: number },
  ) => {
    assert.equal(options.viewColumn, -2);
    opened.push(uri);
  };
  const clear = registerBlueprintPreview(
    { subscriptions: [] } as unknown as ExtensionContext,
    async (doc, offset) => {
      assert.equal(doc, document);
      offsets.push(offset);
      return source;
    },
  );
  const run = () => commands["spook.previewBlueprint"]();
  const read = () => workspace.provider.provideTextDocumentContent(opened[0]);
  return { run, read, clear, warnings, opened, offsets };
}

const automation: CompletionSource = {
  kind: "automation",
  text: instance,
  start: 0,
  current: () => true,
};

test("a managed draft previews a blueprint of its home and clears it on a home switch", async () => {
  const requests: unknown[] = [];
  const remote = {
    client: {
      result: { capabilities: ["editor.folder"] },
      async request(...args: unknown[]) {
        requests.push(args);
        return {
          marker: "one",
          size: definition.length,
          data: Buffer.from(definition).toString("base64"),
        };
      },
    },
  } as unknown as Remote;
  const { run, read, clear, warnings, opened } = host({
    ...automation,
    readBlueprint: homeBlueprint(remote),
  });
  await run();
  assert.deepEqual(requests, [
    [
      "spook/editor/folder_read",
      { path: "blueprints/automation/author/test.yaml" },
    ],
  ]);
  assert.deepEqual(warnings, []);
  assert.equal(opened.length, 1);
  assert.deepEqual(parse(read()), { actions: [{ delay: 5 }] });
  clear();
  assert.equal(read(), "");
});

test("a local script previews the YAML slice at the cursor", async () => {
  const paths: string[] = [];
  const { run, read, offsets } = host({
    ...automation,
    kind: "script",
    start: 20,
    async readBlueprint(path) {
      paths.push(path);
      return "blueprint: {domain: script, input: {wait: {}}}\nsequence: [{delay: !input wait}]";
    },
  });
  await run();
  assert.deepEqual(offsets, [42]);
  assert.deepEqual(paths, ["blueprints/script/author/test.yaml"]);
  assert.deepEqual(parse(read()), { sequence: [{ delay: 5 }] });
});

test("a source change during the read silently discards the result", async () => {
  let current = true;
  const { run, opened, warnings } = host({
    ...automation,
    current: () => current,
    async readBlueprint() {
      current = false;
      return definition;
    },
  });
  await run();
  assert.equal(current, false);
  assert.deepEqual(opened, []);
  assert.deepEqual(warnings, []);
});

test("warns when the source or its definition is missing", async () => {
  const missing = { ...automation, readBlueprint: async () => undefined };
  for (const [source, hint] of [
    [undefined, /cursor/i],
    [missing, /share/i],
    [{ ...missing, start: 20 }, /configuration folder/i],
  ] as const) {
    const { run, opened, warnings } = host(source);
    await run();
    assert.deepEqual(opened, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], hint);
  }
});

test("untrusted workspaces cannot resolve or preview blueprints", async () => {
  const { run, offsets, opened, warnings } = host({
    ...automation,
    readBlueprint: async () => definition,
  });
  workspace.isTrusted = false;
  await run();
  assert.match(warnings[0], /trust/i);
  assert.deepEqual(offsets, []);
  assert.deepEqual(opened, []);
});
