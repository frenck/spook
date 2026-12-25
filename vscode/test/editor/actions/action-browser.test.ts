import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { useDutch } from "../../dutch.ts";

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
      showWarningMessage:msg=>warnings.push(msg),
      setStatusBarMessage:()=>{},
    };
    export const workspace={
      writable:true,permissions:0,
      fs:{
        isWritableFileSystem:()=>workspace.writable,
        stat:async()=>({permissions:workspace.permissions}),
      },
    };
    export const languages={
      registerDocumentDropEditProvider:(selector,provider,metadata)=>{
        window.drop={selector,provider,metadata};
        return {dispose(){}};
      },
    };
    export const FilePermission={Readonly:1};
    export const TextEdit={delete:range=>({range,newText:""})};
    export class DataTransferItem {constructor(value){this.value=value}async asString(){return this.value}}
    export class DocumentDropEdit {constructor(insertText,title){this.insertText=insertText;this.title=title}}
    export class SnippetTextEdit {constructor(range,snippet){this.range=range;this.snippet=snippet}}
    export class WorkspaceEdit {set(uri,edits){this.uri=uri;this.edits=edits}}
    export const Uri={parse:value=>value},ColorThemeKind={},TreeItemCollapsibleState={},QuickPickItemKind={};
    export class Range {constructor(start,end){this.start=start;this.end=end}}
    export class TreeItem {constructor(label){this.label=label}}
    export class ThemeIcon {constructor(id){this.id=id}}
    export class EventEmitter {fire(){}}
    export class MarkdownString {}
    export class SnippetString {constructor(value){this.value=value}}
  `);
  const { handlers, window, copied, warnings, edits, workspace } = await import(
    api
  );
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
  const document = {
    version: 1,
    offsetAt: Number,
    positionAt: Number,
    isClosed: false,
    uri: { scheme: "spook" },
  };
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
  let sourceText = "actions: []";
  const browser = registerActionBrowser(context, async () => ({
    data: linked,
    text: sourceText,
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
      assert.match(
        provider.getTreeItem(domain).accessibilityInformation.label,
        /^Verlichting, light, 1 action$/,
      );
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
        assert.ok(
          leaf.accessibilityInformation.label
            .toLowerCase()
            .endsWith(", " + scope + ", light.toggle"),
        );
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

  await t.test(
    "drag a catalog row onto a matching slot, once, for the same home only",
    async (t) => {
      const controller = window.view.dragAndDropController;
      const { provider: drop, metadata } = window.drop;
      assert.deepEqual(metadata.dropMimeTypes, controller.dragMimeTypes);
      const idle = { isCancellationRequested: false };
      const dragged = new Map<string, { asString(): Promise<string> }>();
      const transfer = {
        set: (mime: string, item: { asString(): Promise<string> }) =>
          dragged.set(mime, item),
        get: (mime: string) => dragged.get(mime),
      };
      const dropAt = (offset = 10) =>
        drop.provideDocumentDropEdits(document, offset, transfer, idle);

      const data = home();
      linked = data;
      browser.connect({} as Remote, data);
      const [domain] = await actionDomains();
      const [light] = await provider.getChildren(domain);
      warnings.length = 0;

      // Groups and sections carry no operation.
      controller.handleDrag([domain], transfer, idle);
      assert.equal(dragged.size, 0);

      controller.handleDrag([light], transfer, idle);
      const [mime] = dragged.keys();
      const genuine = dragged.get(mime)!;

      // A drop from outside the workbench cannot name an operation.
      dragged.set(mime, { asString: async () => "light.turn_on" });
      assert.equal(await dropAt(), undefined);
      dragged.set(mime, genuine);

      // Fetching the schema edits the document here: the drop is stale.
      assert.equal(await dropAt(), undefined);

      const edit = await dropAt();
      assert.equal(edit.insertText, "");
      assert.equal(edit.title, "Insert action");
      const [row, rest] = edit.additionalEdit.edits;
      assert.equal(
        row.snippet.value,
        "\n  - action: light.turn_on\n    target:\n      entity_id: $1",
      );
      assert.equal(row.keepWhitespace, true);
      assert.deepEqual({ ...row.range }, { start: 8, end: 10 });
      assert.deepEqual({ ...rest.range }, { start: 10, end: 11 });
      assert.equal(rest.newText, "");

      // Redeemed once.
      assert.equal(await dropAt(), undefined);

      // Dropping at the end of the slot needs no split.
      controller.handleDrag([light], transfer, idle);
      const whole = await dropAt(11);
      assert.equal(whole.additionalEdit.edits.length, 1);
      assert.deepEqual(
        { ...whole.additionalEdit.edits[0].range },
        {
          start: 8,
          end: 11,
        },
      );

      controller.handleDrag([light], transfer, idle);
      workspace.writable = false;
      assert.equal(await dropAt(), undefined);
      workspace.writable = true;
      workspace.permissions = 1;
      assert.equal(await dropAt(), undefined);
      workspace.permissions = 0;
      assert.deepEqual(warnings, [
        "This editor is read-only.",
        "This editor is read-only.",
      ]);
      warnings.length = 0;

      sourceText = "triggers: []";
      assert.equal(await dropAt(), undefined);
      sourceText = "actions: []";
      linked = first;
      assert.equal(await dropAt(), undefined);
      linked = data;
      assert.deepEqual(warnings, [
        "Drop on a blank row in actions or on an empty list such as actions: [].",
        "Drop it on an automation or script linked to this home.",
      ]);
      warnings.length = 0;

      await t.test(
        "Dutch drop instructions preserve the YAML key",
        async (context) => {
          useDutch(context);
          sourceText = "triggers: []";
          assert.equal(await dropAt(), undefined);
          assert.deepEqual(warnings, [
            "Zet het onderdeel neer op een lege regel in actions of op een lege lijst zoals actions: [].",
          ]);
          warnings.length = 0;
          sourceText = "actions: []";
          const { unavailableEntry } =
            await import("../../../src/editor/actions/catalog.ts");
          assert.equal(
            unavailableEntry("condition"),
            "Deze voorwaarde is niet beschikbaar. Vernieuw de catalogus.",
          );
        },
      );
      const names = async () =>
        (await provider.getChildren()).map(
          (root: { scope: string }) => root.scope,
        );
      const scopes = await names();
      const asked = requests.length;
      browser.connect(undefined, undefined, {
        home: "https://house.example/",
        name: "House",
        since: 0,
        state: "reconnecting",
      });
      assert.deepEqual(await names(), scopes, "a drop keeps the catalog");
      assert.equal(window.view.message, undefined);
      await run("refreshActions");
      assert.equal(requests.length, asked);

      // A refresh or reconnect retires the drag.
      browser.connect({} as Remote, home());
      assert.equal(await dropAt(), undefined);
      assert.deepEqual(warnings, []);
      browser.connect();
    },
  );
});
