import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const registered = {};
  export const workspace = {
    getConfiguration(section) {
      return { get(key, fallback) {
        return section === "spook.dashboards" && key === "reviewCardEdits"
          ? registered.review ?? fallback
          : fallback;
      }};
    }
  };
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
    getText: () => text,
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
  registerDashboardEditing(
    async () => ({
      kind,
      text,
      start: 0,
      current: () => current,
    }),
    async () => assert.fail("Unexpected review"),
  );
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
  assert.equal((await actions()).length, 3);
  document.uri.scheme = "spook";
  assert.deepEqual(edits, []);
  await commands["spook.moveDashboardCardDown"]();
  assert.deepEqual(edits, [
    "views:\n- cards:\n  - type: button\n  - type: tile\n",
  ]);
});

test("reviewing a transfer changes only the original dashboard after approval", async () => {
  const text = [
    "views:",
    "  - title: Front",
    "    cards:",
    "      - type: tile",
    "        entity: light.hall",
    "  - title: Back",
    "    cards: []",
    "",
  ].join("\n");
  const offset = text.indexOf("tile");
  const document = {
    version: 1,
    uri: { scheme: "vscode-remote" },
    offsetAt: Number,
    positionAt: Number,
    getText: () => text,
  };
  const edits: string[] = [];
  const editor = (vscode.window.activeTextEditor = {
    document,
    selection: { active: offset },
    revealRange() {},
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
  });
  let current = true;
  let approve = false;
  let during = () => {};
  const previews: string[] = [];
  registerDashboardEditing(
    async () => ({ kind: "dashboard", text, start: 0, current: () => current }),
    async (_, title, next) => {
      assert.match(title, /^(Copy|Move) Dashboard Card/);
      previews.push(next);
      during();
      return approve;
    },
  );
  const commands = vscode.registered;
  const actions = await commands.actions(document, { start: offset }, {}, {});
  const move = () => commands["spook.moveDashboardCardTo"]();
  const copy = () => commands["spook.copyDashboardCardTo"]();
  assert(actions.some((a: { title: string }) => a.title === "Move Card To…"));
  vscode.window.showQuickPick = () => undefined;
  await move();
  assert.equal(previews.length, 0);
  vscode.window.showQuickPick = (items: { label: string }[]) =>
    items.find((i) => i.label === "Back");
  await move();
  assert.equal(previews.length, 1);
  assert.equal(edits.length, 0);
  approve = true;
  during = () => {
    current = false;
  };
  await copy();
  current = true;
  during = () => {
    vscode.window.activeTextEditor = undefined;
  };
  await move();
  assert.equal(edits.length, 0);
  during = () => {};
  vscode.window.activeTextEditor = editor;
  await move();
  assert.equal(edits.length, 1);
  assert.equal(edits[0], previews.at(-1));
  assert.match(edits[0], /Front\s+cards: \[\]/);
  assert.match(edits[0], /Back\s+cards:\s+- type: tile/);
  editor.selection = { active: offset };
  await copy();
  assert.equal(edits.length, 2);
  assert.equal(edits[1].split("light.hall").length, 3);
});

const tile = "  - type: tile # first";
const button = "  - type: button";
const pair = tile + "\n" + button;
const swapped = button + "\n" + tile;

for (const [command, selected, before, replacement] of [
  ["duplicateDashboardCard", "tile", tile, tile + "\n" + tile],
  ["moveDashboardCardDown", "tile", pair, swapped],
  ["moveDashboardCardUp", "button", pair, swapped],
]) {
  test(
    command +
      " previews the full dashboard and only applies the approved range",
    async (t) => {
      const commands = vscode.registered;
      commands.review = true;
      t.after(() => {
        delete commands.review;
      });
      const prefix = "# linked dashboard\n";
      const dashboard = "views:\n- cards:\n" + pair + "\n  - type: markdown\n";
      const text = prefix + dashboard + "# keep this too\n";
      const offset = text.indexOf(selected);
      const document = {
        version: 1,
        uri: { scheme: "file" },
        offsetAt: Number,
        positionAt: Number,
        getText: () => text,
      };
      const edits: { start: number; end: number; value: string }[] = [];
      const editor = (vscode.window.activeTextEditor = {
        document,
        selection: { active: offset },
        revealRange() {},
        edit(fn: Function) {
          fn({
            replace(
              { start, end }: { start: number; end: number },
              value: string,
            ) {
              edits.push({ start, end, value });
            },
          });
          return true;
        },
      });
      let current = true;
      let approve = false;
      let during = () => {};
      const previews: string[] = [];
      registerDashboardEditing(
        async () => ({
          kind: "dashboard",
          text: dashboard,
          start: prefix.length,
          current: () => current,
        }),
        async (target, _, next) => {
          assert.equal(target, editor);
          previews.push(next);
          during();
          return approve;
        },
      );
      const run = () => commands["spook." + command]();
      const expected = text.replace(before, replacement);
      await run();
      assert.deepEqual(previews, [expected]);
      assert.deepEqual(edits, []);
      approve = true;
      during = () => {
        current = false;
      };
      await run();
      current = true;
      during = () => {
        vscode.window.activeTextEditor = undefined;
      };
      await run();
      assert.deepEqual(edits, []);
      vscode.window.activeTextEditor = editor;
      during = () => {};
      await run();
      assert.deepEqual(previews, Array(4).fill(expected));
      const start = text.indexOf(before);
      assert.deepEqual(edits, [
        { start, end: start + before.length, value: replacement },
      ]);
    },
  );
}
