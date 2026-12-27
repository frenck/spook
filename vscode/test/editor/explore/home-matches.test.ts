import assert from "node:assert/strict";
import test from "node:test";

import {
  type HomeMatch,
  homeMatches,
  members,
} from "../../../src/editor/explore/home-matches.ts";
import { inventory } from "../../../src/editor/explore/tree/inventory.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

const room: HomeMatch = {
  kind: "area",
  id: "cafe\u0301-２",
  name: "Café ☕",
  partial: false,
};

test("decode ranked matches without retaining unrelated response fields", () => {
  const matches = [
    room,
    { ...room, kind: "label", partial: true },
    { kind: "entity", id: "light.desk", name: "书桌灯", partial: false },
  ];
  assert.deepEqual(
    homeMatches({
      matches: matches.map((row) => ({ ...row, extra: 1 })),
      more: false,
    }),
    { matches, more: false },
  );
  const many = Array.from({ length: 100 }, (_, i) => ({
    ...room,
    id: String(i),
  }));
  assert.deepEqual(homeMatches({ matches: many, more: true }), {
    matches: many,
    more: true,
  });
  assert.equal(
    homeMatches({ matches: [...many, room], more: true }),
    undefined,
  );
});

test("reject malformed and duplicate matches as a whole", () => {
  for (const value of [
    null,
    {},
    { matches: {}, more: false },
    { matches: [], more: 0 },
  ])
    assert.equal(homeMatches(value), undefined);
  for (const row of [
    null,
    { ...room, partial: true },
    { ...room, kind: "script" },
    { ...room, kind: "entity" },
    { ...room, id: "room/desk" },
    { ...room, id: "" },
    { ...room, name: "  " },
    { ...room, name: "Desk\nLamp" },
    { ...room, partial: 1 },
  ])
    assert.equal(homeMatches({ matches: [room, row], more: false }), undefined);
});

test("resolve members by inventory IDs, respecting area overrides and inherited labels", () => {
  const leaves = inventory(
    targetRegistry({
      entities: [
        { id: "light.desk", device_id: "lamp" },
        { id: "light.other", device_id: "lamp", area_id: "other" },
        { id: "light.third", labels: ["shared"] },
      ],
      devices: [{ id: "lamp", area_id: room.id, labels: ["shared"] }],
      areas: [
        { id: room.id, floor_id: "up", labels: ["warm"] },
        { id: "other" },
      ],
      floors: [{ id: "up" }],
      labels: [{ id: "shared" }, { id: "warm" }],
    }),
    [],
  ).entities;
  const ids = (kind: HomeMatch["kind"], id: string) =>
    members({ ...room, kind, id }, leaves.values()).map((leaf) => leaf.id);
  assert.deepEqual(ids("entity", "light.other"), ["light.other"]);
  assert.deepEqual(ids("area", room.id), ["light.desk"]);
  assert.deepEqual(ids("floor", "up"), ["light.desk"]);
  assert.deepEqual(ids("device", "lamp"), ["light.desk", "light.other"]);
  assert.deepEqual(ids("label", "warm"), ["light.desk"]);
  assert.deepEqual(ids("label", "shared"), [...leaves.keys()]);
  assert.deepEqual(ids("area", room.name), []);
});
