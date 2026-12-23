import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, env = {}, workspace = { isTrusted: true };
  export const Disposable = {from() {}}, TextEditorRevealType = {};
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
`);
const { commands, window } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerPathCommands } =
  await import("../../../src/editor/navigation/path-commands.ts");
hooks.deregister();

function host(text: string, area: string) {
  let jump!: () => Promise<void>;
  commands.registerCommand = (name: string, run: typeof jump) => {
    if (name === "spook.goToYamlPath") jump = run;
  };
  const executed: string[] = [];
  commands.executeCommand = async (name: string) => executed.push(name);
  const doc = {
    uri: { scheme: "file" },
    version: 1,
    getText: () => text,
    offsetAt: (i: number) => i,
    positionAt: (i: number) => i,
  };
  const selected: string[] = [];
  const messages: string[] = [];
  window.activeTextEditor = {
    document: doc,
    selection: { active: text.lastIndexOf("second") },
    revealRange({ start, end }: { start: number; end: number }) {
      selected.push(text.slice(start, end));
    },
  };
  window.showInputBox = async () =>
    "Invalid value @ data['actions'][0]['action']";
  window.showErrorMessage = window.showWarningMessage = (message: string) =>
    messages.push(message);
  registerPathCommands({
    get: async () => ({
      path: "included.yaml",
      current: () => true,
      data: { domain: () => undefined, area: () => area },
    }),
  } as unknown as Parameters<typeof registerPathCommands>[0]);
  return { jump, doc, selected, messages, executed };
}

test("relative validation paths follow the cursor in included package mappings", async () => {
  const yaml = ["first", "second"]
    .map(
      (name) =>
        name +
        ":\n  automation:\n    - actions:\n        - action: script." +
        name +
        "\n",
    )
    .join("");
  for (const [area, text] of [
    ["packages", yaml],
    ["homeassistant", "packages:\n" + yaml.replace(/^./gm, "  $&")],
  ]) {
    const h = host(text, area);
    await h.jump();
    assert.deepEqual(h.messages, []);
    assert.deepEqual(h.selected, ["script.second"]);
    assert.deepEqual(h.executed, ["workbench.action.focusActiveEditorGroup"]);
  }
});

test("do not infer automations inside unrelated fragments or follow stale paths", async () => {
  const text = "automation:\n  - actions:\n      - action: script.second";
  const h = host(text, "group");
  await h.jump();
  assert.deepEqual(h.selected, []);
  assert.deepEqual(h.executed, []);
  assert.match(h.messages[0], /could not find/i);
  const stale = host(text, "root");
  window.showInputBox = async () => {
    stale.doc.version++;
    return "data['actions'][0]['action']";
  };
  await stale.jump();
  assert.deepEqual(stale.selected, []);
  assert.match(stale.messages[0], /changed/i);
});
