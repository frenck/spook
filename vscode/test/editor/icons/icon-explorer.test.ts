import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import {
  iconBrowser,
  iconPages,
} from "../../../src/editor/icons/icon-browser.ts";
import { loadCatalog } from "../../../src/editor/icons/icon-catalog.ts";

test("large sets keep all matches accessible without exceeding the drawing limit", () => {
  const icons = Array.from({ length: 8500 }, (_, i) => ({
    id: "mdi:lamp-" + i,
    keywords: ["light"],
  }));
  const home = iconBrowser([
    ...icons,
    { id: "custom:desk", keywords: ["light"] },
  ]);
  assert.deepEqual(
    home.sets.map((group) => [group.label, group.choices.length]),
    [
      ["custom", 1],
      ["mdi", 8500],
    ],
  );
  const pages = iconPages(home.sets[1].choices);
  assert.ok(pages.every((page) => page.choices.length <= 64));
  assert.deepEqual(
    pages.flatMap((page) => page.choices),
    home.sets[1].choices,
  );
  const hits = home.search("light");
  assert.equal(hits.length, 8501);
  assert.equal(iconPages(hits, true)[0].label, "1–64");
  assert.equal(home.search("custom:light")[0].id, "custom:desk");
  assert.equal(home.search("lamp-799")[0].id, "mdi:lamp-799");
});

test("refresh updates the shared catalog used by completions", async () => {
  let count = 0;
  const catalog = loadCatalog({
    async request<T>() {
      return { ["my:icon" + ++count]: [] } as T;
    },
  });
  assert.equal((await catalog())[0].id, "my:icon1");
  assert.equal((await catalog(true))[0].id, "my:icon2");
  assert.equal((await catalog())[0].id, "my:icon2");
});

async function host() {
  const api =
    "data:text/javascript," +
    encodeURIComponent(`
    export const handlers = new Map(), copied=[], warnings=[];
    export const commands={
      registerCommand:(name,fn)=>handlers.set(name,fn),
      executeCommand:async()=>{},
    };
    export const env={clipboard:{writeText:async id=>copied.push(id)}};
    export const window={
      createTreeView:(name,options)=>window.view={name,...options},
      showInformationMessage:msg=>warnings.push(msg),
      setStatusBarMessage:()=>{},
    };
    export const workspace={},FileType={}, Uri={parse:value=>value};
    export const TreeItemCollapsibleState={Collapsed:1}, ColorThemeKind={};
    export class Range {constructor(start,end){this.start=start;this.end=end}}
    export class TreeItem {constructor(label){this.label=label}}
    export class ThemeIcon {}
    export class EventEmitter {fire(){}}
    export class FileSystemError {}
    export class MarkdownString {}
  `);
  const mock = await import(api);
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "vscode"
        ? { url: api, shortCircuit: true }
        : next(name, context);
    },
  });
  const { registerIconExplorer } =
    await import("../../../src/editor/icons/icon-explorer.ts").finally(() =>
      hooks.deregister(),
    );
  let linked: HomeData | undefined;
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const view = registerIconExplorer(context, async () => ({
    data: linked,
    text: "",
    start: 0,
    current: () => true,
  }));
  const run = (command: string, ...args: unknown[]) =>
    mock.handlers.get("spook." + command)(...args);
  return {
    ...mock,
    provider: mock.window.view.treeDataProvider,
    run,
    connect(data: Partial<HomeData>) {
      view.connect({} as Remote, data as HomeData);
    },
    link(data: Partial<HomeData>) {
      linked = data as HomeData;
    },
  };
}

test("draw only an expanded page and discard stale pages, commands and edits across homes", async () => {
  const { provider, run, connect, link, window, copied, warnings } =
    await host();
  const calls: string[][] = [];
  let finish!: (value: Map<string, unknown>) => void;
  const old = new Promise<Map<string, unknown>>((resolve) => {
    finish = resolve;
  });
  const first = {
    iconCatalog: async () =>
      Array.from({ length: 70 }, (_, i) => ({
        id: "mdi:lamp-" + i,
        keywords: [],
      })),
    icons: async (ids: string[]) => {
      calls.push(ids);
      return old;
    },
  };
  connect(first);
  const [set] = await provider.getChildren();
  const pages = await provider.getChildren(set);
  assert.equal(calls.length, 0);
  const pending = provider.getChildren(pages[0]);
  assert.equal(calls[0].length, 64);
  const second = {
    iconCatalog: async () => [{ id: "phu:lamp", keywords: ["desk"] }],
    icons: async () => new Map([["phu:lamp", "M1 0L2 2Z"]]),
  };
  connect(second);
  finish(new Map());
  assert.deepEqual(await pending, []);
  assert.deepEqual(await provider.getChildren(pages[1]), []);
  window.showInputBox = async () => "desk";
  await run("filterIcons");
  const [leaf] = await provider.getChildren();
  assert.equal(leaf.id, "phu:lamp");
  assert.match(provider.getTreeItem(leaf).iconPath.light, /^data:image\/svg/);
  await run("copyIconId", leaf);
  assert.deepEqual(copied, ["phu:lamp"]);
  let text = "icon: 'mdi:lamp' # keep";
  window.activeTextEditor = {
    document: { getText: () => text, offsetAt: Number, positionAt: Number },
    selections: [{}],
    selection: { active: 10, start: 10, end: 10, isEqual: () => true },
    async edit(fn: (builder: unknown) => void) {
      fn({
        replace: (range: { start: number; end: number }, id: string) => {
          text = text.slice(0, range.start) + id + text.slice(range.end);
        },
      });
      return true;
    },
  };
  link(first);
  await run("insertIcon", leaf);
  assert.equal(warnings.length, 1);
  assert.equal(text, "icon: 'mdi:lamp' # keep");
  link(second);
  await run("insertIcon", leaf);
  assert.equal(text, "icon: 'phu:lamp' # keep");
  connect(first);
  await run("copyIconId", leaf);
  assert.deepEqual(copied, ["phu:lamp"]);

  window.showInputBox = async () => "lamp";
  await run("filterIcons");
  const hits = await provider.getChildren();
  assert.equal(hits[0].id, "mdi:lamp-0");
  assert.equal(hits[64].label, "65–70");
  assert.equal(calls.length, 2);
  assert.equal((await provider.getChildren(hits[64])).length, 6);
  assert.deepEqual(
    calls.map((ids) => ids.length),
    [64, 64, 6],
  );
});
