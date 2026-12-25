import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands = {}, workspace = {};
export class EventEmitter {
  listeners = [];
  event = (listener) => { this.listeners.push(listener); return { dispose() {} }; };
  fire(value) { for (const listener of this.listeners) listener(value); }
  dispose() {}
}
export const Uri = {
  from: ({ scheme, authority, path }) => ({
    scheme, authority, path, toString: () => scheme + "://" + authority + path,
  }),
};
`);
const { commands, workspace } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerPreviews } =
  await import("../../../src/editor/yaml/diff-preview.ts");
hooks.deregister();

type Uri = { scheme: string; authority: string; path: string };
type Provider = {
  provideTextDocumentContent(uri: Uri): string;
  onDidChange(listener: (uri: Uri) => void): void;
};

function host() {
  const state = {
    provider: undefined as unknown as Provider,
    closed: undefined as unknown as (document: { uri: Uri }) => void,
    diffs: [] as unknown[][],
    changed: [] as string[],
    failure: undefined as Error | undefined,
  };
  workspace.registerTextDocumentContentProvider = (
    _scheme: string,
    provider: Provider,
  ) => {
    state.provider = provider;
    provider.onDidChange((uri) => state.changed.push(String(uri)));
    return { dispose() {} };
  };
  workspace.onDidCloseTextDocument = (listener: typeof state.closed) => {
    state.closed = listener;
    return { dispose() {} };
  };
  commands.executeCommand = async (...args: unknown[]) => {
    if (state.failure) throw state.failure;
    state.diffs.push(args);
  };
  const subscriptions: { dispose(): void }[] = [];
  const previews = registerPreviews(
    {
      subscriptions,
    } as unknown as ExtensionContext,
    "spook-target-preview",
  );
  const read = (uri: unknown) =>
    state.provider.provideTextDocumentContent(uri as Uri);

  return { state, previews, read, subscriptions };
}

test("shows a pinned diff of both sides without content in the address", async () => {
  const { state, previews, read } = host();

  await previews.show("Replace light.old", "entity_id: light.old\n", "x: 1\n");

  const [command, before, after, title, options] = state.diffs[0] as [
    string,
    Uri,
    Uri,
    string,
    object,
  ];
  assert.equal(command, "vscode.diff");
  assert.equal(title, "Replace light.old");
  assert.deepEqual(options, { preview: false });
  assert.equal(read(before), "entity_id: light.old\n");
  assert.equal(read(after), "x: 1\n");
  assert.equal(before.scheme, "spook-target-preview");
  assert.equal(before.authority, after.authority);
  assert.deepEqual([before.path, after.path], ["/before.yaml", "/after.yaml"]);
  assert.doesNotMatch(String(before) + String(after), /light|Replace/);
});

test("every preview gets a fresh id", async () => {
  const { state, previews } = host();

  await previews.show("A", "a", "b");
  await previews.show("A", "a", "b");

  const [first, second] = state.diffs.map((args) => (args[1] as Uri).authority);
  assert.notEqual(first, second);
});

test("clear and disposal invalidate open previews", async () => {
  const { state, previews, read, subscriptions } = host();

  await previews.show("A", "a", "b");
  const [, before, after] = state.diffs[0] as Uri[];
  previews.clear();
  assert.equal(read(before), "");
  assert.equal(read(after), "");
  assert.deepEqual(state.changed, [String(before), String(after)]);

  await previews.show("B", "c", "d");
  const [, later] = state.diffs[1] as Uri[];
  for (const subscription of subscriptions) subscription.dispose();
  assert.equal(read(later), "");
});

test("keeps only the latest previews in memory", async () => {
  const { state, previews, read } = host();

  for (let index = 0; index < 9; index++) {
    await previews.show(String(index), "before " + index, "after " + index);
  }

  const [, oldest] = state.diffs[0] as Uri[];
  const [, second] = state.diffs[1] as Uri[];
  assert.equal(read(oldest), "");
  assert.equal(read(second), "before 1");
});

test("closing a document drops its text", async () => {
  const { state, previews, read } = host();

  await previews.show("A", "a", "b");
  const [, before] = state.diffs[0] as Uri[];
  state.closed({ uri: before });

  assert.equal(read(before), "");
});

test("a failed diff leaves nothing behind", async () => {
  const { state, previews, read } = host();
  state.failure = Error("no editor");
  let captured: Uri[] = [];
  const original = commands.executeCommand;
  commands.executeCommand = async (...args: unknown[]) => {
    captured = args.slice(1, 3) as Uri[];
    return original(...args);
  };

  await assert.rejects(previews.show("A", "a", "b"), /no editor/);

  assert.equal(captured.length, 2);
  for (const uri of captured) assert.equal(read(uri), "");
});
