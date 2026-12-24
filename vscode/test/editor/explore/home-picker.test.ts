import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";
import { searchHome, window } from "./quick-pick-host.ts";

const lamp: Leaf = {
  kind: "entity",
  id: "light.hall",
  name: "Lamp",
  area: "hall",
  device: "a".repeat(32),
  search: "",
  labels: [],
};
const other: Leaf = {
  ...lamp,
  device: "other",
  id: "light.other",
  area: "outside",
};
const response = {
  matches: [
    { kind: "area", id: "hall", name: "Hall", partial: false },
    { kind: "entity", id: lamp.id, name: lamp.name, partial: true },
    { kind: "entity", id: "light.removed", name: "Removed", partial: false },
  ],
  more: false,
};

type Button = { action: string };
type Row = { leaf?: Leaf; buttons?: Button[]; description: string };
class Picker {
  value = "";
  items: Row[] = [];
  activeItems: Row[] = [];
  busy = false;
  disposed = false;
  accept!: () => Promise<void> | void;
  hide!: () => void;
  click!: (event: { item: Row; button: Button }) => void;
  change: (value: string) => void = () => {};
  onDidChangeValue(fn: Picker["change"]) {
    this.change = fn;
  }
  onDidHide(fn: Picker["hide"]) {
    this.hide = fn;
  }
  onDidAccept(fn: Picker["accept"]) {
    this.accept = fn;
  }
  onDidTriggerItemButton(fn: Picker["click"]) {
    this.click = fn;
  }
  show() {}
  dispose() {
    this.disposed = true;
  }
  type(value: string) {
    this.value = value;
    this.change(value);
  }
}

function open(capabilities = ["editor.find", "editor.search"]) {
  const controller = new AbortController();
  const pickers: Picker[] = [];
  window.createQuickPick = () => {
    const picker = new Picker();
    pickers.push(picker);
    return picker;
  };
  const requests: unknown[] = [];
  let reply!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    reply = resolve;
  });
  let send!: (event: unknown) => void;
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    name: "Home",
    client: {
      result: { capabilities },
      async subscribe(_type: string, _fields: unknown, listener: typeof send) {
        send = listener;
        return () => {};
      },
      request(type: string, fields: unknown) {
        requests.push({ type, fields });
        return pending;
      },
    },
  } as unknown as Remote;
  const result = searchHome(
    remote,
    new Map([lamp, other].map((leaf) => [leaf.id, leaf])),
    false,
    controller.signal,
  );
  return {
    pickers,
    picker: pickers[0],
    controller,
    result,
    requests,
    reply,
    emit: (event: unknown) => send(event),
  };
}

test("send only submitted phrases and use the clicked result for shortcuts", async () => {
  const { picker, requests, result, reply } = open();
  for (const value of [" ", "a".repeat(121)]) {
    picker.type(value);
    await picker.accept();
  }
  picker.type("h");
  picker.type(" hall lamp ");
  assert.deepEqual(requests, []);
  const pending = picker.accept();
  assert.ok(picker.busy);
  await picker.accept();
  reply(response);
  await pending;
  assert.equal(picker.value, "");
  assert.equal(picker.items.length, 2);
  const [area, item] = picker.items;
  assert.equal(area.buttons, undefined);
  assert.match(item.description, /Partial match/);
  assert.deepEqual(
    item.buttons?.map((button) => button.action),
    ["references", "openEntity"],
  );
  picker.type("lamp");
  picker.activeItems = [area];
  picker.click({ item, button: item.buttons![0] });
  assert.deepEqual(await result, { leaf: lamp, action: "references" });
  assert.deepEqual(requests, [
    { type: "spook/editor/find", fields: { query: "hall lamp" } },
  ]);
  assert.ok(picker.disposed);
});

test("browse a matched group locally without repeating the request", async () => {
  const { picker, pickers, requests, result, reply } = open();
  picker.type("hall");
  reply(response);
  await picker.accept();
  picker.activeItems = [picker.items[0]];
  await picker.accept();
  const group = pickers[1];
  assert.ok(picker.disposed);
  assert.deepEqual(
    group.items.map((row) => row.leaf),
    [lamp],
  );
  group.activeItems = [group.items[0]];
  await group.accept();
  assert.deepEqual(await result, { leaf: lamp });
  assert.equal(requests.length, 1);
});

test("closing the picker or switching homes discards pending responses", async () => {
  for (const abort of [true, false]) {
    const { picker, pickers, result, controller, reply } = open();
    picker.type("hall");
    const pending = picker.accept();
    if (abort) controller.abort();
    else picker.hide();
    assert.equal(await result, undefined);
    assert.ok(picker.disposed);
    reply(response);
    await pending;
    assert.deepEqual(picker.items, []);
    assert.equal(pickers.length, 1);
  }
  const unsupported = open([]);
  assert.equal(await unsupported.result, undefined);
  assert.deepEqual(unsupported.pickers, []);
});

test("device links work without members, ignore stale rows and require a registry ID", async () => {
  const { picker, result, reply } = open();
  picker.type("device");
  const device = "b".repeat(32);
  reply({
    matches: [device, "invalid", "d".repeat(32)].map((id) => ({
      kind: "device",
      id,
      name: "Device",
      partial: false,
    })),
    more: false,
  });
  await picker.accept();
  const [item, invalid, stale] = picker.items;
  picker.items = [item, invalid];
  assert.equal(invalid.buttons, undefined);
  const button = item.buttons![0];
  assert.equal(button.action, "openDevice");
  picker.activeItems = [invalid];
  picker.click({ item: stale, button: stale.buttons![0] });
  picker.click({ item, button: { ...button } });
  picker.click({ item, button });
  assert.deepEqual(await result, { action: "openDevice", device });
});

const openDevice = "Open Device in Home Assistant";

async function enterGroup(
  kind: "area" | "device",
  id: string,
  outcome: "open" | "dismiss" | "abort" = "dismiss",
) {
  const { picker, pickers, result, reply, controller } = open();
  const prompts: unknown[][] = [];
  window.showInformationMessage = async (
    message: string,
    ...args: unknown[]
  ) => {
    assert.ok(message);
    prompts.push(args);
    if (outcome === "abort") controller.abort();
    return outcome === "dismiss" ? undefined : openDevice;
  };
  picker.type("empty");
  reply({
    matches: [{ kind, id, name: "Empty", partial: false }],
    more: false,
  });
  await picker.accept();
  picker.activeItems = [picker.items[0]];
  await picker.accept();
  const choice = await result;
  assert.ok(picker.disposed);
  assert.equal(pickers.length, 1);
  return { choice, prompts };
}

test("Enter on an empty device opens its page only after confirmation on the same home", async () => {
  const device = "b".repeat(32);
  for (const outcome of ["open", "dismiss", "abort"] as const) {
    const { choice, prompts } = await enterGroup("device", device, outcome);
    assert.deepEqual(prompts, [[{ modal: true }, openDevice]]);
    assert.deepEqual(
      choice,
      outcome === "open" ? { action: "openDevice", device } : undefined,
    );
  }
});

test("Enter on an invalid device or empty area gives information without a link", async () => {
  for (const [kind, id] of [
    ["device", "invalid"],
    ["area", "b".repeat(32)],
  ] as const) {
    const { choice, prompts } = await enterGroup(kind, id);
    assert.deepEqual(prompts, [[]]);
    assert.equal(choice, undefined);
  }
});

test("Enter on a device still browses members and aborting drops a pending link", async () => {
  for (const abort of [true, false]) {
    const { picker, pickers, result, reply, controller } = open();
    picker.type("device");
    reply({
      matches: [
        { kind: "device", id: lamp.device, name: "Device", partial: false },
      ],
      more: false,
    });
    await picker.accept();
    const item = picker.items[0];
    if (abort) {
      picker.click({ item, button: item.buttons![0] });
      controller.abort();
      assert.equal(await result, undefined);
      continue;
    }
    picker.activeItems = [item];
    await picker.accept();
    const group = pickers[1];
    assert.deepEqual(
      group.items.map((row) => row.leaf),
      [lamp],
    );
    group.hide();
    assert.equal(await result, undefined);
  }
});

test("busy results coalesce repaints, keep selection and cancel pending paints on close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { picker, reply, result, emit } = open();
  picker.type("hall");
  reply(response);
  await picker.accept();
  const first = picker.items;
  picker.activeItems = [first[1]];
  t.mock.timers.tick(120);
  emit({ a: { [lamp.id]: { s: "off" } } });
  for (let i = 0; i < 99; i++) {
    emit({ c: { [lamp.id]: { "+": { s: i % 2 ? "off" : "on" } } } });
    t.mock.timers.tick(1);
  }
  assert.equal(picker.items, first);
  t.mock.timers.tick(1);
  assert.notEqual(picker.items, first);
  assert.deepEqual(picker.activeItems, [picker.items[1]]);
  assert.equal(picker.items[1].leaf?.entity?.state, "on");
  const latest = picker.items;
  emit({ c: { [lamp.id]: { "+": { s: "off" } } } });
  picker.hide();
  await result;
  t.mock.timers.tick(100);
  assert.equal(picker.items, latest);
});

test("only a list the home cut short says so", async () => {
  for (const more of [true, false]) {
    const { picker, controller, result, reply } = open();
    picker.type("hall");
    reply({ ...response, more });
    await picker.accept();
    assert.equal(
      (picker as { title?: string }).title,
      more ? "hall · First 100. Narrow your search." : "hall · Home",
    );
    controller.abort();
    await result;
  }
});
