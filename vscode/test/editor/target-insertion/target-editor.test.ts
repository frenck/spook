import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";
import { parse } from "yaml";

import type { Remote } from "../../../src/connection/session.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand(name, run) { this[name] = run } };
  export const window = {};
  export class Range { constructor(start, end) { Object.assign(this, {start, end}) } }
  export class SnippetString { constructor(value) { this.value = value } }
`);
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerTargetInsertion } =
  await import("../../../src/editor/target-insertion/target-editor.ts");
hooks.deregister();

type Choice = { id: string; label: string; field?: string };

async function insert(change?: "membership" | "editor" | "connection") {
  const text = "actions: []";
  const checks: unknown[] = [];
  const messages: string[] = [];
  const edits: string[] = [];
  const selection = {
    active: text.length,
    isEmpty: true,
    isEqual: (other: unknown): boolean => other === selection,
  };
  const editor = {
    document: {
      uri: { scheme: "spook" },
      version: 1,
      offsetAt: (offset: number) => offset,
      positionAt: (offset: number) => offset,
    },
    selection,
    selections: [selection],
    async insertSnippet(
      { value }: { value: string },
      { start, end }: { start: number; end: number },
    ) {
      edits.push(text.slice(0, start) + value + text.slice(end));
      return true;
    },
  };
  const client = {
    async request<T>(type: string, fields?: Record<string, unknown>) {
      if (type === "spook/editor/target_registry")
        return {
          floors: [{ id: "upper", name: "First floor" }],
          areas: [{ id: "office", name: "Office", floor_id: "upper" }],
          entities: [{ id: "light.desk", area_id: "office" }],
        } as T;
      if (type === "get_states")
        return [{ entity_id: "light.desk", state: "off", attributes: {} }] as T;
      if (type === "get_services")
        return {
          light: { turn_on: { name: "Turn on", target: { entity: {} } } },
        } as T;
      if (type === "get_services_for_target") {
        checks.push(fields);
        if (checks.length === 2) {
          if (change === "membership") return [] as T;
          if (change === "connection") remote = { ...remote };
        }
        return ["light.turn_on"] as T;
      }
      throw new Error("Unexpected request " + type);
    },
  };
  let remote = { home: "https://home.example/", client } as unknown as Remote;
  const data = homeData(client, ["target.registry"]);
  window.activeTextEditor = editor;
  window.showInformationMessage = window.showWarningMessage = (
    message: string,
  ) => messages.push(message);
  let picks = 0;
  window.createQuickPick = () => {
    let accept: () => void;
    return {
      items: [] as Choice[],
      selectedItems: [] as Choice[],
      onDidChangeValue() {},
      onDidAccept(fn: () => void) {
        accept = fn;
      },
      onDidHide() {},
      dispose() {},
      show() {
        picks++;
        const floor = this.items.find((row) => row.field === "floor_id");
        assert.ok(floor);
        assert.match(floor.label, /First floor/);
        assert.equal(floor.id, "upper");
        this.selectedItems = [floor];
        accept();
      },
    };
  };
  window.showQuickPick = async (rows: Choice[]) => {
    picks++;
    const action = rows.find((row) => row.id === "light.turn_on");
    assert.ok(action);
    assert.match(action.label, /Turn on/);
    if (change === "editor") window.activeTextEditor = { ...editor };
    return action;
  };
  registerTargetInsertion(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => ({
      data,
      text,
      kind: "automation",
      start: 0,
      current: () => true,
    }),
  );
  await commands["spook.insertForTarget"]();
  assert.equal(picks, 2);
  assert.deepEqual(
    checks,
    Array(change === "editor" ? 1 : 2).fill({ target: { floor_id: "upper" } }),
  );
  return { edits, messages };
}

test("pick a floor and action by friendly name, recheck applicability and insert the original IDs", async () => {
  const { edits, messages } = await insert();
  assert.deepEqual(messages, []);
  assert.equal(edits.length, 1);
  assert.deepEqual(parse(edits[0]), {
    actions: [{ action: "light.turn_on", target: { floor_id: "upper" } }],
  });
});

test("notify instead of inserting when the floor no longer supports the action", async () => {
  const { edits, messages } = await insert("membership");
  assert.deepEqual(edits, []);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /applicable|changed|no longer|available/i);
});

test("switching editors during selection or reconnecting during the final check drops the edit", async () => {
  for (const change of ["editor", "connection"] as const) {
    const { edits, messages } = await insert(change);
    assert.deepEqual(edits, []);
    assert.deepEqual(messages, []);
  }
});
