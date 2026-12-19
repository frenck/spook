import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { indexNodes } from "../../../src/editor/outline/nodes.ts";
import { resolvedTargets } from "../../../src/editor/outline/resolved-targets.ts";

const active = () => false;
const source = (text: string): CompletionSource => ({
  text,
  start: 0,
  kind: "automation",
  current: () => true,
});
const result = {
  includes: [
    { type: "area", id: "hall", entities: ["light.hall", "light.desk"] },
    { type: "area", id: "entry", entities: ["light.hall"] },
  ],
  excludes: [
    { type: "label", id: "keep", removed: [{ entities: ["light.desk"] }] },
  ],
};

function home(answer = (): unknown => result) {
  const calls: unknown[] = [];
  const remote = {
    client: {
      async request(type: string, data: unknown) {
        calls.push([type, data]);
        return answer();
      },
    },
  } as unknown as Remote;
  return { calls, remote };
}

const actions = `actions:
  - action: light.turn_on
    data: {message: private}
    target: {area_id: [hall, entry, hall], exclude: {label_id: keep}}
  - if: []
    then:
      - service: light.turn_off
        target: {exclude: {label_id: keep}, area_id: [entry, hall]}`;

test("share a lookup across steps and link each included entity to its own target", async () => {
  const { calls, remote } = home();
  const group = await resolvedTargets(remote, source(actions), active);
  assert.deepEqual(calls, [
    [
      "explain_target",
      {
        target: { area_id: ["entry", "hall"], exclude: { label_id: ["keep"] } },
      },
    ],
  ]);
  assert.ok(group);
  assert.deepEqual(
    group.children.map((step) => step.label),
    ["light.turn_on", "light.turn_off"],
  );
  const { places, entities } = indexNodes([group]);
  assert.deepEqual(entities, ["light.hall"]);
  assert.equal(places.size, 4);
  for (const [index, step] of group.children.entries()) {
    assert.equal(step.children.length, 1);
    assert.deepEqual(step.children[0].target, step.target);
    assert.equal(
      step.target?.start,
      actions.indexOf(
        "{",
        index ? actions.indexOf("then:") : actions.indexOf("target:"),
      ),
    );
  }
});

test("never send linked, dynamic, implicit, ambiguous or entity-only selections", async () => {
  const { calls, remote } = home();
  for (const value of [
    "area_id: all",
    "device_id: []",
    "label_id: " + "x".repeat(256),
    "area_id: [" +
      Array.from({ length: 33 }, (_, i) => "room_" + i).join(", ") +
      "]",
    "entity_id: light.hall",
    "exclude: {area_id: hall}",
    "floor_id: [ground, '{{ which }}']",
    "area_id: hall, exclude: {label_id: '{{ which }}'}",
    "area_id: hall, other: private",
    "area_id: !secret hall",
    "label_id: &label hall",
    "area_id: hall}, data: {entity_id: light.hall",
    "area_id: hall}, service: light.turn_off, data: {",
  ]) {
    const text = `actions: [{action: light.turn_on, target: {${value}}}]`;
    assert.equal(
      await resolvedTargets(remote, source(text), active),
      undefined,
      value,
    );
  }
  await resolvedTargets(
    remote,
    { ...source(actions), documentEntities: () => [] },
    active,
  );
  assert.deepEqual(calls, []);
});

const many =
  "sequence:\n" +
  Array.from(
    { length: 12 },
    (_, i) => `  - action: light.turn_on\n    target: {device_id: device_${i}}`,
  ).join("\n");
const script = { ...source(many), kind: "script" } as const;

test("bound both background requests and entity rows", async () => {
  const { calls, remote } = home(() => ({
    includes: [
      {
        type: "device",
        id: "device_0",
        entities: Array.from({ length: 40 }, (_, i) => "light.test_" + i),
      },
    ],
    excludes: [],
  }));
  const group = await resolvedTargets(remote, script, active);
  assert.equal(calls.length, 8);
  assert.equal(group?.children.length, 8);
  assert.match(group!.description!, /Partial/);
  assert.equal(group?.children[0].children.length, 32);
  assert.match(group!.children[0].description!, /32 of 40/);
});

test("stop on cancellation, stale documents and unsupported or malformed responses", async () => {
  let cancelled = false;
  const { calls, remote } = home(() => {
    cancelled = true;
    return result;
  });
  assert.equal(
    await resolvedTargets(remote, { ...script, current: () => false }, active),
    undefined,
  );
  assert.equal(calls.length, 0);
  assert.equal(
    await resolvedTargets(remote, script, () => cancelled),
    undefined,
  );
  assert.equal(calls.length, 1);
  for (const answer of [
    () => ({}),
    () => Promise.reject(new Error("unsupported")),
  ]) {
    const failed = home(answer);
    assert.equal(
      await resolvedTargets(failed.remote, script, active),
      undefined,
    );
    assert.equal(failed.calls.length, 1);
  }
});
