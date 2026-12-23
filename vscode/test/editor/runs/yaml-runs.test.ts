import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={registerCommand(){}},window={},TreeItemCollapsibleState={},Uri={},ProgressLocation={};
  export class EventEmitter { event=l=>this.l=l; fire(v){this.l(v)} }
  export class TreeItem{constructor(label){this.label=label}}
  export class ThemeIcon{constructor(id){this.id=id}}
`);
const { window } = await import(api);
const hooks = registerHooks({
  resolve: (n, c, next) =>
    n === "vscode" ? { url: api, shortCircuit: true } : next(n, c),
});
const { registerAutomationRuns } =
  await import("../../../src/editor/runs/automation-runs.ts");
hooks.deregister();
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

for (const [entity, expected] of [
  ["automation.managed", 0],
  ["automation.from_yaml", 1],
] as const)
  test(`20 runs of ${entity} do not reload the whole catalog`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const calls: string[] = [];
    let trigger!: (event: unknown) => void;
    let children!: (node?: unknown) => Promise<any[]>;
    let redraws = 0;
    const view = {
      visible: true,
      onDidExpandElement() {},
      onDidCollapseElement() {},
      onDidChangeVisibility() {},
    };
    window.createTreeView = (_: string, { treeDataProvider: p }: any) => {
      children = p.getChildren;
      p.onDidChangeTreeData((nodes: unknown) => {
        if (!nodes) redraws++;
      });
      return view;
    };
    const remote = {
      name: "Home",
      home: "https://one.example/",
      client: {
        result: { capabilities: ["automation.open", "editor.ownership"] },
        async request(type: string) {
          calls.push(type);
          if (type === "get_states")
            return ["managed", "from_yaml"].map((id) => ({
              entity_id: "automation." + id,
              state: "on",
              attributes: { id, friendly_name: id },
            }));
          if (type === "spook/editor/ownership")
            return [
              { entity_id: "automation.managed", ownership: "managed" },
              { entity_id: "automation.from_yaml", ownership: "file" },
            ];
          return [];
        },
        async subscribe(
          _: string,
          f: { event_type: string },
          listener: typeof trigger,
        ) {
          if (f.event_type === "automation_triggered") trigger = listener;
          return () => {};
        },
      },
    } as unknown as Remote;
    registerAutomationRuns(
      { subscriptions: [] } as unknown as ExtensionContext,
      () => remote,
      async () => {},
      async () => {},
    )(undefined);
    await flush();
    assert.deepEqual(
      (await children()).map((n) => n.ref.id),
      ["automation.managed"],
    );
    calls.length = 0;
    redraws = 0;
    for (let i = 0; i < 20; i++) {
      trigger({ data: { entity_id: entity } });
      t.mock.timers.tick(1000);
      await flush();
    }
    const catalog = calls.filter((c) => c === "get_states").length;
    assert.equal(
      catalog,
      expected,
      `get_states: ${catalog}, ownership: ${calls.filter((c) => c.endsWith("ownership")).length}, full tree redraws: ${redraws}`,
    );
  });
