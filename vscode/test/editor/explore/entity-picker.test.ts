import test from "node:test";
import assert from "node:assert/strict";
import type { Remote } from "../../../src/connection/session.ts";
import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";
import { pickEntity, window } from "./quick-pick-host.ts";

const script: Leaf = {
  kind: "entity",
  name: "Hallway",
  id: "script.hallway",
  source: "managed",
  labels: [],
  search: "",
};
const helper: Leaf = {
  ...script,
  id: "input_number.lux",
  name: "Lux",
  source: "helper",
  entity: { id: "input_number.lux", state: "12", editable: false },
};
type Row = { leaf: Leaf; buttons: { action: string }[] };

function open(capabilities: string[], local = false) {
  const controller = new AbortController();
  const remote = { client: { result: { capabilities } } } as unknown as Remote;
  let disposed = false;
  let click: (event: { item: Row; button: Row["buttons"][number] }) => void;
  let close: () => void;
  const picker = {
    items: [] as Row[],
    onDidChangeValue() {},
    onDidAccept() {},
    onDidTriggerItemButton(fn: typeof click) {
      click = fn;
    },
    onDidHide(fn: typeof close) {
      close = fn;
    },
    hide() {
      close();
    },
    show() {},
    dispose() {
      disposed = true;
    },
  };
  window.createQuickPick = () => picker;
  const result = pickEntity(
    "Home",
    [script, helper, { ...helper, id: "input_number.ui", entity: undefined }],
    "Find entity",
    controller.signal,
    { remote, local },
  );
  return {
    result,
    controller,
    disposed: () => disposed,
    buttons: (i: number) => picker.items[i].buttons.map((b) => b.action),
    press(i: number) {
      const item = picker.items[i];
      click({ item, button: item.buttons[0] });
    },
  };
}

test("shortcuts use the clicked row and distinguish managed, YAML and unconfirmed helper definitions", async () => {
  const h = open(["script.open", "editor.search"], true);
  assert.deepEqual(h.buttons(0), ["definition", "references", "openEntity"]);
  assert.deepEqual(h.buttons(1), ["definition", "references", "openEntity"]);
  assert.deepEqual(h.buttons(2), ["references", "openEntity"]);
  h.press(1);
  assert.deepEqual(await h.result, { leaf: helper, action: "definition" });
  assert.ok(h.disposed());
});

test("restricted homes offer only available shortcuts and a home switch releases the picker", async () => {
  const local = open([], true);
  assert.deepEqual(local.buttons(0), ["localReferences", "openEntity"]);
  local.press(0);
  assert.equal((await local.result)?.action, "localReferences");
  const h = open([]);
  assert.deepEqual(h.buttons(1), ["openEntity"]);
  h.controller.abort();
  assert.equal(await h.result, undefined);
  assert.ok(h.disposed());
});
