import assert from "node:assert/strict";
import test from "node:test";
import {
  recentStates,
  historyLimit,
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
