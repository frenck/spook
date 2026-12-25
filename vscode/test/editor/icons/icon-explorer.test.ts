import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { gallery } from "../../../src/editor/icons/gallery.ts";
import { iconBrowser } from "../../../src/editor/icons/icon-browser.ts";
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
  assert.deepEqual(home.sets, ["custom", "mdi"]);
  assert.equal(home.search("light", "mdi").length, 8500);
  assert.equal(home.search("light").length, 8501);
  assert.equal(home.search("custom:light")[0].id, "custom:desk");
  assert.equal(home.search("lamp-799")[0].id, "mdi:lamp-799");
});

test("show common icons before alphabetical results without displacing exact matches", () => {
  const icons = [
    "mdi:airplane",
    "custom:zzz",
    "mdi:lamp",
    "mdi:home",
    "custom:home-office",
  ].map((id) => ({ id, keywords: [] }));
  const browser = iconBrowser(icons);
  assert.deepEqual(
    browser.search("").map((icon) => icon.id),
    [
      "mdi:home",
      "mdi:lamp",
      "custom:home-office",
      "custom:zzz",
      "mdi:airplane",
    ],
  );
  assert.equal(browser.search("home-office")[0].id, "custom:home-office");
  assert.equal(browser.search("home", "custom")[0].id, "custom:home-office");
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
      registerWebviewViewProvider:(name,provider)=>window.provider=provider,
      activeColorTheme:{kind:1},
      onDidChangeActiveColorTheme:()=>({dispose(){}}),
      showInformationMessage:msg=>warnings.push(msg),
      setStatusBarMessage:()=>{},
    };
    export const Uri={joinPath:(...parts)=>parts.join("/")};
    export const ColorThemeKind={}, ViewColumn={Active:-1};
    export class Range {constructor(start,end){this.start=start;this.end=end}}
  `);
  const mock = await import(api);
  mock.copied.length = mock.warnings.length = 0;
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
  const context = {
    subscriptions: [],
    extensionUri: "extension",
  } as unknown as ExtensionContext;
  const view = registerIconExplorer(context, async () => ({
    data: linked,
    text: "",
    start: 0,
    current: () => true,
  }));
  const messages: { type: string; generation: number; filters?: unknown }[] =
    [];
  let receive!: (message: unknown) => Promise<void>;
  const sidebar = {
    visible: true,
    onDidDispose: () => ({ dispose() {} }),
    onDidChangeVisibility: () => ({ dispose() {} }),
    webview: {
      cspSource: "vscode-resource:",
      asWebviewUri: (uri: string) => uri,
      postMessage: async (message: (typeof messages)[number]) => {
        messages.push(message);
        return true;
      },
      onDidReceiveMessage: (handler: typeof receive) => {
        receive = handler;
        return { dispose() {} };
      },
    },
  };
  await mock.window.provider.resolveWebviewView(sidebar);
  const tabMessages: typeof messages = [];
  let tabReceive!: typeof receive;
  const panel = {
    visible: true,
    active: true,
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: () => ({ dispose() {} }),
    reveal() {
      this.active = true;
    },
    webview: {
      ...sidebar.webview,
      html: "",
      postMessage: async (message: (typeof messages)[number]) => {
        tabMessages.push(message);
        return true;
      },
      onDidReceiveMessage(handler: typeof receive) {
        tabReceive = handler;
        return { dispose() {} };
      },
    },
  };
  mock.window.createWebviewPanel = () => panel;
  return {
    open: mock.handlers.get("spook.openIconBrowser"),
    panel,
    tabMessages,
    tabReceive: (message: unknown) => tabReceive(message),
    window: mock.window,
    copied: mock.copied,
    warnings: mock.warnings,
    messages,
    receive,
    connect(data: Partial<HomeData>, home = "https://home.example/") {
      void view.connect({ home, name: "Home" } as Remote, data as HomeData);
    },
    link(data: Partial<HomeData>) {
      linked = data as HomeData;
    },
  };
}

test("only insert into an icon value linked to the active home", async () => {
  const { receive, messages, connect, link, window, copied, warnings } =
    await host();
  const first = { iconCatalog: async () => [] };
  const second = {
    iconCatalog: async () => [{ id: "phu:lamp", keywords: ["desk"] }],
    icons: async () => new Map([["phu:lamp", "M1 0L2 2Z"]]),
  };
  connect(second);
  await receive({ type: "ready" });
  assert.equal(messages[0].type, "reset");
  const generation = messages[0].generation;
  await receive({
    type: "search",
    generation,
    request: 1,
    query: "desk",
    set: "",
  });
  const copy = { type: "copy", generation, id: "phu:lamp" };
  const insert = { ...copy, type: "insert" };
  await receive(copy);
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
  await receive(insert);
  assert.equal(warnings.length, 1);
  assert.equal(text, "icon: 'mdi:lamp' # keep");
  link(second);
  await receive(insert);
  assert.equal(text, "icon: 'phu:lamp' # keep");
  connect(first);
  await receive(copy);
  assert.deepEqual(copied, ["phu:lamp"]);
});

test("the Icons tab has independent results and inserts only into its original home and cursor", async () => {
  const {
    open,
    panel,
    tabReceive,
    tabMessages,
    messages,
    receive,
    connect,
    link,
    window,
    copied,
  } = await host();
  const data = {
    iconCatalog: async () => [{ id: "mdi:lamp", keywords: [] }],
  };
  link(data);
  connect(data);
  await receive({ type: "ready" });
  await receive({
    ...search,
    generation: messages[0].generation,
    query: "lamp",
    set: "mdi",
  });
  const edits: string[] = [];
  const original = {
    document: {
      version: 1,
      getText: () => "icon: mdi:home",
      offsetAt: Number,
      positionAt: Number,
    },
    selections: [{}],
    selection: { active: 10, start: 10, end: 10, isEqual: () => true },
    async edit(fn: (builder: unknown) => void) {
      fn({ replace: (_: unknown, id: string) => edits.push(id) });
      return true;
    },
  };
  window.activeTextEditor = original;
  window.showTextDocument = async () => (window.activeTextEditor = original);
  open();
  window.activeTextEditor = undefined;
  assert.match(panel.webview.html, /class="expanded"/);
  assert.match(panel.webview.html, /base-uri 'none'/);
  assert.match(panel.webview.html, /form-action 'none'/);
  assert.match(panel.webview.html, /default-src 'none'/);
  await tabReceive({ type: "ready" });
  const generation = tabMessages.find((m) => m.type === "reset")!.generation;
  await tabReceive({ ...search, generation });
  assert.deepEqual(tabMessages.find((m) => m.type === "reset")?.filters, {
    query: "lamp",
    set: "mdi",
  });
  assert.equal(messages.length, 2);
  const copy = { type: "copy", generation, id: "mdi:lamp" };
  await tabReceive(copy);
  assert.deepEqual(copied, ["mdi:lamp"]);
  const insert = { ...copy, type: "insert" };
  await tabReceive(insert);
  assert.deepEqual(edits, ["mdi:lamp"]);
  original.document.version++;
  await tabReceive(insert);
  connect(data);
  await tabReceive(insert);
  await tabReceive(copy);
  assert.deepEqual(edits, ["mdi:lamp"]);
  assert.deepEqual(copied, ["mdi:lamp"]);
});

const search = {
  type: "search",
  generation: 1,
  query: "",
  set: "",
  request: 1,
};
const more = { type: "more", generation: 1, request: 1, offset: 64 };

test("the same home that is back keeps the filters, another home does not", async () => {
  const { receive, messages, connect } = await host();
  const data = { iconCatalog: async () => [] };
  connect(data);
  await receive({ type: "ready" });
  const home = () => (messages.at(-1) as unknown as { home: string }).home;
  const first = home();
  connect(data);
  await receive({ type: "ready" });
  assert.equal(home(), first);
  connect(data, "https://other.example/");
  await receive({ type: "ready" });
  assert.notEqual(home(), first);
});

function model(data: Partial<HomeData>) {
  const messages: unknown[] = [];
  const view = gallery(data as HomeData, true, 1, (message) =>
    messages.push(message),
  );
  return { ...view, messages };
}

test("draw only requested rows and reject malformed, duplicate or skipped requests", async () => {
  const icons = Array.from({ length: 70 }, (_, i) => ({
    id: "mdi:lamp-" + i,
    keywords: [],
  }));
  const calls: string[][] = [];
  const view = model({
    iconCatalog: async () => icons,
    icons: async (ids) => {
      calls.push(ids);
      return new Map();
    },
  });
  await view.load(false);
  assert.equal(calls.length, 0);
  for (const invalid of [
    null,
    [],
    { ...search, query: "a".repeat(201) },
    { ...search, query: 2 },
    { ...search, set: "missing" },
    { ...search, request: 1.5 },
    { ...search, request: -1 },
    { ...search, generation: 0 },
    { ...search, extra: "unexpected" },
  ])
    await view.receive(invalid);
  assert.equal(calls.length, 0);
  await Promise.all([view.receive(search), view.receive(more)]);
  assert.deepEqual(
    calls.map((ids) => ids.length),
    [64],
  );
  const last = { type: "insert", generation: 1, id: "mdi:lamp-9" };
  assert.equal(await view.receive(last), undefined);
  await view.receive(search);
  await view.receive({ ...more, offset: 65 });
  await view.receive({ ...more, request: 2 });
  await Promise.all([view.receive(more), view.receive(more)]);
  await view.receive({ ...more, offset: 70 });
  assert.deepEqual(
    calls.map((ids) => ids.length),
    [64, 6],
  );
  assert.deepEqual(calls.flat(), icons.map((icon) => icon.id).sort());
  assert.deepEqual(await view.receive(last), { type: "insert", id: last.id });
  assert.equal(await view.receive({ ...last, generation: 0 }), undefined);
  assert.equal(await view.receive({ ...last, id: "mdi:bogus" }), undefined);
  assert.equal(await view.receive({ ...last, extra: "data" }), undefined);
  await view.receive({ ...search, request: 2, query: "zzz" });
  assert.equal(await view.receive(last), undefined);
  assert.deepEqual(view.messages.at(-1), {
    type: "results",
    generation: 1,
    request: 2,
    offset: 0,
    total: 0,
    countLabel: "0 icons",
    items: [],
  });
});

test("ignore late drawings after a search or disposal and return only safe previews", async () => {
  let finish!: (value: Map<string, unknown>) => void;
  const drawings = new Promise<Map<string, unknown>>((resolve) => {
    finish = resolve;
  });
  const view = model({
    iconCatalog: async () => [
      { id: "mdi:lamp", keywords: [] },
      { id: "phu:desk", keywords: ["lamp"], secret: 123 },
      { id: "phu:other", keywords: [] },
    ],
    icons: async (ids) =>
      ids.includes("mdi:lamp")
        ? drawings
        : new Map([
            ["phu:desk", "M1 0L2 2Z"],
            ["phu:other", "<script>"],
          ]),
  });
  await view.load(false);
  const old = view.receive(search);
  await view.receive({ ...search, request: 2, set: "phu" });
  await view.receive(search);
  finish(new Map());
  await old;
  assert.equal(view.messages.length, 2);
  const result = view.messages[1] as { items: { image: string }[] };
  const image = result.items[0].image;
  assert.match(image, /^data:image\/svg/);
  assert.match(atob(image.split(",")[1]), /width="48" height="48"/);
  assert.deepEqual(result, {
    type: "results",
    generation: 1,
    request: 2,
    total: 2,
    countLabel: "2 icons",
    offset: 0,
    items: [
      { id: "phu:desk", keywords: ["lamp"], image },
      { id: "phu:other", keywords: [] },
    ],
  });
  const copy = { type: "copy", generation: 1, id: "phu:desk" };
  assert.deepEqual(await view.receive(copy), { type: "copy", id: copy.id });
  const pending = view.receive({ ...search, request: 3 });
  view.dispose();
  await pending;
  assert.equal(await view.receive(copy), undefined);
  assert.equal(view.messages.length, 2);
});

test("report unavailable catalogs and ignore stale refreshes", async () => {
  for (const [data, expected] of [
    [{}, /newer Spook/],
    [{ iconCatalog: async () => [] }, /no icons/],
    [
      {
        iconCatalog: async () => {
          throw new Error("secret");
        },
      },
      /Refresh/,
    ],
  ] as const) {
    const view = model(data);
    await view.load(false);
    assert.match((view.messages[0] as { message: string }).message, expected);
  }
  const view = model({
    iconCatalog: async (force) =>
      force ? [{ id: "mdi:home", keywords: [] }] : [],
  });
  await Promise.all([view.load(false), view.load(true)]);
  assert.deepEqual(view.messages, [
    {
      type: "reset",
      generation: 1,
      home: "1",
      sets: ["mdi"],
      message: undefined,
    },
  ]);
});
