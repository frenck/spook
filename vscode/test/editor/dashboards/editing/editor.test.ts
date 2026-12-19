import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const registered = {};
  export const window = {showInformationMessage() {}};
  export const env = {clipboard:{writeText(value){registered.clipboard=value}}};
  export const commands = {registerCommand(id,fn){registered[id]=fn}};
  export const languages = {registerCodeActionsProvider(selector,provider){registered.actions=provider.provideCodeActions}};
  export const CodeActionKind = {RefactorRewrite:{}};
  export class CodeAction {constructor(title,kind){this.title=title;this.kind=kind}}
  export class Range {constructor(start,end){this.start=start;this.end=end}}
  export class Selection extends Range {}
  export const Disposable = {from(){}};
`);
const vscode = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerDashboardEditing } =
  await import("../../../../src/editor/dashboards/editing/editor.ts");
hooks.deregister();

test("offers only valid managed dashboard actions, checks stale targets and edits locally", async () => {
  const text = "views:\n- cards:\n  - type: tile\n  - type: button\n";
  const offset = text.indexOf("tile");
  const document = {
    version: 1,
    uri: { scheme: "spook" },
    offsetAt: Number,
    positionAt: Number,
  };
  const edits: string[] = [];
  vscode.window.activeTextEditor = {
    document,
    selection: { active: offset },
    edit(fn: Function) {
      fn({
        replace(range: { start: number; end: number }, value: string) {
          edits.push(
            text.slice(0, range.start) + value + text.slice(range.end),
          );
        },
      });
      return true;
    },
  };
  let current = true;
  let kind: "dashboard" | "script" = "dashboard";
  registerDashboardEditing(async () => ({
    kind,
    text,
    start: 0,
    current: () => current,
  }));
  const commands = vscode.registered;
  const actions = () => commands.actions(document, { start: offset }, {}, {});
  const offered = await actions();
  assert.deepEqual(
    offered.map(
      (item: { command: { command: string } }) => item.command.command,
    ),
    [
      "spook.duplicateDashboardCard",
      "spook.moveDashboardCardDown",
      "spook.copyDashboardCardYaml",
    ],
  );
  await commands["spook.copyDashboardCardYaml"]();
  assert.equal(commands.clipboard, "type: tile\n");
  const move = () =>
    commands["spook.moveDashboardCardDown"](...offered[1].command.arguments);
  document.version++;
  await move();
  current = false;
  await commands["spook.duplicateDashboardCard"]();
  assert.equal(await actions(), undefined);
  current = true;
  kind = "script";
  assert.equal(await actions(), undefined);
  kind = "dashboard";
  document.uri.scheme = "file";
  assert.equal(await actions(), undefined);
  document.uri.scheme = "spook";
  assert.deepEqual(edits, []);
  await commands["spook.moveDashboardCardDown"]();
  assert.deepEqual(edits, [
    "views:\n- cards:\n  - type: button\n  - type: tile\n",
  ]);
});
