import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { RunNode } from "../../../src/editor/runs/run-tree.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={registerCommand(){}},window={},TreeItemCollapsibleState={},Uri={},ProgressLocation={};
  export class EventEmitter {
    event=listener=>this.listener=listener;
    fire(value){this.listener(value)}
  }
  export class TreeItem{constructor(label){this.label=label}}
  export class ThemeIcon{constructor(id){this.id=id}}
`);
const { window, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerAutomationRuns } =
  await import("../../../src/editor/runs/automation-runs.ts").finally(() =>
    hooks.deregister(),
  );

function host(t: TestContext, ids = ["hall", "entry"]) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const changes: (RunNode[] | undefined)[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const calls: string[] = [];
  const handlers = new Map<string, (event: unknown) => void>();
  commands.registerCommand = (name: string, handler: () => void) => {
    commands[name] = handler;
  };
  let released = 0;
  let children!: (parent?: RunNode) => Promise<RunNode[]>;
  const view = {
    visible: false,
    description: undefined as string | undefined,
    onDidExpandElement: (fn: (event: unknown) => void) =>
      handlers.set("expand", fn),
    onDidCollapseElement: (fn: (event: unknown) => void) =>
      handlers.set("collapse", fn),
    onDidChangeVisibility: (fn: (event: unknown) => void) =>
      handlers.set("visibility", fn),
  };
  window.createTreeView = (
    _: string,
    {
      treeDataProvider: provider,
    }: {
      treeDataProvider: {
        getChildren: typeof children;
        getTreeItem: (node: RunNode) => Promise<unknown>;
        onDidChangeTreeData: (
          fn: (node: RunNode[] | undefined) => void,
        ) => void;
      };
    },
  ) => {
    children = provider.getChildren;
    window.getTreeItem = provider.getTreeItem;
    provider.onDidChangeTreeData((nodes) => changes.push(nodes));
    return view;
  };
  let hold: Promise<void> | undefined;
  const traces: unknown[] = [];
  const remote = (home = "https://home.example/") =>
    ({
      home,
      name: "Home",
      client: {
        result: { capabilities: ["automation.open", "editor.categories"] },
        async request(type: string) {
          calls.push(type);
          if (type === "get_states")
            return ids.map((id) => ({
              entity_id: "automation." + id,
              state: "on",
              attributes: { id, friendly_name: id },
            }));
          if (type === "spook/editor/document_categories")
            return [
              { entity_id: "automation.hall", category_id: "a", name: "Rooms" },
            ];
          assert.equal(type, "trace/list");
          await hold;
          return traces;
        },
        async subscribe(
          type: string,
          { event_type }: { event_type: string },
          listener: (event: unknown) => void,
        ) {
          assert.equal(type, "subscribe_events");
          listeners.set(event_type, listener);
          return () => released++;
        },
      },
    }) as unknown as Remote;
  let current: Remote | undefined = remote();
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const update = registerAutomationRuns(
    context,
    () => current,
    async () => {},
    async () => {},
  );
  update(undefined);
  return {
    children,
    view,
    traces,
    calls,
    changes,
    listeners,
    handlers,
    released: () => released,
    emit: (type: string, data: unknown) => listeners.get(type)!({ data }),
    async wait() {
      t.mock.timers.tick(500);
      await flush();
    },
    async visible(visible: boolean) {
      view.visible = visible;
      handlers.get("visibility")!({ visible });
      await flush();
    },
    disconnect() {
      current = undefined;
      update(undefined);
    },
    dispose() {
      context.subscriptions.at(-1)!.dispose();
    },
    switch() {
      current = remote("https://other.example/");
      update(undefined);
    },
    drop() {
      const { home, name } = current!;
      current = undefined;
      update(undefined, { home, name, since: 0, state: "reconnecting" });
    },
    async back() {
      current = remote();
      update(undefined);
      await flush();
    },
    block() {
      let release!: () => void;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

test("refresh only the triggered expanded automation, coalescing bursts and respecting collapsed ancestors", async (t) => {
  const h = host(t);
  assert.equal(h.listeners.size, 0);
  assert.deepEqual(h.calls, []);
  await h.visible(true);
  const [category, other] = await h.children();
  const [hall] = await h.children(category);
  const trigger = (entity_id = "automation.hall") =>
    h.emit("automation_triggered", { entity_id });
  h.changes.length = 0;
  trigger();
  await h.wait();
  assert.deepEqual(h.changes, []);
  assert.equal(h.calls.length, 2);
  await h.children(hall);
  trigger();
  trigger();
  trigger("automation.entry");
  await h.wait();
  assert.deepEqual(h.changes, [[hall]]);
  await h.children(hall);
  h.handlers.get("collapse")!({ element: category });
  trigger();
  await h.wait();
  assert.equal(h.changes.length, 1);
  h.handlers.get("expand")!({ element: category });
  await h.wait();
  assert.deepEqual(h.changes, [[hall], [hall]]);
  h.handlers.get("collapse")!({ element: hall });
  trigger();
  await h.wait();
  assert.equal(h.changes.length, 2);
  assert.ok("ref" in other);
  assert.deepEqual(h.calls.slice(2), ["trace/list", "trace/list"]);
});

test("only automation category changes rebuild the catalog, and hidden views release subscriptions", async (t) => {
  const h = host(t);
  await h.visible(true);
  const initial = h.calls.length;
  h.emit("entity_registry_updated", {
    entity_id: "automation.hall",
    changes: { name: "Old" },
  });
  h.emit("category_registry_updated", { scope: "script" });
  await h.wait();
  assert.equal(h.calls.length, initial);
  h.emit("category_registry_updated", { scope: "automation" });
  h.emit("entity_registry_updated", {
    entity_id: "automation.hall",
    changes: { categories: {} },
  });
  await h.wait();
  assert.equal(h.calls.length, initial * 2);
  h.emit("entity_registry_updated", {
    entity_id: "automation.hall",
    changes: { categories: {} },
  });
  await h.wait();
  assert.equal(h.calls.length, initial * 3);
  assert.ok(!h.calls.includes("trace/list"));
  h.emit("category_registry_updated", { scope: "automation" });
  await h.visible(false);
  await h.wait();
  assert.equal(h.calls.length, initial * 3);
  assert.equal(h.released(), 4);
  assert.deepEqual(await h.children(), []);
});

test("ignore old callbacks and in-flight history when switching to a home with the same IDs", async (t) => {
  const h = host(t);
  await h.visible(true);
  const [, file] = await h.children();
  const old = h.listeners.get("category_registry_updated")!;
  const release = h.block();
  const history = h.children(file);
  const duplicate = h.children(file);
  h.switch();
  release();
  await flush();
  assert.deepEqual(await history, []);
  assert.deepEqual(await duplicate, []);
  assert.equal(h.calls.filter((type) => type === "trace/list").length, 1);
  const count = h.calls.length;
  old({ data: { scope: "automation" } });
  await h.wait();
  assert.deepEqual(await h.children(file), []);
  assert.equal(h.calls.length, count);
  assert.equal(h.released(), 4);
});

test("select a filter without eager trace requests, show safe run details and reset on home change", async (t) => {
  const h = host(t);
  await h.visible(true);
  const run = {
    domain: "automation",
    item_id: "entry",
    run_id: "one",
    timestamp: {
      start: "2026-03-01T04:30:00Z",
      finish: "2026-03-01T04:30:02Z",
    },
    script_execution: "failed_conditions",
    trigger: "state of light.hall",
  };
  h.traces.push(run, {
    ...run,
    run_id: "two",
    script_execution: "error",
    trigger: "message with private data",
    timestamp: { start: run.timestamp.start },
  });
  window.showQuickPick = (items: { label: string; description?: string }[]) => {
    assert.equal(
      items.find((i) => i.description === "Current")?.label,
      "All runs",
    );
    return items.find((i) => i.label === "Conditions not met");
  };
  await commands["spook.filterAutomationRuns"]();
  assert.equal(h.view.description, "Home · Conditions not met");
  assert.ok(!h.calls.includes("trace/list"));
  const [, file] = await h.children();
  const [record, summary] = await h.children(file);
  assert.deepEqual(summary, { message: "1 match · 2 recorded runs" });
  const item = await window.getTreeItem(record);
  assert.equal(item.label, "Conditions not met");
  assert.match(item.description, /state of light.hall/);
  assert.match(item.description, /2\s*s/);
  assert.equal(item.iconPath.id, "circle-outline");
  window.showQuickPick = () => undefined;
  await commands["spook.filterAutomationRuns"]();
  assert.equal(h.view.description, "Home · Conditions not met");
  window.showQuickPick = () => {
    h.switch();
    return { label: "Errors" };
  };
  await commands["spook.filterAutomationRuns"]();
  await flush();
  assert.equal(h.view.description, "Home");
  const [, newFile] = await h.children();
  const [, error] = await h.children(newFile);
  const failed = await window.getTreeItem(error);
  assert.equal(failed.iconPath.id, "error");
  assert.match(failed.tooltip, /Duration unavailable/);
  assert.match(failed.tooltip, /Trigger unavailable/);
  assert.doesNotMatch(failed.tooltip, /private/);
});

test("visible histories pick up silent failed conditions and a running trace's finish", async (t) => {
  const h = host(t);
  await h.visible(true);
  const [, file] = await h.children();
  await h.children(file);
  h.changes.length = 0;
  const run = {
    domain: "automation",
    item_id: "entry",
    run_id: "one",
    timestamp: { start: "2026-03-01T04:30:00Z" },
  };
  h.traces.push(
    { ...run, script_execution: "failed_conditions" },
    { ...run, run_id: "two", state: "running" },
  );
  t.mock.timers.tick(29_000);
  await h.wait();
  assert.deepEqual(h.changes, []);
  t.mock.timers.tick(500);
  await h.wait();
  assert.deepEqual(h.changes, [[file]]);
  const [failed, running] = await h.children(file);
  assert.equal((await window.getTreeItem(failed)).label, "Conditions not met");
  const active = await window.getTreeItem(running);
  assert.equal(active.label, "Running");
  assert.match(
    active.accessibilityInformation.label,
    /automation\.entry, Running,/,
  );
  assert.doesNotMatch(
    active.accessibilityInformation.label,
    /Duration unavailable/,
  );
  h.traces[1] = { ...run, run_id: "two", script_execution: "finished" };
  t.mock.timers.tick(30_000);
  await h.wait();
  assert.deepEqual(h.changes, [[file], [file]]);
  const [, complete] = await h.children(file);
  const finished = await window.getTreeItem(complete);
  assert.equal(finished.label, "Finished");
  assert.match(
    finished.accessibilityInformation.label,
    /automation\.entry, Finished,/,
  );
});

test("cap fallback refreshes and rotate expanded histories without overlapping reads", async (t) => {
  const h = host(
    t,
    Array.from({ length: 7 }, (_, i) => "run" + i),
  );
  await h.visible(true);
  const roots = await h.children();
  for (const file of roots) await h.children(file);
  h.changes.length = 0;
  t.mock.timers.tick(30_000);
  await h.wait();
  assert.deepEqual(h.changes, [roots.slice(0, 5)]);
  const release = h.block();
  const history = h.children(roots[0]);
  const duplicate = h.children(roots[0]);
  t.mock.timers.tick(30_000);
  await h.wait();
  assert.deepEqual(h.changes, [roots.slice(0, 5), roots.slice(5)]);
  assert.equal(h.calls.filter((c) => c === "trace/list").length, 8);
  h.handlers.get("collapse")!({ element: roots[0] });
  release();
  assert.deepEqual(await history, []);
  assert.deepEqual(await duplicate, []);
  h.handlers.get("expand")!({ element: roots[0] });
  await h.wait();
  assert.deepEqual(h.changes.at(-1), [roots[0]]);
});

test("stop fallback refresh on collapse, hidden ancestor, hide, disconnect and disposal", async (t) => {
  for (const reason of [
    "collapse",
    "ancestor",
    "hide",
    "disconnect",
    "switch",
    "dispose",
  ] as const) {
    const h = host(t);
    await h.visible(true);
    const [category] = await h.children();
    const [file] = await h.children(category);
    await h.children(file);
    if (reason === "collapse" || reason === "ancestor")
      h.handlers.get("collapse")!({
        element: reason === "collapse" ? file : category,
      });
    else if (reason === "hide") await h.visible(false);
    else h[reason]();
    await flush();
    h.changes.length = 0;
    t.mock.timers.tick(90_000);
    await h.wait();
    assert.deepEqual(h.changes, [], reason);
    if (reason === "collapse" || reason === "ancestor") {
      h.handlers.get("expand")!({
        element: reason === "collapse" ? file : category,
      });
      t.mock.timers.tick(30_000);
      await h.wait();
      assert.deepEqual(h.changes, [[file]], reason);
    }
    t.mock.timers.reset();
  }
});

test("a lost connection keeps the branches and runs, and says what was", async (t) => {
  const h = host(t);
  await h.visible(true);
  const roots = await h.children();
  const [category, file] = roots;
  const run = {
    domain: "automation",
    item_id: "entry",
    run_id: "one",
    timestamp: { start: "2026-03-01T04:30:00Z" },
  };
  h.traces.push(
    { ...run, state: "running" },
    { ...run, run_id: "two", script_execution: "finished" },
  );
  const rows = await h.children(file);

  h.drop();
  const requests = h.calls.length;
  assert.deepEqual(await h.children(), roots);
  assert.deepEqual(await h.children(file), rows);
  assert.equal((await window.getTreeItem(rows[0])).label, "Was Running");
  assert.equal((await window.getTreeItem(rows[1])).label, "Finished");
  // Nobody opened this one, so there is nothing to show from before.
  const [hall] = await h.children(category);
  const [message] = await h.children(hall);
  assert.ok("message" in message);
  assert.match(message.message, /Not loaded before/);
  t.mock.timers.tick(90_000);
  await h.wait();
  assert.equal(h.calls.length, requests);

  h.traces.length = 0;
  h.traces.push({ ...run, script_execution: "finished" });
  await h.back();
  const [, again] = await h.children();
  assert.ok("ref" in again && "ref" in file);
  assert.equal(again.ref.id, file.ref.id);
  const [finished] = await h.children(again);
  assert.equal((await window.getTreeItem(finished)).label, "Finished");

  h.drop();
  h.disconnect();
  await flush();
  assert.deepEqual(await h.children(), []);
});

test("screen readers get category counts, automation IDs and safe recording details", async (t) => {
  const h = host(t);
  await h.visible(true);
  const [rooms, entry] = await h.children();
  const accessible = async (node: RunNode) =>
    (await window.getTreeItem(node)).accessibilityInformation.label;
  assert.equal(await accessible(rooms), "Rooms, 1 automation");
  assert.match(await accessible(entry), /entry, .*automation\.entry/);
  const run = {
    domain: "automation",
    item_id: "entry",
    run_id: "private-recording",
    timestamp: {
      start: "2026-03-01T04:30:00Z",
      finish: "2026-03-01T04:30:02Z",
    },
    script_execution: "failed_conditions",
    trigger: "state of light.hall",
  };
  h.traces.push(run, {
    ...run,
    run_id: "other",
    timestamp: { start: run.timestamp.start },
    trigger: "private payload",
    error: "private failure",
  });
  const [first, second] = await h.children(entry);
  const label = await accessible(first);
  assert.match(
    label,
    /entry, automation\.entry, Conditions not met, .*, 2 s, state of light\.hall/,
  );
  assert.doesNotMatch(label, /private/);
  const failed = await accessible(second);
  assert.match(
    failed,
    /automation\.entry, Failed, .*, Duration unavailable, Trigger unavailable/,
  );
  assert.doesNotMatch(failed, /private/);

  assert.ok("match" in first);
  const item = await window.getTreeItem({
    ...first,
    file: { ...first.file, label: first.file.ref.id },
  });
  assert.match(item.tooltip, /^automation\.entry\nConditions not met\n/);
  assert.match(
    item.accessibilityInformation.label,
    /^automation\.entry, Conditions not met, /,
  );
});

test("unknown triggers and reloads refresh visible roots without opening histories", async (t) => {
  const ids = ["hall"];
  const h = host(t, ids);
  await h.visible(true);
  ids.push("new");
  h.emit("automation_triggered", { entity_id: "automation.new" });
  await h.wait();
  assert.equal((await h.children()).length, 2);
  ids.pop();
  h.emit("automation_reloaded", {});
  await h.wait();
  assert.equal((await h.children()).length, 1);
  assert.ok(!h.calls.includes("trace/list"));
});
