import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { Uri } from "vscode";

import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { Texts } from "../../../src/editor/summary/above.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // The place above a difference.
  export const commands = {}, comments = {}, env = {}, window = {}, workspace = {};
  export const CommentMode = {Editing: 0, Preview: 1};
  export const CommentThreadState = {Unresolved: 0, Resolved: 1};
  export const CommentThreadCollapsibleState = {Collapsed: 0, Expanded: 1};
  export const ViewColumn = {}, Uri = {}, EventEmitter = class {}, FileSystemError = {};
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class TabInputTextDiff {constructor(original, modified){this.original=original;this.modified=modified}}
`);
const {
  commands,
  comments,
  window,
  workspace,
  TabInputText,
  TabInputTextDiff,
} = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { registerSummary } =
  await import("../../../src/editor/summary/above.ts");
hooks.deregister();

type Thread = {
  uri: Uri;
  label?: string;
  comments: { author: { name: string }; body: string }[];
  contextValue?: string;
  canReply?: boolean;
};
type Listener<T = unknown> = (event: T) => void;

const saved = "spook-saved://a" as unknown as Uri;
const draft = "spook://a" as unknown as Uri;
const none = "triggers: []\nactions: []\n";
const uses = (id: string) =>
  `triggers: []\nactions:\n  - action: light.turn_on\n    target:\n      entity_id: ${id}\n`;

function setup(t: TestContext) {
  t.mock.timers.enable({
    apis: ["setTimeout", "Date"],
    now: 1_700_000_000_000,
  });
  const threads = new Set<Thread>();
  let made = 0;
  comments.createCommentController = () => ({
    createCommentThread(uri: Uri, range: unknown) {
      assert.equal(range, undefined);
      made++;
      const thread = {
        uri,
        comments: [],
        dispose: () => threads.delete(thread),
      };
      threads.add(thread);
      return thread;
    },
    dispose() {},
  });

  let run!: (thread?: unknown) => Promise<void>;
  commands.registerCommand = (_: string, handler: typeof run) => {
    run = handler;
    return { dispose() {} };
  };

  type Tab = { input: unknown };
  type Group = { tabs: Tab[]; activeTab?: Tab };
  const groups: Group[] = [{ tabs: [] }, { tabs: [] }];
  let changedTabs!: Listener<{ closed: Tab[] }>;
  window.tabGroups = {
    all: groups,
    onDidChangeTabs(listener: typeof changedTabs) {
      changedTabs = listener;
      return { dispose() {} };
    },
    onDidChangeTabGroups: () => ({ dispose() {} }),
  };
  function open(input: unknown, group = 0) {
    const tab = { input };
    groups[group].tabs.push(tab);
    groups[group].activeTab = tab;
    changedTabs({ closed: [] });
    return tab;
  }
  function close(tab: Tab, group = 0) {
    const { tabs } = groups[group];
    tabs.splice(tabs.indexOf(tab), 1);
    groups[group].activeTab = tabs.at(-1);
    changedTabs({ closed: [tab] });
  }

  const document = { uri: draft, text: none, getText: () => document.text };
  workspace.textDocuments = [document];
  let edited!: Listener;
  workspace.onDidChangeTextDocument = (listener: Listener) => {
    edited = listener;
    return { dispose() {} };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  async function type(text: string) {
    document.text = text;
    edited({ document, contentChanges: [{}] });
    t.mock.timers.tick(500);
    await flush();
  }

  const registry = targetRegistry({
    entities: [
      { id: "light.hall", name: "Hall light" },
      { id: "light.kitchen", name: "Kitchen light" },
    ],
    devices: [],
    areas: [],
    floors: [],
    labels: [],
  });
  const home = {
    asked: 0,
    connected: true,
    answer: async (): Promise<unknown> => ({ registry, states: new Map() }),
  };
  const data = {
    inventory() {
      home.asked++;
      return home.answer();
    },
  } as unknown as HomeData;

  const summary = registerSummary();
  async function compare(after: string, more: Partial<Texts> = {}) {
    document.text = after;
    const show = await summary.prepare({
      before: none,
      after,
      shape: { kind: "automation" },
      home: () => (home.connected ? data : undefined),
      ...more,
    });
    const tab = open(new TabInputTextDiff(saved, draft));
    show(saved, draft);
    return tab;
  }
  const only = () => {
    assert.equal(threads.size, 1);
    return [...threads][0];
  };
  const lines = () => only().comments[0].author.name.split("\n");
  return {
    summary,
    compare,
    threads,
    only,
    lines,
    type,
    open,
    close,
    home,
    flush,
    made: () => made,
    run: (thread?: unknown) => run(thread),
    timers: t.mock.timers,
    document,
  };
}

test("the summary is there when the difference opens, and leaves with it", async (t) => {
  const { compare, only, lines, close, threads } = setup(t);
  const tab = await compare(uses("light.hall"));
  assert.deepEqual(lines(), ["Added: 1 action", "New: Hall light"]);
  const { label, canReply, comments, uri } = only();
  assert.equal(label, "Summary by Spook");
  assert.equal(canReply, false);
  // Text here would open the Comments panel.
  assert.equal(comments[0].body, "");
  assert.equal(uri, draft);
  close(tab);
  assert.equal(threads.size, 0);
});

test("it follows what somebody types, half a second later", async (t) => {
  const { compare, lines, type, only, made } = setup(t);
  await compare(uses("light.hall"));
  const thread = only();
  await type(uses("light.kitchen"));
  assert.deepEqual(lines(), ["Added: 1 action", "New: Kitchen light"]);
  await type(none);
  assert.deepEqual(lines(), ["Nothing changed"]);
  assert.equal(only(), thread);
  assert.equal(made(), 1);
});

test("a mistake halfway keeps what was there, and says from when it is", async (t) => {
  const { compare, lines, type, only } = setup(t);
  await compare(uses("light.hall"));
  const before = lines();
  await type("actions: [");
  assert.deepEqual(lines(), before);
  assert.match(only().label!, /from before the mistake in the YAML$/);
  await type(uses("light.kitchen"));
  assert.equal(only().label, "Summary by Spook");
});

test("a mistake from the start is no summary", async (t) => {
  const { compare, lines, type, only } = setup(t);
  await compare("actions: [");
  assert.match(lines().join(), /^No summary: .* mistake in its YAML\.$/);
  await type("actions: [[");
  assert.match(lines().join(), /^No summary: .* mistake in its YAML\.$/);
  assert.equal(only().label, "Summary by Spook");
});

test("a lost connection moves nothing, and an edit after it says so", async (t) => {
  const { summary, compare, lines, type, only, home } = setup(t);
  await compare(uses("light.hall"));
  const thread = only();
  const before = lines();
  home.connected = false;
  summary.changeHome(true);
  assert.equal(only(), thread);
  assert.deepEqual(lines(), before);

  await type(uses("light.kitchen"));
  assert.equal(lines()[1], "New: Kitchen light");
  assert.match(lines()[2], /^Not checked: what changed in your home since \d/);

  home.connected = true;
  summary.changeHome(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lines(), ["Added: 1 action", "New: Kitchen light"]);
});

test("no connection and no answer are two different things", async (t) => {
  const { compare, lines, home, close } = setup(t);
  home.connected = false;
  close(await compare(uses("light.hall")));
  await compare(uses("light.hall"));
  assert.match(lines()[2], /because there is no connection$/);
  home.connected = true;
  home.answer = async () => Promise.reject(new Error("no"));
  await compare(uses("light.hall"));
  assert.match(lines()[2], /because Spook could not read it$/);
});

test("signing out takes the names of the home, not what somebody wrote", async (t) => {
  const { summary, compare, lines, threads, home, flush } = setup(t);
  await compare(uses("light.hall"));
  home.connected = false;
  summary.changeHome(false);
  assert.equal(threads.size, 0);
  await flush();
  assert.equal(lines()[1], "New: light.hall");
});

test("a home that is slow does not keep the difference closed", async (t) => {
  const { compare, lines, threads, home, timers, flush } = setup(t);
  let answer!: (value: unknown) => void;
  const ready = await home.answer();
  home.answer = () => new Promise((resolve) => (answer = resolve));
  const opening = compare(uses("light.hall"));
  timers.tick(1000);
  await opening;
  assert.equal(threads.size, 0);
  answer(ready);
  await flush();
  assert.equal(lines()[1], "New: Hall light");
});

test("a small change does not ask the home", async (t) => {
  const { compare, home } = setup(t);
  await compare("triggers: []\nactions:\n  - delay: 5\n");
  assert.equal(home.asked, 0);
});

test("the same difference twice has one summary", async (t) => {
  const { compare, threads, lines, close } = setup(t);
  const tab = await compare(uses("light.hall"));
  await compare(uses("light.kitchen"));
  assert.equal(threads.size, 1);
  assert.equal(lines()[1], "New: Kitchen light");
  close(tab);
  assert.equal(threads.size, 1);
});

test("the draft in its own tab is left alone", async (t) => {
  const { compare, threads, only, open, close } = setup(t);
  await compare(uses("light.hall"));
  // Next to it, the lines go to the other side of the difference.
  const beside = open(new TabInputText(draft), 1);
  assert.equal(only().uri, saved);
  close(beside, 1);
  assert.equal(only().uri, draft);
  // In front of it, there is no difference to say anything about.
  const front = open(new TabInputText(draft));
  assert.equal(threads.size, 0);
  close(front);
  assert.equal(only().uri, draft);
});

test("only what differs can be tried, and only when somebody asks", async (t) => {
  const { compare, only, type, run } = setup(t);
  let tried = 0;
  await compare(uses("light.hall"), {
    async tryNow() {
      tried++;
    },
  });
  assert.equal(only().contextValue, "canTry");
  assert.equal(tried, 0);
  await run(only());
  assert.equal(tried, 1);
  await run();
  assert.equal(tried, 1);
  await type("actions: [");
  assert.equal(only().contextValue, undefined);
  await type(uses("light.kitchen"));
  assert.equal(only().contextValue, "canTry");
  await type(none);
  assert.equal(only().contextValue, undefined);
});
