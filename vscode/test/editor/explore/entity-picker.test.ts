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

function open(
  capabilities: string[],
  local = false,
  leaves: Leaf[] = [
    script,
    helper,
    { ...helper, id: "input_number.ui", entity: undefined },
  ],
) {
  const controller = new AbortController();
  const subscriptions: { ids: string[]; send: (event: unknown) => void }[] = [];
  const remote = {
    client: {
      result: { capabilities },
      async subscribe(
        type: string,
        fields: { entity_ids: string[] },
        send: (event: unknown) => void,
      ) {
        assert.equal(type, "subscribe_entities");
        subscriptions.push({ ids: fields.entity_ids, send });
        return () => {};
      },
    },
  } as unknown as Remote;
  let input!: (value: string) => void;
  let disposed = false;
  let click: (event: { item: Row; button: Row["buttons"][number] }) => void;
  let close: () => void;
  const picker = {
    items: [] as Row[],
    activeItems: [] as Row[],
    value: "",
    onDidChangeValue(fn: typeof input) {
      input = fn;
    },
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
  const result = pickEntity("Home", leaves, "Find entity", controller.signal, {
    remote,
    local,
  });
  return {
    result,
    controller,
    subscriptions,
    picker,
    type(query: string) {
      picker.value = query;
      input(query);
    },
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

test("live state filtering keeps selection and tracks a hidden match without resubscribing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sensors: Leaf[] = ["east", "west"].map((side) => {
    const id = "sensor.hall_" + side;
    return {
      kind: "entity",
      id,
      name: "Hall " + side,
      search: id,
      labels: [],
      entity: { id, state: "12" },
    };
  });
  const h = open([], false, sensors);
  const { picker, subscriptions } = h;
  const ids = () => picker.items.map((row) => row.leaf.id);
  const both = sensors.map((sensor) => sensor.id);
  h.type("hall 12");
  assert.deepEqual(ids(), both);
  picker.activeItems = [picker.items[1]];
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.deepEqual(
    subscriptions.map((s) => s.ids),
    [both],
  );
  const { send } = subscriptions[0];
  send({ a: { [both[0]]: { s: "12" }, [both[1]]: { s: "12" } } });
  t.mock.timers.tick(150);
  for (const state of ["13", "12"]) {
    send({ c: { [both[0]]: { "+": { s: state } } } });
    t.mock.timers.tick(150);
    t.mock.timers.tick(250);
    assert.deepEqual(ids(), state === "13" ? [both[1]] : both);
    assert.equal(picker.activeItems[0], picker.items.at(-1));
    assert.equal(subscriptions.length, 1);
  }
  h.controller.abort();
  await h.result;
});
