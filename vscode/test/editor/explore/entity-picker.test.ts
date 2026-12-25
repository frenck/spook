import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";
import { useDutch } from "../../dutch.ts";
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
type Row = { leaf: Leaf; buttons: { action: string; tooltip: string }[] };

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
  let accept!: () => void;
  let click: (event: { item: Row; button: Row["buttons"][number] }) => void;
  let close: () => void;
  const picker = {
    items: [] as Row[],
    activeItems: [] as Row[],
    value: "",
    busy: false,
    onDidChangeValue(fn: typeof input) {
      input = fn;
    },
    onDidAccept(fn: typeof accept) {
      accept = fn;
    },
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
    accept: () => accept(),
    press(i: number | Row) {
      const item = typeof i === "number" ? picker.items[i] : i;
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

function largeHome() {
  const leaves = Array.from({ length: 1500 }, (_, i) => ({
    ...script,
    id: "script.room_" + i,
    name: "Room " + i,
  }));
  return open(["script.open"], false, leaves);
}

test("rapid Find Entity queries coalesce and stale rows cannot be accepted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = largeHome();
  const { picker } = h;
  const old = picker.items[0];
  picker.activeItems = [old];
  h.type("room 1");
  t.mock.timers.tick(50);
  h.type("room 1499");
  t.mock.timers.tick(50);
  assert.equal(picker.busy, true);
  assert.equal(picker.items.length, 0);
  h.press(old);
  t.mock.timers.tick(50);
  assert.equal(picker.busy, false);
  assert.deepEqual(
    picker.items.map((item) => item.leaf.id),
    ["script.room_1499"],
  );
  h.accept();
  h.press(old);
  picker.activeItems = [picker.items[0]];
  h.accept();
  assert.equal((await h.result)?.leaf.id, "script.room_1499");
});

test("Enter while typing accepts the only match for the latest query", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = largeHome();
  h.picker.activeItems = [h.picker.items[0]];
  h.type("room 1498");
  h.type("room 1499");
  h.accept();
  assert.equal(h.picker.busy, false);
  assert.equal((await h.result)?.leaf.id, "script.room_1499");
});

test("Enter leaves ambiguous, empty and cleared searches open for selection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = largeHome();
  const { picker } = h;
  picker.activeItems = [picker.items[0]];
  for (const query of ["room 149", "unknown", ""]) {
    h.type("room 1499");
    h.type(query);
    h.accept();
    assert.equal(picker.busy, false);
    assert.ok(
      query === "unknown" ? !picker.items.length : picker.items.length > 1,
    );
    const rows = picker.items;
    t.mock.timers.tick(100);
    assert.equal(picker.items, rows);
  }
  picker.activeItems = [picker.items[1]];
  h.accept();
  assert.equal((await h.result)?.leaf.id, "script.room_1");
});

test("closing a large picker cancels pending queries and live refreshes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = largeHome();
  t.mock.timers.tick(150);
  await Promise.resolve();
  h.subscriptions[0].send({ a: { "script.room_0": { s: "on" } } });
  h.type("room 1");
  t.mock.timers.tick(50);
  h.type("room 1499");
  t.mock.timers.tick(55);
  assert.deepEqual(h.picker.items, []);
  h.controller.abort();
  assert.equal(await h.result, undefined);
  t.mock.timers.tick(300);
  assert.ok(h.disposed());
  assert.deepEqual(h.picker.items, []);
  assert.equal(h.subscriptions.length, 1);
});

test("an exact ID accepts the latest row before the host updates its active selection", async () => {
  const h = open([]);
  h.picker.activeItems = [h.picker.items[0]];
  h.type("input_number.lux");
  assert.deepEqual(
    h.picker.items.map((item) => item.leaf.id),
    ["input_number.lux"],
  );
  h.accept();
  h.controller.abort();
  assert.equal((await h.result)?.leaf.id, "input_number.lux");
});

test("entity shortcuts use the editor language", async (t) => {
  useDutch(t);
  const h = open(["editor.search", "script.open"]);
  assert.deepEqual(
    h.picker.items[0].buttons.map((b) => b.tooltip),
    [
      "Definitie openen",
      "Zoek alle referenties…",
      "Zoek entiteit in Home Assistant",
    ],
  );
  h.controller.abort();
  await h.result;
});

test("the title says when typing more shows more", async () => {
  const many = Array.from({ length: 251 }, (_, i) => ({
    ...script,
    id: "script.night_" + i,
    name: "Night " + i,
  }));
  const h = open([], false, many);
  const title = () => (h.picker as { title?: string }).title;
  assert.equal(title(), "Find entity · Home · First 250. Type more.");
  h.type("night 25");
  assert.equal(title(), "Find entity · Home");
  h.controller.abort();
  await h.result;
});
