import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { homeData } from "../../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {registerCommand(name, run) {this.name = name; this.run = run}};
  export const window = {showInformationMessage() {}, showWarningMessage() {}};
  export const workspace = {};
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class WorkspaceEdit {
    replace(uri, {start, end}, value) {this.change = {uri, start, end, value}}
  }
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerTargetPicker } =
  await import("../../../../src/editor/validation/capabilities/picker.ts");
hooks.deregister();

function setup(prefix = "", quote = "'") {
  const text = `actions:
  - action: light.turn_on
    target: {entity_id: [light.keep, ${quote}switch.hall${quote}]}`;
  const file = prefix + text;
  const uri = {
    scheme: prefix ? "file" : "spook",
    toString: () => "test://home",
  };
  const doc = {
    uri,
    version: 5,
    isClosed: false,
    getText: () => file,
    positionAt: (i: number) => i,
  };
  const requests: string[] = [];
  const edits: unknown[] = [];
  const state = {
    current: true,
    available: true,
    picks: 0,
    closeOnRefresh: false,
  };
  workspace.textDocuments = [doc];
  workspace.isTrusted = true;
  workspace.applyEdit = async (edit: { change: unknown }) => {
    edits.push(edit.change);
    return true;
  };
  window.showQuickPick = async (choices: { id: string }[]) => {
    state.picks++;
    return choices.find((item) => item.id === "light.hall");
  };
  const data = homeData({
    async request<T>(type: string) {
      requests.push(type);
      if (state.closeOnRefresh && state.picks) doc.isClosed = true;
      if (type === "get_services")
        return {
          light: { turn_on: { target: { entity: { domain: "light" } } } },
        } as T;
      if (type === "get_states")
        return [
          { entity_id: "switch.hall", state: "on", attributes: {} },
          {
            entity_id: "light.hall",
            state: state.available ? "on" : "unavailable",
            attributes: {},
          },
        ] as T;
      throw new Error("Unexpected request");
    },
  });
  registerTargetPicker(async () => ({
    text,
    start: prefix.length,
    kind: "automation",
    data,
    current: () => state.current,
  }));
  assert.equal(commands.name, "spook.chooseActionTarget");
  const start = file.indexOf(quote + "switch.hall");
  const run = () => commands.run({ ...uri }, 5, start + 1);
  return { state, doc, requests, edits, run, start };
}

test("refresh choices and replace just one literal in managed and linked YAML", async () => {
  for (const [prefix, quote] of [
    ["", "'"],
    ["# Linked\n", '"'],
    ["", ""],
  ]) {
    const { doc, requests, edits, run, start } = setup(prefix, quote);
    await run();
    assert.deepEqual(requests, [
      "get_services",
      "get_states",
      "get_services",
      "get_states",
    ]);
    assert.deepEqual(edits, [
      {
        uri: doc.uri,
        start,
        end: start + "switch.hall".length + 2 * quote.length,
        value: quote + "light.hall" + quote,
      },
    ]);
  }
});

test("reject missing, outdated, untrusted or anchored sources before requesting choices", async () => {
  for (const reason of ["closed", "missing", "stale", "trust", "anchor"]) {
    const { doc, requests, run, edits } = setup(
      reason === "anchor" ? "&shared\n" : "# Linked\n",
    );
    if (reason === "closed") doc.isClosed = true;
    if (reason === "missing") workspace.textDocuments = [];
    if (reason === "stale") doc.version++;
    if (reason === "trust") workspace.isTrusted = false;
    await run();
    assert.deepEqual(requests, [], reason);
    assert.deepEqual(edits, [], reason);
  }
});

test("do not edit when cancelled, stale or the replacement becomes unavailable", async () => {
  for (const reason of [
    "cancel",
    "version",
    "closed",
    "home",
    "trust",
    "unavailable",
  ]) {
    const { doc, state, run, edits, requests } = setup("# Linked\n");
    const pick = window.showQuickPick;
    window.showQuickPick = async (choices: unknown[]) => {
      const result = await pick(choices);
      if (reason === "cancel") return;
      if (reason === "version") doc.version++;
      if (reason === "closed") doc.isClosed = true;
      if (reason === "home") state.current = false;
      if (reason === "trust") workspace.isTrusted = false;
      if (reason === "unavailable") state.available = false;
      return result;
    };
    await run();
    assert.equal(state.picks, 1, reason);
    assert.equal(requests.length, reason === "unavailable" ? 4 : 2, reason);
    assert.deepEqual(edits, [], reason);
  }
});

test("ignore refreshed choices after the document closes", async () => {
  const { state, doc, requests, edits, run } = setup();
  state.closeOnRefresh = true;
  await run();
  assert.equal(doc.isClosed, true);
  assert.equal(requests.length, 4);
  assert.deepEqual(edits, []);
});
