import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { xrayReferences } from "../../../../src/editor/explore/xray/references.ts";
import { useDutch } from "../../../dutch.ts";

const id = "script.lights";
const thing = { entity_id: id, device_id: "a".repeat(32) };
function fixture(value: unknown, capabilities = ["xray.browse"]) {
  const calls: unknown[] = [];
  const remote = {
    client: {
      result: { capabilities },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        if (value instanceof Error) throw value;
        return value;
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

test("only incoming consumer roles and evidence are included for the requested entity", async () => {
  const { remote, calls } = fixture({
    thing,
    uses: {
      automation: [
        {
          id: "automation.start",
          name: "Morning",
          entities: [id],
          roles: ["checks", "starts"],
          unsure: ["template"],
        },
      ],
      script: [
        { id: "script.night", device: true, roles: ["does"] },
        { id, entities: [id] },
      ],
      scene: [
        {
          id: "scene.arrive",
          through: [
            { kind: "area", name: "Hall" },
            { kind: "label", id: "night" },
            { kind: "floor", name: "Upstairs" },
          ],
        },
      ],
      dashboard: [
        {
          id: "home-main",
          entities: [id],
          roles: ["shows"],
          edit_url: "private",
        },
      ],
      helper: [{ id: "sensor.first, sensor.second", entities: [id] }],
      template: [{ id: "sensor.unrelated", entities: ["light.other"] }],
    },
    behind: { uses: { script: [{ id: "script.hub", device: true }] } },
    not_read: { unsure: [{ id: "script.unrelated", name: "private" }] },
  });
  const result = await xrayReferences(remote, id);
  assert.deepEqual(calls, [["spook/xray/impact", { entity_id: id }]]);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.hits, [
    {
      kind: "entity",
      id: "automation.start",
      name: "Morning",
      role: "Trigger, Condition",
      possible: false,
    },
    {
      kind: "entity",
      id: "script.night",
      name: "script.night",
      role: "Action",
      via: "device",
      possible: true,
    },
    {
      kind: "entity",
      id: "scene.arrive",
      name: "scene.arrive",
      role: "Reference",
      via: "area Hall, label night, floor Upstairs",
      possible: false,
    },
    {
      kind: "entity",
      id: "sensor.first",
      name: "sensor.first",
      role: "Reference",
      possible: false,
    },
    {
      kind: "entity",
      id: "sensor.second",
      name: "sensor.second",
      role: "Reference",
      possible: false,
    },
    {
      kind: "dashboard",
      id: "home-main",
      name: "home-main",
      role: "Display",
      possible: false,
    },
  ]);
});

test("reject unrelated responses and unsafe IDs and flag unavailable results", async () => {
  const disabled = fixture({}, []);
  await xrayReferences(disabled.remote, id);
  assert.deepEqual(disabled.calls, []);
  const invalid = fixture({});
  await xrayReferences(invalid.remote, "bad/target");
  assert.deepEqual(invalid.calls, []);
  for (const value of [
    undefined,
    new Error("failed"),
    {
      thing: { entity_id: "other.id" },
      uses: { script: [{ id: "script.other", entities: [id] }] },
    },
  ]) {
    assert.deepEqual(await xrayReferences(fixture(value).remote, id), {
      hits: [],
      truncated: true,
      failed: true,
    });
  }
  const { remote } = fixture({
    thing,
    uses: {
      dashboard: [{ id: "../config", entities: [id] }],
      helper: [{ id: "invalid", entities: [id] }],
      template: [
        { id: "sensor.other", through: [{ kind: "unknown", name: "test" }] },
      ],
    },
  });
  assert.deepEqual(await xrayReferences(remote, id), {
    hits: [],
    truncated: false,
    unread: [],
  });
});

test("mark skipped consumers and cap unique destinations", async () => {
  for (const not_read of [
    { disabled: { script: 1 } },
    { dashboards_not_loaded: ["rooms"] },
    { dashboards_drawn_by_home_assistant: ["home"] },
  ]) {
    assert.equal(
      (await xrayReferences(fixture({ thing, uses: {}, not_read }).remote, id))
        .truncated,
      true,
    );
  }
  const rows = Array.from({ length: 501 }, (_, n) => ({
    id: "automation.a" + n,
    entities: [id],
  }));
  const result = await xrayReferences(
    fixture({ thing, uses: { automation: [rows[0], ...rows] } }).remote,
    id,
  );
  assert.equal(result.hits.length, 500);
  assert.equal(result.hits.at(-1)?.id, "automation.a499");
  assert.equal(result.truncated, true);
});

test("Dutch reference evidence translates the role and route but keeps the area name literal", async (context) => {
  useDutch(context);
  const { remote } = fixture({
    thing,
    uses: {
      script: [
        {
          id: "script.night",
          roles: ["checks"],
          through: [{ kind: "area", name: "Kitchen" }],
        },
      ],
    },
  });
  const { hits } = await xrayReferences(remote, id);
  assert.equal(hits[0].role, "Voorwaarde");
  assert.equal(hits[0].via, "ruimte Kitchen");
});

test("say what was not read, and tell that apart from a question without an answer", async () => {
  const { remote } = fixture({
    thing,
    uses: {},
    not_read: {
      dashboards_not_loaded: ["rooms"],
      dashboards_drawn_by_home_assistant: ["home", "map"],
      disabled: { automation: 2, script: 1 },
      unsure: [{ id: "script.other" }],
    },
  });
  const partial = await xrayReferences(remote, id);
  assert.equal(partial.failed, undefined);
  assert.deepEqual(partial.unread, [
    "1 dashboard that did not load",
    "2 dashboards that Home Assistant draws itself",
    "3 disabled automations and scripts",
    "1 item that could not be read in full",
  ]);
  const failed = await xrayReferences(fixture(new Error("lost")).remote, id);
  assert.equal(failed.failed, true);
});
