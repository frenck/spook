import assert from "node:assert/strict";
import test from "node:test";

import {
  historyLimit,
  liveHistory,
  recentStates,
} from "../../../../src/editor/explore/inspection/history.ts";

const entity = "light.hall";
const now = Date.parse("2026-01-02T01:00:00Z");
const end = now / 1000;

test("history requests one entity, excludes attributes and skips invalid samples", async () => {
  const client = {
    async request<T>(type: string, args?: Record<string, unknown>) {
      assert.equal(type, "history/history_during_period");
      assert.deepEqual(args, {
        entity_ids: [entity],
        start_time: "2026-01-01T22:00:00.000Z",
        end_time: "2026-01-02T01:00:00.000Z",
        include_start_time_state: false,
        significant_changes_only: true,
        minimal_response: true,
        no_attributes: true,
      });
      return {
        "light.other": [{ s: "other", lu: end }],
        [entity]: [
          null,
          { s: "old", lu: end - 20_000 },
          { s: "on", lu: end - 2.5, a: { private: "ignore" } },
          { s: "on", lc: end - 2.5, lu: end - 2 },
          { s: "off", lu: end },
          { s: 1, lu: end },
          { s: "future", lu: end + 1 },
        ],
      } as T;
    },
  };
  assert.deepEqual(await recentStates(client, entity, now), {
    items: [
      { state: "off", timestamp: now },
      { state: "on", timestamp: now - 2500 },
    ],
    limited: false,
  });
});

test("bound the list to the most recent changes and accept empty history", async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({
    s: String(i),
    lu: end - 250 + i,
  }));
  const client = {
    async request<T>() {
      return { [entity]: rows } as T;
    },
  };
  const { items, limited } = await recentStates(client, entity, now);
  assert.equal(items.length, historyLimit);
  assert.equal(items[0].state, "249");
  assert.equal(limited, true);
  assert.deepEqual(await recentStates(client, "sensor.other", now), {
    items: [],
    limited: false,
  });
});

test("chart includes the initial state, preserves gaps and ignores attribute-only changes", async () => {
  const { chartStates } =
    await import("../../../../src/editor/explore/inspection/history.ts");
  const result = await chartStates(
    {
      async request<T>(_type: string, args?: Record<string, unknown>) {
        assert.equal(args?.include_start_time_state, true);
        assert.deepEqual(args?.entity_ids, [entity]);
        assert.equal(args?.no_attributes, true);
        return {
          [entity]: [
            { s: "13", lu: end - 3601, lc: end - 8000 },
            { s: "13", lu: end - 80, lc: end - 300 },
            { s: "unavailable", lu: end - 70 },
            { s: "14", lu: end - 5 },
            { s: "15", lu: end + 1 },
          ],
        } as T;
      },
    },
    entity,
    1,
    now,
  );
  assert.deepEqual(result.items, [
    { state: "13", timestamp: now - 3600000 },
    { state: "unavailable", timestamp: now - 70000 },
    { state: "14", timestamp: now - 5000 },
  ]);
});

test("disappearing and restored states produce a gap even before Recorder answers", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const h = liveHistory();
  const reading = {
    id: entity,
    state: "11",
    changed: new Date(now).toISOString(),
  };
  h.begin(undefined);
  h.capture(reading);
  t.mock.timers.tick(1000);
  h.capture(undefined);
  t.mock.timers.tick(1000);
  h.capture(reading);
  h.merge({ items: [], start: now - 1000, end: now, limited: false });
  assert.deepEqual(h.plot(3)?.items, [
    { state: "11", timestamp: now },
    { state: "unavailable", timestamp: now + 1000 },
    { state: "11", timestamp: now + 2000 },
  ]);
});
