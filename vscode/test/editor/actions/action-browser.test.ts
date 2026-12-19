import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

test("reject stale editor versions, cross-home snippets and stale action menu choices", async () => {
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
    export const workspace={},Uri={},ColorThemeKind={},TreeItemCollapsibleState={},QuickPickItemKind={};
    export class Range {constructor(start,end){this.start=start;this.end=end}}
    export class TreeItem {constructor(label){this.label=label}}
    export class ThemeIcon {}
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
  browser.connect({} as Remote, first);
  const [domain] = await provider.getChildren();
  assert.equal(provider.getTreeItem(domain).label, "Verlichting");
  const [light] = await provider.getChildren(domain);
  await run("insertAction", light);
  assert.equal(warnings.length, 1);
  assert.deepEqual(requests, ["get_services", "frontend/get_translations"]);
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
  await run("explainAction", ...provider.getTreeItem(light).command.arguments);
  await run("copyActionId", light);
  assert.deepEqual(copied, ["light.turn_on"]);
  assert.deepEqual(requests, [
    "get_services",
    "frontend/get_translations",
    "spook/editor/action_schema",
  ]);
});
