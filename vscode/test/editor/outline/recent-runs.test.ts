import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";

import type { Remote } from "../../../src/connection/session.ts";
import { type DocumentKind, Draft } from "../../../src/editor/drafts/draft.ts";
import {
  type RecentRun,
  recentRuns,
  watchRuns,
} from "../../../src/editor/outline/recent-runs.ts";
import { runTimestamp } from "../../../src/editor/runs/trace-data.ts";

function draft(kind: DocumentKind, key = "77") {
  return new Draft(
    "home",
    { kind, id: kind + ".hall" },
    { key, revision: "1", config: {}, ownership: "managed" },
  );
}

function fixture(result: unknown) {
  const calls: unknown[] = [];
  const remote = {
    home: "home",
    address: "home",
    client: {
      result: { capabilities: [] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        if (result instanceof Error) throw result;
        return result;
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

function recording(index: number) {
  return {
    domain: "automation",
    item_id: "77",
    run_id: String(index),
    timestamp: { start: new Date(index * 1000).toISOString() },
    script_execution: "finished",
  };
}

test("only the five newest distinct runs of the managed automation appear", async () => {
  const { remote, calls } = fixture([
    ...Array.from({ length: 7 }, (_, index) => recording(index)),
    recording(6),
    { ...recording(7), item_id: "automation.hall" },
    { ...recording(8), domain: "script" },
    { ...recording(9), run_id: "" },
    { ...recording(10), timestamp: null },
  ]);
  const rows = await recentRuns(remote, draft("automation"));
  assert.deepEqual(calls, [
    ["trace/list", { domain: "automation", item_id: "77" }],
  ]);
  assert.deepEqual(
    rows.map((row) => row.match.run.id),
    ["6", "5", "4", "3", "2"],
  );
  const [first] = rows;
  assert.equal(first.label, "Finished");
  assert.equal(first.icon, "pass");
  assert.equal(first.description, runTimestamp({}, first.match.run));
  assert.equal(first.match.id, "automation.hall");
  assert.equal(first.match.key, "77");
  assert.equal(first.match.domain, "automation");
});

test("script runs retain their exact identity and omit private details", async () => {
  const { remote, calls } = fixture([
    {
      ...recording(1),
      domain: "script",
      item_id: "old_name",
      error: "private details",
      trigger: "private payload",
    },
  ]);
  const [row] = await recentRuns(remote, draft("script", "old_name"));
  assert.deepEqual(calls, [
    ["trace/list", { domain: "script", item_id: "old_name" }],
  ]);
  assert.equal(row.match.domain, "script");
  assert.equal(row.match.id, "script.hall");
  assert.equal(row.match.key, "old_name");
  assert.equal(row.match.run.id, "1");
  assert.equal(row.label, "Failed");
  assert.equal(row.icon, "error");
  assert.doesNotMatch(JSON.stringify(row), /private/);
});

test("drafts without a recording source never request history", async () => {
  const { remote, calls } = fixture([]);
  for (const item of [
    draft("dashboard"),
    draft("script", "new:script"),
    draft("automation", ""),
  ])
    assert.deepEqual(await recentRuns(remote, item), []);
  remote.home = "other";
  assert.deepEqual(await recentRuns(remote, draft("automation")), []);
  assert.deepEqual(calls, []);
});

test("empty history is distinct from an unavailable recording list", async () => {
  const item = draft("script");
  assert.deepEqual(await recentRuns(fixture([]).remote, item), []);
  for (const value of [null, new Error("private details")])
    await assert.rejects(recentRuns(fixture(value).remote, item), {
      message: "Could not load recorded runs.",
    });
});

function watcher(
  item: Draft,
  request: () => Promise<unknown>,
  ready?: Promise<void>,
) {
  const updates: (RecentRun[] | undefined)[] = [];
  let send!: (event: unknown) => void;
  let released = 0;
  let subscription: unknown;
  const remote = {
    home: "home",
    address: "home",
    client: {
      result: { capabilities: [] },
      request,
      async subscribe(type: string, fields: unknown, listener: typeof send) {
        subscription = [type, fields];
        send = listener;
        await ready;
        return () => released++;
      },
    },
  } as unknown as Remote;
  const stop = watchRuns(remote, item, (rows) => updates.push(rows));
  return { send, stop, updates, subscription, released: () => released };
}

test("matching starts coalesce and running records refresh until completion", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let value: unknown = [];
  const { send, stop, updates, subscription } = watcher(
    draft("automation"),
    async () => value,
  );
  assert.deepEqual(subscription, [
    "subscribe_events",
    { event_type: "automation_triggered" },
  ]);
  await flush();
  send(null);
  send({ data: { entity_id: "automation.other" } });
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual([...updates], [[]]);
  value = [{ ...recording(1), state: "running" }];
  const event = { data: { entity_id: "automation.hall" } };
  send(event);
  t.mock.timers.tick(200);
  send(event);
  t.mock.timers.tick(200);
  await flush();
  assert.equal(updates.length, 1);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(updates[1]?.[0].label, "Running");
  value = [recording(1)];
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(updates[2]?.[0].label, "Finished");
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(updates.length, 3);
  stop();
});

test("script polling is bounded and a new start can recover from a failed list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let value: unknown = null;
  const { send, stop, updates, subscription } = watcher(
    draft("script"),
    async () => value,
  );
  assert.deepEqual(subscription, [
    "subscribe_events",
    { event_type: "script_started" },
  ]);
  await flush();
  assert.deepEqual(updates, [undefined]);
  value = [{ ...recording(1), domain: "script", state: "running" }];
  send({ data: { entity_id: "script.hall" } });
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(60000);
    await flush();
  }
  assert.equal(updates.length, 8);
  stop();
});

test("discard superseded responses and release subscriptions arriving after disposal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let resolve!: () => void;
  const ready = new Promise<void>((done) => (resolve = done));
  let calls = 0;
  const { send, stop, updates, released } = watcher(
    draft("automation"),
    async () => [recording(++calls)],
    ready,
  );
  const event = { data: { entity_id: "automation.hall" } };
  send(event);
  await flush();
  assert.deepEqual(updates, []);
  t.mock.timers.tick(300);
  assert.equal(calls, 2);
  stop();
  stop();
  resolve();
  send(event);
  await flush();
  t.mock.timers.tick(60000);
  assert.equal(calls, 2);
  assert.equal(released(), 1);
  assert.deepEqual(updates, []);
});

test("show the recorded duration and trigger without raw event data", async () => {
  const entry = recording(1);
  const { remote } = fixture([
    {
      ...entry,
      timestamp: { ...entry.timestamp, finish: new Date(2500).toISOString() },
      trigger: "time pattern",
    },
  ]);
  const [first] = await recentRuns(remote, draft("automation"));
  assert.equal(
    first.description,
    runTimestamp({}, first.match.run) + " · 1.5 s · time pattern",
  );
});
