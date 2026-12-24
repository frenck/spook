import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../../src/connection/session.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";
import {
  inventory,
  type Leaf,
} from "../../../../src/editor/explore/tree/inventory.ts";
import { env, window, inspectEntity } from "../quick-pick-host.ts";
import { answerLists, type List } from "../quick-pick.ts";

const id = "sensor.hall";
const leaf: Leaf = {
  id,
  kind: "entity",
  name: "Hall",
  labels: [],
  search: "",
  entity: { id, state: "18.00", unit: "°C" },
};

function host(...steps: (string | undefined)[]) {
  const calls: string[][] = [];
  const copied: string[] = [];
  function answer(items: { action?: string }[]) {
    assert.ok(steps.length, "unexpected picker");
    calls.push(items.flatMap((item) => item.action ?? []));
    const action = steps.shift();
    return action && items.find((item) => item.action === action);
  }
  window.showQuickPick = answer;
  answerLists(window, answer);
  window.setStatusBarMessage = () => {};
  env.clipboard.writeText = (text: string) => copied.push(text);
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    name: "Home",
    client: {
      result: { capabilities: [] as string[] },
      async request(type: string) {
        return type === "get_states"
          ? [{ entity_id: id, attributes: { temperature: 18 } }]
          : { [id]: [{ s: "18", lu: Date.now() / 1000 - 1 }] };
      },
    },
  } as unknown as Remote;
  return { calls, copied, remote };
}

test("reference choices follow the local context and server capabilities independently", async () => {
  const { remote, calls } = host("reveal", "localReferences", "references");
  const inspect = (local = false) =>
    inspectEntity(remote, leaf, () => true, false, local);
  assert.equal(await inspect(), "reveal");
  assert.ok(
    !calls[0].includes("references") && !calls[0].includes("localReferences"),
  );
  assert.equal(await inspect(true), "localReferences");
  assert.ok(!calls[1].includes("references"));
  remote.client.result.capabilities.push("editor.search");
  assert.equal(await inspect(), "references");
  assert.ok(!calls[2].includes("localReferences"));
});

test("copy explicit raw state and Jinja expression, cancel without copying", async () => {
  const { remote, copied } = host("copyState", "copyTemplate", undefined);
  for (let i = 0; i < 3; i++)
    await inspectEntity(remote, leaf, () => true, false);
  assert.deepEqual(copied, ["18.00", "{{ states('sensor.hall') }}"]);
});

test("cancel a drilldown to return to the inspector, cancel the inspector to close", async () => {
  const { remote, calls, copied } = host(
    "history",
    undefined,
    "attributes",
    undefined,
    undefined,
  );
  assert.equal(await inspectEntity(remote, leaf, () => true, false), undefined);
  assert.equal(calls.length, 5);
  assert.deepEqual(copied, []);
});

test("a home switch during the picker prevents a stale copy", async () => {
  const { remote, copied } = host("copyState");
  let active = true;
  answerLists(window, () => {
    active = false;
    return { action: "copyState" };
  });
  await inspectEntity(remote, leaf, () => active, false);
  assert.deepEqual(copied, []);
});

test("open entity search and expose device navigation only for a valid device", async () => {
  const { remote, calls } = host("openEntity", "openDevice", "openDevice");
  const inspect = (device?: string) =>
    inspectEntity(remote, { ...leaf, device }, () => true, false);
  assert.equal(await inspect(), "openEntity");
  assert.ok(!calls[0].includes("openDevice"));
  assert.equal(await inspect("../invalid"), undefined);
  assert.equal(await inspect("1234567890abcdef1234567890abcdef"), "openDevice");
});

test("open definitions only for managed entities or explicit local matches", async () => {
  for (const [id, canOpen, expected] of [
    ["sensor.hall", false, false],
    ["sensor.hall", true, true],
    ["automation.start", undefined, true],
    ["script.start", false, true],
    ["script.start", true, true],
  ] as const) {
    const { remote, calls } = host("definition");
    const result = await inspectEntity(
      remote,
      { ...leaf, id },
      () => true,
      false,
      true,
      canOpen,
    );
    assert.equal(result, expected ? "definition" : undefined);
    assert.equal(
      calls[0].filter((action) => action === "definition").length,
      Number(expected),
    );
  }
});

test("show the owning integration alongside location even without a current state", async () => {
  const { remote } = host();
  const details: string[] = [];
  answerLists(window, (items: { action: string; detail: string }[]) => {
    details.push(items.find((item) => item.action === "copy")!.detail);
  });
  const room = { ...leaf, detail: "Weather station · Patio" };
  await inspectEntity(
    remote,
    {
      ...room,
      integrations: ["homeassistant"],
      domainTitles: { "component.homeassistant.title": "Home Assistant" },
      entity: undefined,
      disabled: true,
    },
    () => true,
    false,
  );
  await inspectEntity(
    remote,
    { ...room, integrations: ["custom_weather"] },
    () => true,
    false,
  );
  await inspectEntity(remote, room, () => true, false);
  assert.match(
    details[0],
    /Integration · Home Assistant \(homeassistant\) · Weather station · Patio/,
  );
  assert.match(details[1], /Integration · Custom weather \(custom_weather\)/);
  assert.doesNotMatch(details[2], /Integration/);
});

test("distinguish a same-name device from the entity and its assigned area", async () => {
  const { remote } = host();
  const device = "a".repeat(32);
  const registry = targetRegistry({
    floors: [{ id: "upper", name: "Upstairs" }],
    areas: [
      { id: "old", name: "Office" },
      { id: "new", name: "Hall", floor_id: "upper" },
    ],
    devices: [{ id: device, name: "Hall · Sensor", area_id: "old" }],
    entities: [
      { id, name: "Hall · Sensor", device_id: device, area_id: "new" },
    ],
  });
  const selected = inventory(registry, []).entities.get(id)!;
  type Row = { action: string; detail?: string; description?: string };
  answerLists(window, (items: Row[]) => {
    const details = items.find((row) => row.action === "copy")?.detail;
    assert.equal(
      details,
      "Device · Hall · Sensor · Area · Hall · Floor · Upstairs",
    );
    const open = items.find((row) => row.action === "openDevice");
    assert.equal(open?.description, "Hall · Sensor");
    return open;
  });
  assert.equal(
    await inspectEntity(remote, selected, () => true, false),
    "openDevice",
  );
});

test("the entity inspector offers Copilot only when enabled", async () => {
  const { remote } = host("explain", "explain");
  assert.equal(await inspectEntity(remote, leaf, () => true, false), undefined);
  assert.equal(
    await inspectEntity(remote, leaf, () => true, false, false, false, true),
    "explain",
  );
});

// What a list started with, and what somebody does in it.
const startOf = ({ value, activeItems: [row] }: List) => [value, row?.label];

test("Escape goes back to the action it came from, with the same search", async () => {
  for (const action of ["history", "attributes"]) {
    const { remote } = host(undefined);
    const starts: unknown[] = [];
    let label = "";
    answerLists(window, (items: { action?: string; label: string }[], list) => {
      if (!items[0].action) return;
      starts.push(startOf(list));
      if (starts.length > 1) return;
      list.value = "sta";
      const row = items.find((item) => item.action === action)!;
      label = row.label;
      return row;
    });
    await inspectEntity(remote, leaf, () => true, false);
    assert.deepEqual(starts, [
      ["", undefined],
      ["sta", label],
    ]);
  }
});

test("Escape from what to copy goes back to the same attribute", async () => {
  const { remote, copied } = host();
  const asked: string[] = [];
  const { client } = remote;
  const request = client.request.bind(client);
  client.request = ((type: string) => {
    asked.push(type);
    return request(type as never, undefined as never);
  }) as typeof client.request;
  const starts: unknown[] = [];
  answerLists(window, (items: { action?: string; name?: string }[], list) => {
    if (items[0].action)
      return starts.length < 3
        ? items.find((item) => item.action === "attributes")
        : undefined;
    starts.push(startOf(list));
    if (starts.length > 2) return;
    list.value = "temp";
    return items.find((item) => item.name === "temperature");
  });
  window.showQuickPick = () => undefined;
  await inspectEntity(remote, leaf, () => true, false);
  assert.deepEqual(starts, [
    ["", undefined],
    ["temp", "temperature"],
    ["temp", "temperature"],
  ]);
  assert.deepEqual(asked, ["get_states"], "the home is not asked again");
  assert.deepEqual(copied, []);
});
