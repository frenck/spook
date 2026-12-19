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
  export const commands={registerCommand(){}},window={},TreeItemCollapsibleState={},Uri={};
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

function host(t: TestContext) {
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
  const remote = () =>
    ({
      name: "Home",
      client: {
        result: { capabilities: ["automation.open", "editor.categories"] },
        async request(type: string) {
          calls.push(type);
          if (type === "get_states")
            return ["hall", "entry"].map((id) => ({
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
  let current = remote();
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
    switch() {
      current = remote();
      update(undefined);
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
  assert.equal(h.released(), 3);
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
  assert.equal(h.released(), 3);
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
  assert.equal(item.iconPath.id, "filter");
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
