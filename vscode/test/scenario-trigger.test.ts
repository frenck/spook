import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { triggerChoices } from "../src/editor/dry-run.ts";
import { triggerFingerprints } from "../src/editor/scenario-trigger.ts";

const motion = {
  trigger: "state",
  entity_id: ["light.a", "light.b"],
  to: "on",
};
const event = {
  trigger: "event",
  event_type: "door",
  event_data: { alias: "inside", zone: 3 },
};

test("a trigger follows a move, alias change and reordered YAML keys", async () => {
  const original = await triggerFingerprints({
    triggers: [{ ...event, alias: "Old name" }, motion],
  });
  const moved = await triggerFingerprints({
    triggers: [
      motion,
      {
        event_data: { zone: 3, alias: "inside" },
        alias: "New name",
        trigger: "event",
        event_type: "door",
      },
    ],
  });
  const expected = createHash("sha256")
    .update(
      '{"event_data":{"alias":"inside","zone":3},"event_type":"door","trigger":"event"}',
    )
    .digest("hex");
  assert.equal(original.get(0), expected);
  assert.equal(moved.get(1), expected);
  assert.equal(moved.get(0), original.get(1));
});

test("nested aliases, IDs, list order and other settings affect the fingerprint", async () => {
  const triggers = [
    event,
    { ...event, event_data: { ...event.event_data, alias: "outside" } },
    motion,
    { ...motion, id: "motion" },
    { ...motion, entity_id: ["light.b", "light.a"] },
    { ...motion, enabled: true },
  ];
  const hashes = await triggerFingerprints({ triggers });
  assert.equal(new Set(hashes.values()).size, triggers.length);
});

test("grouped triggers retain the dry run indices across disabled entries", async () => {
  const config = {
    triggers: [
      { trigger: "event", enabled: false },
      { triggers: [motion, { ...motion, enabled: false }, event] },
    ],
  };
  const hashes = await triggerFingerprints(config);
  assert.deepEqual(
    [...hashes.keys()],
    triggerChoices(config).map((choice) => choice.index),
  );
  assert.deepEqual([...hashes.keys()], [1, 3]);
  const legacy = await triggerFingerprints({
    trigger: { platform: "time", at: "08:00:00" },
  });
  assert.match(legacy.get(0)!, /^[0-9a-f]{64}$/);
});

test("all copies of an ambiguous trigger are omitted", async () => {
  const hashes = await triggerFingerprints({
    triggers: [
      motion,
      event,
      { ...motion, alias: "Duplicate" },
      { triggers: [motion] },
    ],
  });
  assert.deepEqual([...hashes.keys()], [1]);
  assert.equal((await triggerFingerprints({})).size, 0);
  assert.equal(
    (await triggerFingerprints({ trigger: motion, triggers: [event] })).size,
    0,
  );
});
