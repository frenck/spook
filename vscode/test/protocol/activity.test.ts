import assert from "node:assert/strict";
import test from "node:test";

import {
  activity,
  activityGroups,
  subscriptionGroup,
  subscriptionGroups,
} from "../../src/protocol/activity.ts";

test("report completed requests once, including failures, per session", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const session = activity();
  const first = session.start("spook/editor/save_script");
  const second = session.start("get_states");
  const empty = {
    count: 0,
    p50: 0,
    p95: 0,
    failed: 0,
    timeouts: 0,
    groups: [],
  };
  assert.deepEqual(session.snapshot(), empty);
  now = 4.4;
  second("timeout");
  now = 7.6;
  first("success");
  second("success");
  first("disconnected");
  session.start("get_services")("failed");
  session.start("get_config")("disconnected");
  assert.deepEqual(session.snapshot(), {
    count: 4,
    p50: 0,
    p95: 8,
    failed: 3,
    timeouts: 1,
    groups: [
      { label: "Home data", count: 3, p50: 0, p95: 4, failed: 3, timeouts: 1 },
      { label: "Documents", count: 1, p50: 8, p95: 8, failed: 0, timeouts: 0 },
    ],
  });
  assert.deepEqual(activity().snapshot(), empty);
});

test("use nearest ranks over the last 100 completions and evict old failures and groups", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const session = activity();
  const slow = session.start("spook/template/check");
  session.start("subscribe_entities")("timeout");
  session.start("trace/get")("disconnected");
  for (let i = 99; i >= 1; i--) {
    const finish = session.start("spook/editor/validate");
    now += i;
    finish("success");
  }
  slow("success");
  assert.deepEqual(session.snapshot(), {
    count: 100,
    p50: 50,
    p95: 95,
    failed: 0,
    timeouts: 0,
    groups: [
      {
        label: "Validation",
        count: 99,
        p50: 50,
        p95: 95,
        failed: 0,
        timeouts: 0,
      },
      {
        label: "Templates",
        count: 1,
        p50: 4950,
        p95: 4950,
        failed: 0,
        timeouts: 0,
      },
    ],
  });
});

test("only fixed group labels leave the tracker, even for unexpected commands", () => {
  const session = activity();
  for (const name of [
    "__proto__",
    "private-id",
    "trace/private-id",
    "spook/editor/open_private-id",
    "call_service",
    "subscribe_trigger",
  ])
    session.start(name)("success");
  const snapshot = session.snapshot();
  assert.deepEqual(
    snapshot.groups.map(({ label, count }) => ({ label, count })),
    [
      { label: "Other", count: 2 },
      { label: "Actions", count: 1 },
      { label: "Documents", count: 1 },
      { label: "History and traces", count: 1 },
      { label: "Live updates", count: 1 },
    ],
  );
  assert.ok(
    snapshot.groups.every(({ label }) => activityGroups.includes(label)),
  );
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /private-id|__proto__|call_service|subscribe_trigger/,
  );
  snapshot.groups[0].label = "mutated";
  assert.equal(session.snapshot().groups[0].label, "Other");
});

test("only fixed subscription labels are exposed, even for custom commands", () => {
  const labels = [
    "subscribe_trigger",
    "subscribe_condition",
    "render_template",
    "subscribe_entities",
    "subscribe_events",
    "subscribe_trigger/private",
    "__proto__",
  ].map(subscriptionGroup);
  assert.deepEqual(labels, [
    "Triggers",
    "Conditions",
    "Templates",
    "Entity states",
    "Events",
    "Other",
    "Other",
  ]);
  assert.deepEqual([...new Set(labels)], subscriptionGroups);
});
