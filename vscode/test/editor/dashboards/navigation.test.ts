import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const window={},commands={},TextEditorRevealType={InCenterIfOutsideViewport:1};
 export class Selection {constructor(anchor,active){this.anchor=anchor;this.active=active}}
`);
const { window, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { registerDashboardNavigation } =
  await import("../../../src/editor/dashboards/navigation.ts");
hooks.deregister();

const text = `views:
  - title: Downstairs
    cards:
      - type: tile
        entity: light.desk
      - type: tile
        entity: light.hall`;

function fixture() {
  const cursor = { line: 4, offset: text.indexOf("desk") };
  const calls: string[] = [];
  const doc = {
    uri: { scheme: "spook" },
    version: 1,
    getText: () => text,
    offsetAt: () => cursor.offset,
    positionAt: (offset: number) => ({
      line: text.slice(0, offset).split("\n").length - 1,
      offset,
    }),
  };
  const editor = {
    document: doc,
    selection: { active: cursor },
    revealRange: () => calls.push("reveal"),
  };
  window.activeTextEditor = editor;
  commands.registerCommand = (name: string, run: () => void) => {
    commands[name] = run;
  };
  commands.executeCommand = async (
    name: string,
    args: { selectionLines?: number[] },
  ) => {
    if (name === "vscode.executeFoldingRangeProvider")
      return [
        { start: 0, end: 6 },
        { start: 3, end: 4 },
        { start: 5, end: 6 },
      ];
    calls.push(name + " " + (args?.selectionLines ?? []).join(","));
  };
  const draft = { kind: "dashboard" } as Draft;
  registerDashboardNavigation(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => draft,
  );
  return { calls, doc, editor, cursor };
}

test("focus keeps the cursor and jumping to another card unfolds it without folding other rows", async () => {
  const { calls, editor, cursor } = fixture();
  await commands["spook.focusDashboardCard"]();
  assert.equal(editor.selection.active, cursor);
  assert.deepEqual(calls, ["editor.unfold 0,3", "editor.fold 5", "reveal"]);
  calls.length = 0;
  window.showQuickPick = (items: { label: string }[]) =>
    items.find((row) => row.label.includes("light.hall"));
  await commands["spook.navigateDashboard"]();
  assert.equal(editor.selection.active.offset, text.indexOf("light.hall"));
  assert.deepEqual(calls, ["editor.unfold 0,5", "reveal"]);
});

test("cancel, stale picks and changed editors leave both tabs untouched", async () => {
  const { doc, calls } = fixture();
  window.showQuickPick = () => undefined;
  await commands["spook.navigateDashboard"]();
  window.showQuickPick = (items: unknown[]) => {
    doc.version++;
    return items[0];
  };
  await commands["spook.navigateDashboard"]();
  commands.executeCommand = async () => {
    window.activeTextEditor = undefined;
  };
  await commands["spook.focusDashboardCard"]();
  assert.deepEqual(calls, []);
});
