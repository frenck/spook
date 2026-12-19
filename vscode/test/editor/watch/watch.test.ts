import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, TreeItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={}, commands={}, workspace={}, languages={}, env={}, Uri={}, ColorThemeKind={}, TreeItemCollapsibleState={};
  export class ThemeIcon {}
  export class DocumentDropEdit {}
  export class DataTransferItem {}
  export class TreeItem { constructor(label){ this.label=label } }
  export class MarkdownString {
    appendText(){ return this }
    appendMarkdown(){ return this }
  }
  export class EventEmitter {
    event = listener => { this.listener=listener };
    fire(value){this.listener?.(value)}
    dispose(){}
  }
`);
const { window, commands, workspace } = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { registerWatch } = await import("../../../src/editor/watch/watch.ts");
const { entityTree } =
  await import("../../../src/editor/explore/tree/entity-tree.ts");
hooks.deregister();

function host() {
  const storage = new Map<string, unknown>();
  const context = {
    subscriptions: [],
    globalState: {
      get: (key: string) => storage.get(key),
      update: (key: string, value: unknown) => storage.set(key, value),
    },
  } as unknown as ExtensionContext;
  let provider!: {
    getChildren(): unknown[];
    getTreeItem(row: unknown): Promise<TreeItem>;
  };
  let visibility!: () => void;
  const view = {
    visible: false,
    onDidChangeVisibility(run: () => void) {
      visibility = run;
    },
  };
  window.createTreeView = (
    name: string,
    options: { treeDataProvider: typeof provider },
  ) => {
    if (name === "spook.entities") return { ...view };
    provider = options.treeDataProvider;
    return view;
  };
  const handlers: Record<string, (row?: unknown) => Promise<void>> = {};
  commands.registerCommand = (name: string, run: (typeof handlers)[string]) => {
    handlers[name] = run;
  };
  commands.executeCommand = () => {};
  const tree = entityTree(context);
  const feeds: {
    send: (event: unknown) => void;
    stopped: boolean;
    type: string;
    fields: unknown;
  }[] = [];
  let active: Remote;
  const text = "{{ states('light.hall') }}";
  workspace.isTrusted = true;
  window.activeTextEditor = {
    document: { uri: { path: "/test.yaml" }, offsetAt: (n: number) => n },
    selection: { start: 0, end: text.length, isEqual: () => true },
  };
  window.showInformationMessage = () => "Watch";
  const watch = registerWatch(
    context,
    () => active,
    tree,
    async () => ({ text, start: 0, current: () => true, data: {} as HomeData }),
  );
  function connect(home: string) {
    active = {
      home,
      name: home,
      client: {
        async subscribe(
          type: string,
          fields: unknown,
          send: (event: unknown) => void,
        ) {
          const feed = { type, fields, send, stopped: false };
          feeds.push(feed);
          return () => {
            feed.stopped = true;
          };
        },
      },
    } as unknown as Remote;
    tree.connect(active);
    watch.update(active);
  }
  connect("house");
  return {
    tree,
    connect,
    feeds,
    storage,
    provider,
    handlers,
    visible(value: boolean) {
      view.visible = value;
      visibility();
    },
  };
}

test("Watch shares the entity pins, scopes navigation to the home, and pauses while hidden", async () => {
  const h = host();
  const ids = ["script.leave", "automation.porch"];
  for (const id of ids) await h.tree.watched.toggle(id);
  assert.equal(h.feeds.length, 0);
  h.visible(true);
  const [feed] = h.feeds;
  assert.deepEqual(feed.fields, { entity_ids: ids });
  const [script, automation] = h.provider.getChildren();
  assert.equal(
    (await h.provider.getTreeItem(script)).description,
    "connecting",
  );
  feed.send({
    a: { "script.leave": { s: "off" }, "automation.porch": { s: "on" } },
  });
  const item = await h.provider.getTreeItem(script);
  assert.equal(item.description, "off");
  assert.equal((await h.provider.getTreeItem(automation)).description, "on");
  const [generation, id] = item.command!.arguments!;
  assert.equal(h.tree.clicked(generation, id)?.id, ids[0]);
  h.visible(false);
  assert.ok(feed.stopped);
  h.connect("apartment");
  assert.equal(h.tree.clicked(generation, id), undefined);
  assert.deepEqual(h.provider.getChildren(), []);
  h.connect("house");
  await h.handlers["spook.removeWatch"](script);
  assert.deepEqual(h.tree.watched.ids(), ids);
  const [restored] = h.provider.getChildren();
  await Promise.all(
    [1, 2].map(() => h.handlers["spook.removeWatch"](restored)),
  );
  assert.deepEqual(h.tree.watched.ids(), [ids[1]]);
});

test("selected templates require trust and consent, never persist, and discard late results", async () => {
  const h = host();
  const add = h.handlers["spook.watchTemplate"];
  workspace.isTrusted = false;
  await add();
  workspace.isTrusted = true;
  window.activeTextEditor.document.uri.path = "/secrets.yaml";
  await add();
  window.activeTextEditor.document.uri.path = "/script.yaml";
  window.showInformationMessage = () => undefined;
  await add();
  assert.deepEqual(h.provider.getChildren(), []);
  window.showInformationMessage = () => "Watch";
  await add();
  await add();
  assert.equal(h.storage.size, 0);
  assert.equal(h.feeds.length, 0);
  h.visible(true);
  assert.equal(h.feeds.length, 1);
  const [feed] = h.feeds;
  assert.equal(feed.type, "render_template");
  const [row] = h.provider.getChildren();
  feed.send({ result: "on" });
  assert.equal((await h.provider.getTreeItem(row)).description, "on");
  h.visible(false);
  assert.ok(feed.stopped);
  h.visible(true);
  feed.send({ result: "stale" });
  assert.equal((await h.provider.getTreeItem(row)).description, "Connecting…");
  h.connect("other");
  assert.ok(h.feeds[1].stopped);
  assert.deepEqual(h.provider.getChildren(), []);
  h.connect("house");
  assert.deepEqual(h.provider.getChildren(), []);
});
