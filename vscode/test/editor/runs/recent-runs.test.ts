import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { ExtensionContext, TreeItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { knowSavedHomes } from "../../../src/connection/home-name.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},window={},Uri={},ProgressLocation={},workspace={};
  export const TreeItemCollapsibleState={None:0,Collapsed:1,Expanded:2};
  export class EventEmitter {
    event=listener=>this.listener=listener;
    fire(value){this.listener(value)}
    dispose(){}
  }
  export class TreeItem{constructor(label,state=0){this.label=label;this.collapsibleState=state}}
  export class ThemeIcon{constructor(id){this.id=id}}
  export class Selection{}
  export class WorkspaceEdit{}
`);
const { window, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerRecentRuns } =
  await import("../../../src/editor/runs/recent-runs.ts").finally(() =>
    hooks.deregister(),
  );

type Row = { kind: string } & Record<string, any>;
type Entry = Record<string, unknown>;

const now = Date.parse("2026-03-01T18:00:00Z");

function entry(name: string, minutes: number, more: Entry = {}): Entry {
  const [domain] = name.split(".");
  return {
    domain,
    item_id: name + "/key",
    entity_id: name,
    run_id: name + minutes,
    timestamp: { start: new Date(now - minutes * 60_000).toISOString() },
    script_execution: "finished",
    ...more,
  };
}

function host(t: TestContext, { capabilities = ["recent.runs"] } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const calls: [string, Entry][] = [];
  const changes: unknown[] = [];
  const done: unknown[][] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const handlers = new Map<string, (event: unknown) => void>();
  const messages: string[] = [];
  commands.registerCommand = (name: string, run: () => void) => {
    commands[name] = run;
    return { dispose() {} };
  };
  commands.executeCommand = (name: string) => done.push([name]);
  window.setStatusBarMessage = (text: string) => messages.push(text);
  window.showErrorMessage =
    window.showWarningMessage =
    window.showInformationMessage =
      async (text: string) => void messages.push(text);
  window.withProgress = () => {};

  let released = 0;
  let children!: (row?: Row) => Promise<Row[]> | Row[];
  let item!: (row: Row) => TreeItem;
  const view = {
    visible: false,
    message: undefined as string | undefined,
    description: undefined as string | undefined,
    onDidExpandElement: (run: any) => handlers.set("expand", run),
    onDidCollapseElement: (run: any) => handlers.set("collapse", run),
    onDidChangeVisibility(run: any) {
      handlers.set("visibility", run);
      return { dispose() {} };
    },
    dispose() {},
  };
  window.createTreeView = (id: string, { treeDataProvider: provider }: any) => {
    assert.equal(id, "spook.recentRuns");
    children = provider.getChildren;
    item = provider.getTreeItem;
    provider.onDidChangeTreeData((row: unknown) => changes.push(row));
    return view;
  };

  const answer: Entry = { limited: false, runs: [], kept: {} };
  const state = {
    answer,
    failing: false,
    ownersFail: false,
    timeZone: undefined as string | undefined,
    owners: [] as Entry[],
  };
  const remote = (home = "https://home.example/") =>
    ({
      home,
      name: "Home",
      get timeZone() {
        return state.timeZone;
      },
      client: {
        result: { capabilities: [...capabilities, "editor.ownership"] },
        async request(type: string, fields: Entry) {
          calls.push([type, fields]);
          if (type === "spook/editor/ownership") {
            if (state.ownersFail) throw new Error("private");
            return state.owners;
          }
          if (state.failing) throw new Error("private");
          return structuredClone(state.answer);
        },
        async subscribe(_: string, fields: Entry, listener: any) {
          listeners.set(String(fields.event_type), listener);
          return () => released++;
        },
      },
    }) as unknown as Remote;

  let current: Remote | undefined = remote();
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const update = registerRecentRuns(
    context,
    () => current,
    (id) => (id === "automation.hall" ? "Hallway lighting" : undefined),
    async (_, target, inFile) => done.push(["edit", target.id, inFile]),
    async (_, match) => void done.push(["open", match.run.id]),
    async (_, target, key, keeps) =>
      void done.push(["keep", target.id, key, keeps]),
  );
  update();

  return {
    state,
    calls,
    changes,
    done,
    messages,
    view,
    released: () => released,
    reads: () =>
      calls.filter(([type]) => type === "spook/editor/recent_runs").length,
    children: async (row?: Row) => await children(row),
    item,
    async labels(row?: Row) {
      return (await children(row)).map((next) => {
        const { label, description } = item(next);
        return [label, description].filter(Boolean).join(" | ");
      });
    },
    async visible(visible = true) {
      view.visible = visible;
      handlers.get("visibility")!({ visible });
      await flush();
    },
    expand: (element: Row, open = true) =>
      handlers.get(open ? "expand" : "collapse")!({ element }),
    emit: (type: string) => listeners.get(type)!({ data: {} }),
    async refresh() {
      await commands["spook.refreshRecentRuns"]();
    },
    async tick(ms: number) {
      t.mock.timers.tick(ms);
      await flush();
    },
    drop() {
      const { home, name } = current!;
      current = undefined;
      update({ home, name, since: 0, state: "reconnecting" });
    },
    async back(home?: string) {
      current = remote(home);
      update();
      await flush();
    },
    dispose() {
      for (const { dispose } of context.subscriptions) dispose?.();
    },
    async signOut() {
      current = undefined;
      update();
      await flush();
    },
  };
}

test("one list has the runs of automations and scripts, and folds what repeats", async (t) => {
  const h = host(t);
  h.state.answer = {
    limited: false,
    kept: {},
    runs: [
      entry("automation.hall", 1),
      entry("script.welcome", 2, { script_execution: "error" }),
      entry("automation.hall", 3, { script_execution: "failed_conditions" }),
      entry("automation.hall", 4, { failed: true }),
    ],
  };
  await h.children();
  assert.equal(h.reads(), 0, "Nobody looks, so nothing is read.");

  await h.visible();
  assert.equal(h.reads(), 1);
  const labels = await h.labels();
  assert.match(labels[0], /^Hallway lighting \| 2 times, last at \d/);
  assert.match(labels[1], /^script\.welcome \| Failed · /);
  assert.match(labels[2], /^Hallway lighting \| Failed · /);
  assert.equal(labels[3], "Home Assistant only has the runs it still keeps.");
  assert.equal(labels.length, 4);

  const [fold] = await h.children();
  const spoken = h.item(fold).accessibilityInformation!.label;
  assert.match(spoken, /automation\.hall/);
  assert.match(spoken, /Finished ×1/);
  assert.match(spoken, /Conditions not met ×1/);
});

test("an open fold stays open when somebody refreshes", async (t) => {
  const h = host(t);
  h.state.answer.runs = [
    entry("automation.hall", 2),
    entry("automation.hall", 3),
  ];
  await h.visible();
  const [fold] = await h.children();
  assert.equal(h.item(fold).collapsibleState, 1);
  h.expand(fold);
  h.state.answer.runs = [
    entry("automation.hall", 1),
    ...(h.state.answer.runs as Entry[]),
  ];
  await h.refresh();
  const [again] = await h.children();
  assert.equal(h.item(again).collapsibleState, 2);
  assert.equal((await h.children(again)).length, 3);
  assert.equal(h.item(again).id, h.item(fold).id);
});

test("a filter asks the home again, shows that it is on, and tells empty from nothing that matches", async (t) => {
  const h = host(t);
  await h.visible();
  assert.equal(h.view.message, "Home Assistant keeps no runs right now.");

  const offered: string[] = [];
  const choose = (choice: string) => {
    window.showQuickPick = async (items: Entry[]) => {
      offered.push(...items.map(({ label }) => String(label)));
      return items.find((item) => item.choice === choice);
    };
    return commands["spook.filterRecentRuns"]();
  };
  await choose("errors");
  assert.deepEqual(offered, [
    "Everything",
    "Only errors",
    "Only runs a condition stopped",
  ]);
  assert.deepEqual(h.calls.at(-1), [
    "spook/editor/recent_runs",
    { only: "errors" },
  ]);
  assert.equal(h.view.description, "Home · Only errors");
  assert.match(h.view.message!, /^None of the runs .* ended in an error\.$/);
  await choose("conditions");
  assert.match(h.view.message!, /^None of the runs .* by a condition\.$/);

  // Could not read it is a third answer, and keeps what is there.
  h.state.answer.runs = [entry("automation.hall", 1)];
  await choose("all");
  const before = await h.labels();
  h.state.failing = true;
  await h.refresh();
  assert.deepEqual(await h.labels(), before);
  assert.ok(
    h.messages
      .concat(h.view.message ?? "")
      .join()
      .includes("Could"),
  );
});

test("nothing moves when a run starts, and the view says that there is more", async (t) => {
  const h = host(t);
  h.state.answer.runs = [entry("automation.hall", 1)];
  await h.visible();
  const rows = await h.children();
  h.changes.length = 0;
  h.emit("automation_triggered");
  h.emit("script_started");
  await h.tick(120_000);
  assert.equal(h.reads(), 1);
  assert.deepEqual(h.changes, []);
  assert.equal(await h.children(), rows);
  assert.equal(h.view.description, "Home · Refresh for newer runs");
  await h.refresh();
  assert.equal(h.view.description, "Home");
});

test("a run that was still going says how it ended on its own line", async (t) => {
  const h = host(t);
  const running = entry("automation.hall", 1, { state: "running" });
  h.state.answer.runs = [running, entry("script.welcome", 2)];
  await h.visible();
  const [row] = await h.children();
  assert.match((await h.labels())[0], /Running/);
  h.changes.length = 0;

  h.state.answer.runs = [entry("automation.hall", 1)];
  await h.tick(30_000);
  assert.deepEqual(h.calls.at(-1), [
    "spook/editor/recent_runs",
    { domain: "automation", item_id: "automation.hall/key" },
  ]);
  assert.deepEqual(h.changes, [row]);
  assert.match((await h.labels())[0], /Finished/);

  const reads = h.reads();
  await h.tick(90_000);
  assert.equal(h.reads(), reads, "Nothing is going any more.");
});

test("runs of one automation that are still going share one question", async (t) => {
  const h = host(t);
  const going = [1, 2, 3].map((minutes) =>
    entry("automation.hall", minutes, { state: "running" }),
  );
  h.state.answer.runs = going;
  await h.visible();
  const reads = h.reads();

  // The oldest is no longer kept. Nobody can say how that one ended.
  h.state.answer.runs = [entry("automation.hall", 1), going[1]];
  await h.tick(30_000);
  assert.equal(h.reads(), reads + 1);
  const [done, still, gone] = await h.labels();
  assert.match(done, /Finished/);
  assert.match(still, /Running/);
  assert.match(gone, /Unknown outcome/);

  h.state.answer.runs = [];
  await h.tick(30_000);
  await h.tick(90_000);
  assert.equal(h.reads(), reads + 2, "Nothing is going any more.");
});

test("a run that is not in half an answer, or in none, can still be going", async (t) => {
  const h = host(t);
  const running = entry("automation.hall", 1, { state: "running" });
  h.state.answer.runs = [running];
  await h.visible();
  h.state.answer = { limited: true, kept: {}, runs: [] };
  await h.tick(30_000);
  assert.match((await h.labels())[0], /Running/);
  h.state.failing = true;
  await h.tick(30_000);
  assert.match((await h.labels())[0], /Running/);

  h.state.failing = false;
  h.state.answer.runs = [entry("automation.hall", 1)];
  await h.tick(30_000);
  assert.match((await h.labels())[0], /Finished/);
});

test("nothing is asked any more when it stops during an answer", async (t) => {
  const h = host(t);
  h.state.answer.runs = [entry("automation.hall", 1, { state: "running" })];
  await h.visible();
  t.mock.timers.tick(30_000);
  h.dispose();
  await h.tick(0);
  const reads = h.reads();
  await h.tick(120_000);
  assert.equal(h.reads(), reads);
});

test("a hidden view reads nothing and lets go of its events", async (t) => {
  const h = host(t);
  h.state.answer.runs = [entry("automation.hall", 1, { state: "running" })];
  await h.visible();
  await h.visible(false);
  assert.equal(h.released(), 2);
  await h.tick(120_000);
  assert.equal(h.reads(), 1);
});

test("a lost connection keeps the rows, and another home does not see them", async (t) => {
  const h = host(t);
  h.state.answer.runs = [
    entry("automation.hall", 1, { state: "running" }),
    entry("script.welcome", 2),
  ];
  await h.visible();
  const rows = await h.children();
  h.drop();
  assert.equal(await h.children(), rows);
  assert.match((await h.labels())[0], /Was Running/);
  await h.tick(90_000);
  assert.equal(h.reads(), 1);

  await h.back();
  assert.equal(await h.children(), rows);
  assert.equal(h.view.description, "Home · Refresh for newer runs");

  h.state.answer.runs = [];
  await h.back("https://other.example/");
  assert.deepEqual(await h.children(), []);

  h.state.answer.runs = [entry("automation.hall", 1)];
  await h.refresh();
  assert.ok((await h.children()).length);
  await h.signOut();
  assert.deepEqual(await h.children(), []);
});

test("the line below the oldest run of one item says how many are kept", async (t) => {
  const h = host(t);
  h.state.owners = [
    { entity_id: "automation.hall", ownership: "managed" },
    { entity_id: "script.welcome", ownership: "file" },
  ];
  h.state.answer = {
    limited: false,
    kept: { "automation.hall": 5, "script.welcome": 5, "script.full": 100 },
    runs: ["automation.hall", "script.welcome", "script.full"].flatMap(
      (name) => [entry(name, 1), entry(name, 2)],
    ),
  };
  await h.visible();
  const [ours, file, full] = await h.children();

  const keeps = (await h.children(ours)).at(-1)!;
  assert.equal(h.item(keeps).label, "Keep More Runs…");
  assert.equal(
    h.item(keeps).description,
    "Home Assistant keeps the last 5 runs of this automation.",
  );
  await commands["spook.keepMoreRuns"](keeps);
  assert.deepEqual(h.done.pop(), [
    "keep",
    "automation.hall",
    "automation.hall/key",
    5,
  ]);

  // It is set in a file, so that is where the line goes.
  const elsewhere = (await h.children(file)).at(-1)!;
  assert.equal(
    h.item(elsewhere).label,
    "Home Assistant keeps the last 5 runs of this script.",
  );
  assert.match(String(h.item(elsewhere).tooltip), /stored_traces/);
  await commands["spook.keepMoreRuns"](elsewhere);
  assert.equal(h.done.length, 0);
  await commands["spook.editRunDocument"](elsewhere);
  assert.deepEqual(h.done.pop(), ["edit", "script.welcome", true]);

  assert.equal((await h.children(full)).length, 2);
});

test("who owns what is asked again after no answer", async (t) => {
  const h = host(t);
  h.state.owners = [{ entity_id: "automation.hall", ownership: "file" }];
  h.state.ownersFail = true;
  h.state.answer = {
    limited: false,
    kept: { "automation.hall": 5 },
    runs: [entry("automation.hall", 1), entry("automation.hall", 2)],
  };
  await h.visible();
  const [fold] = await h.children();
  assert.equal((await h.children(fold)).length, 2);

  // Not opened as if Home Assistant manages it.
  await commands["spook.editRunDocument"](fold);
  assert.deepEqual(h.done, []);
  assert.equal(h.messages.length, 1);

  h.state.ownersFail = false;
  assert.equal((await h.children(fold)).length, 3);
  await commands["spook.editRunDocument"](fold);
  assert.deepEqual(h.done, [["edit", "automation.hall", true]]);
});

test("a row of another home opens nothing in this one", async (t) => {
  const h = host(t);
  h.state.owners = [{ entity_id: "automation.hall", ownership: "managed" }];
  h.state.answer = {
    limited: false,
    kept: { "automation.hall": 5 },
    runs: [entry("automation.hall", 1), entry("automation.hall", 2)],
  };
  await h.visible();
  const [fold] = await h.children();
  const [run, , keeps] = await h.children(fold);

  // The same home in a new connection still knows its rows.
  h.drop();
  await h.back();
  await commands["spook.openRecordedRun"](run);
  assert.deepEqual(h.done.splice(0), [["open", "automation.hall1"]]);

  await h.back("https://other.example/");
  await commands["spook.openRecordedRun"](run);
  await commands["spook.editRunDocument"](fold);
  await commands["spook.keepMoreRuns"](keeps);
  assert.deepEqual(h.done, []);
  assert.deepEqual(await h.children(fold), []);
});

test("a list that was cut off says so, and does not claim to have the oldest run", async (t) => {
  const h = host(t);
  h.state.owners = [{ entity_id: "automation.hall", ownership: "managed" }];
  h.state.answer = {
    limited: true,
    kept: { "automation.hall": 5 },
    runs: [entry("automation.hall", 1), entry("automation.hall", 2)],
  };
  await h.visible();
  const labels = await h.labels();
  assert.ok(labels.includes("The list stops here. It has the newest 2 runs."));
  const [fold] = await h.children();
  assert.equal((await h.children(fold)).length, 2);
});

test("a row opens its run and leads to what ran", async (t) => {
  const h = host(t);
  h.state.answer.runs = [entry("automation.hall", 1)];
  await h.visible();
  const [row] = await h.children();
  assert.equal(h.item(row).command!.command, "spook.openRecordedRun");
  await commands["spook.openRecordedRun"](row);
  await commands["spook.editRunDocument"](row);
  assert.deepEqual(h.done, [
    ["open", "automation.hall1"],
    ["edit", "automation.hall", false],
  ]);
});

test("the view says once whose clock it uses, only when it is another one", async (t) => {
  const h = host(t);
  h.state.answer.runs = [entry("automation.hall", 1)];
  h.state.timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  await h.visible();
  assert.equal(h.view.message, undefined);
  h.state.timeZone = "Pacific/Chatham";
  await h.refresh();
  assert.equal(
    h.view.message,
    "Times are those of your home, Pacific/Chatham.",
  );
  // Six in the evening in London is a quarter to eight the next morning there.
  assert.match((await h.labels())[0], /7:44/);
});

test("an older Spook gets one plain line", async (t) => {
  const h = host(t, { capabilities: [] });
  await h.visible();
  assert.equal(h.reads(), 0);
  assert.match(h.view.message!, /newer Spook.*the runs of your home/);
});

test("the view follows the name of the home, and its rows stay", async (t) => {
  t.after(() => knowSavedHomes([]));
  const h = host(t);
  h.state.answer.runs = [entry("automation.hall", 1)];
  await h.visible();
  const rows = await h.children();
  h.changes.length = 0;
  const home = "https://home.example/";
  knowSavedHomes([
    { home, name: "Home" },
    { home: "https://second.example/", name: "Home" },
  ]);
  assert.equal(h.view.description, "Home (home.example)");
  knowSavedHomes([{ home, chosenName: "Cabin" }]);
  assert.equal(h.view.description, "Cabin");
  assert.equal(await h.children(), rows);
  assert.deepEqual(h.changes, []);
  assert.equal(h.reads(), 1);
});
