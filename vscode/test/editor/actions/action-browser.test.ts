import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

test("connected catalog tree", async (t) => {
  const api =
    "data:text/javascript," +
    encodeURIComponent(`
    export const handlers = new Map(), copied=[], warnings=[],edits=[];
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
    export const workspace={},Uri={parse:value=>value},ColorThemeKind={},TreeItemCollapsibleState={},QuickPickItemKind={};
    export class Range {constructor(start,end){this.start=start;this.end=end}}
    export class TreeItem {constructor(label){this.label=label}}
    export class ThemeIcon {constructor(id){this.id=id}}
    export class EventEmitter {fire(){}}
    export class MarkdownString {}
    export class SnippetString {constructor(value){this.value=value}}
  `);
  const { handlers, window, copied, warnings, edits } = await import(api);
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "vscode"
        ? { url: api, shortCircuit: true }
        : next(name, context);
    },
  });
  const { registerActionBrowser } =
    await import("../../../src/editor/actions/action-browser.ts").finally(() =>
      hooks.deregister(),
    );
  const run = (command: string, ...args: unknown[]) =>
    handlers.get("spook." + command)(...args);
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const document = { version: 1, offsetAt: Number, positionAt: Number };
  window.activeTextEditor = {
    document,
    selections: [{}],
    selection: { active: 10, isEmpty: true, isEqual: () => true },
    async insertSnippet(snippet: { value: string }) {
      edits.push(snippet.value);
      return true;
    },
  };
  const requests: string[] = [];
  const home = () =>
    homeData(
      {
        async request<T>(type: string) {
          requests.push(type);
          if (type === "frontend/get_translations")
            return {
              resources: { "component.light.title": "Verlichting" },
            } as T;
          if (type === "spook/editor/action_schema") {
            document.version++;
            return {} as T;
          }
          assert.equal(type, "get_services");
          return { light: { turn_on: { target: {} } } } as T;
        },
      },
      ["action.schema"],
    );
  const first = home(),
    second = home();
  let linked = second;
  const browser = registerActionBrowser(context, async () => ({
    data: linked,
    text: "actions: []",
    kind: "automation",
    start: 0,
    current: () => true,
  }));
  const provider = window.view.treeDataProvider;
  async function actionDomains() {
    const roots = await provider.getChildren();
    const actions = roots.find(
      (root: { scope: string }) => root.scope === "action",
    );
    assert.ok(actions);
    return provider.getChildren(actions);
  }

  await t.test(
    "reject stale editor versions, cross-home snippets and stale action menu choices",
    async () => {
      browser.connect({} as Remote, first);
      const [domain] = await actionDomains();
      assert.equal(provider.getTreeItem(domain).label, "Verlichting");
      const [light] = await provider.getChildren(domain);
      await run("insertAction", light);
      assert.equal(warnings.length, 1);
      assert.deepEqual([...requests].sort(), [
        "frontend/get_translations",
        "get_services",
      ]);
      linked = first;
      await run("insertAction", light);
      assert.deepEqual(edits, []);
      await run("insertAction", light);
      assert.deepEqual(edits, [
        "\n  - action: light.turn_on\n    target:\n      entity_id: $1",
      ]);
      await run("copyActionId", light);
      assert.deepEqual(copied, ["light.turn_on"]);
      window.showQuickPick = async () => {
        browser.connect({} as Remote, second);
        return { command: "copy" };
      };
      await run(
        "explainAction",
        ...provider.getTreeItem(light).command.arguments,
      );
      await run("copyActionId", light);
      assert.deepEqual(copied, ["light.turn_on"]);
      assert.deepEqual([...requests].sort(), [
        "frontend/get_translations",
        "get_services",
        "spook/editor/action_schema",
      ]);
    },
  );

  await t.test(
    "render home domain icons and discard delayed icons on disconnect",
    async () => {
      const icons = homeData(
        {
          async request<T>(type: string, args?: Record<string, unknown>) {
            if (type === "frontend/get_translations") return {} as T;
            if (type === "get_services")
              return { light: { turn_on: {} }, custom: { do_it: {} } } as T;
            if (type === "frontend/get_icons") {
              assert.equal(args?.category, "entity_component");
              return {
                resources: {
                  light: { _: { default: "mdi:lamp" } },
                  custom: { _: { default: "https://example.org/logo" } },
                },
              } as T;
            }
            assert.equal(type, "spook/editor/icons");
            assert.deepEqual(args, { names: ["mdi:lamp"] });
            return { "mdi:lamp": "M0 0 L1 1" } as T;
          },
        },
        ["icons.catalog"],
      );
      browser.connect({} as Remote, icons);
      const [custom, lights] = await actionDomains();
      const group = await provider.getTreeItem(lights);
      assert.match(group.iconPath.light, /^data:image\/svg/);
      assert.match(group.iconPath.dark, /^data:image\/svg/);
      assert.equal(
        (await provider.getTreeItem(custom)).iconPath.id,
        "extensions",
      );
      const pending = provider.getTreeItem(lights);
      browser.connect();
      assert.equal((await pending).label, "Disconnected");
    },
  );

  await t.test(
    "scopes keep identical IDs separate and filter their own counts",
    async () => {
      const catalog = homeData(
        {
          async request<T>(type: string, args?: Record<string, unknown>) {
            if (type === "frontend/get_translations") return {} as T;
            if (type === "get_services")
              return { light: { toggle: {}, dim: {} } } as T;
            assert.equal(type, "spook/editor/platform_schema");
            return {
              platforms:
                args?.kind === "trigger"
                  ? ["light.toggle", "light.changed"]
                  : ["light.toggle"],
            } as T;
          },
        },
        ["platform.schema"],
      );
      browser.connect({} as Remote, catalog);
      const roots = await provider.getChildren();
      const rows = await Promise.all(
        roots.map((root: unknown) => provider.getTreeItem(root)),
      );
      assert.deepEqual(
        rows.map((row) => row.label),
        ["Triggers", "Conditions", "Actions"],
      );
      assert.deepEqual(
        rows.map((row) => row.description),
        ["2", "1", "2"],
      );
      const ids = new Set<string>();
      for (const [index, scope] of [
        "trigger",
        "condition",
        "action",
      ].entries()) {
        const root = roots[index];
        assert.equal(root.scope, scope);
        const [group] = await provider.getChildren(root);
        assert.equal(group.domain, "light");
        assert.equal(group.scope, scope);
        const row = await provider.getTreeItem(group);
        assert.equal(row.description, rows[index].description);
        ids.add(row.id);
        const children = await provider.getChildren(group);
        const toggle = children.find(
          (node: { id: string }) => node.id === "light.toggle",
        );
        assert.equal(toggle.scope, scope);
        const leaf = await provider.getTreeItem(toggle);
        assert.deepEqual(leaf.command.arguments.slice(1), [
          "light.toggle",
          scope,
        ]);
      }
      assert.equal(ids.size, 3);

      window.showInputBox = async () => "changed";
      await run("filterActions");
      const filtered = await provider.getChildren();
      assert.equal(filtered.length, 1);
      assert.equal(filtered[0].scope, "trigger");
      assert.equal((await provider.getTreeItem(filtered[0])).description, "1");
      assert.deepEqual(await provider.getChildren(roots[0]), []);
      await run("clearActionFilter");
      assert.equal((await provider.getChildren()).length, 3);
      browser.connect();
    },
  );
});
