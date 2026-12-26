import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { Session } from "../../../../src/connection/session.ts";
import { attach } from "../../../../src/editor/runs/debug/session.ts";
import { fakeRemote } from "../../../home.ts";

const domain = "automation";
const target = { domain, key: "porch" } as const;
const item = { domain, item_id: target.key };
const point = { ...item, node: "action/0", run_id: "*" };

function home(scoped = false) {
  const hits: unknown[] = [];
  const warnings: string[] = [];
  const writes: unknown[] = [];
  const list = [{ ...point, item_id: "other" }];
  let listener: ((value: unknown) => void) | undefined;
  const state = {
    current: true,
    subscriptions: 0,
    releases: 0,
    before: (_type: string) => {},
  };
  const client = {
    result: { capabilities: scoped ? ["debug.scope"] : [] },
    async subscribe(type: string, fields: unknown, onEvent: typeof listener) {
      assert.equal(
        type,
        scoped
          ? "spook/editor/debug_scope"
          : "trace/debug/breakpoint/subscribe",
      );
      assert.deepEqual(fields, scoped ? item : {});
      state.subscriptions++;
      listener = onEvent;
      state.before(type);
      return () => {
        listener = undefined;
        state.releases++;
      };
    },
    async request(type: string, fields: Record<string, string>) {
      state.before(type);
      if (type === "trace/debug/breakpoint/list") return list.slice();
      assert.equal(fields.domain, domain);
      assert.equal(fields.item_id, item.item_id);
      writes.push([type, fields]);
      const run_id = fields.run_id ?? "*";
      const node = fields.node ?? "*";
      const index = list.findIndex(
        (row) =>
          row.run_id === run_id &&
          row.node === node &&
          row.item_id === item.item_id,
      );
      switch (type) {
        case "trace/debug/breakpoint/set":
        case "trace/debug/step":
          if (index < 0) list.push({ ...item, node, run_id });
          break;
        case "trace/debug/breakpoint/clear":
        case "trace/debug/continue":
          if (index >= 0) list.splice(index, 1);
          break;
        case "trace/debug/stop":
          break;
        default:
          assert.fail(type);
      }
    },
  };
  const remote = fakeRemote({ home: "https://example.test", client });
  return {
    remote,
    state,
    list,
    writes,
    hits,
    warnings,
    start: () =>
      attach(
        remote,
        target,
        () => state.current,
        (e) => hits.push(e),
        (s) => warnings.push(s),
      ),
    scopedHit: (run_id: string, scope: unknown) =>
      listener?.({ ...item, node: point.node, run_id, scope }),
    fire: (node = "action/0", run_id = "run", item_id: string = item.item_id) =>
      listener?.({ ...item, item_id, run_id, node }),
  };
}

test("attach refuses existing, racing, and concurrent local sessions without changing other breakpoints", async () => {
  const h = home();
  h.list.push(point);
  await assert.rejects(h.start(), /Another debugger/);
  assert.equal(h.state.subscriptions, 0);
  h.list.pop();
  h.state.before = (type) => {
    if (type.endsWith("subscribe")) h.list.push(point);
  };
  await assert.rejects(h.start(), /Another debugger/);
  assert.equal(h.state.releases, 1);
  h.list.pop();
  h.state.before = () => {};
  const first = h.start();
  await assert.rejects(h.start(), /Another debugger/);
  await (await first).close();
  assert.deepEqual(h.writes, []);
});

test("action breaks, per-run step, stop and continue use exact WebSocket fields and clean up", async () => {
  const h = home();
  const session = await h.start();
  await assert.rejects(session.set(["*", "sequence/0", "action/0/if/0"]));
  await session.set(["action/0", "action/0"]);
  h.fire("action/0", "foreign", "other");
  await assert.rejects(session.resume("foreign", "continue"));
  h.fire();
  await setImmediate();
  await session.resume("run", "step");
  h.fire("action/0/choose/0/sequence/1");
  await setImmediate();
  assert.deepEqual(h.hits, [
    { runId: "run", path: "action/0" },
    { runId: "run", path: "action/0/choose/0/sequence/1" },
  ]);
  await session.resume("run", "stop");
  await assert.rejects(session.resume("run", "stop"));
  h.fire("action/0", "next");
  await setImmediate();
  await session.resume("next", "continue");
  await session.close();
  await session.close();
  assert.equal(h.state.releases, 1);
  assert.deepEqual(h.writes, [
    ["trace/debug/breakpoint/set", { ...item, node: "action/0" }],
    ["trace/debug/step", { ...item, run_id: "run" }],
    ["trace/debug/stop", { ...item, run_id: "run" }],
    ["trace/debug/breakpoint/clear", { ...item, node: "*", run_id: "run" }],
    ["trace/debug/continue", { ...item, run_id: "next" }],
    ["trace/debug/breakpoint/clear", { ...item, node: "action/0" }],
  ]);
  assert.deepEqual(h.list, [{ ...point, item_id: "other" }]);
  assert.deepEqual(h.warnings, []);
});

test("close clears stepping and resumes only pauses from this target even with a late hit", async () => {
  const h = home();
  const session = await h.start();
  await session.set(["action/0"]);
  h.fire();
  await setImmediate();
  await session.resume("run", "step");
  h.fire("action/1");
  h.fire("action/0", "second");
  h.state.current = false;
  await session.close();
  assert.deepEqual(h.writes.slice(-4), [
    ["trace/debug/breakpoint/clear", { ...item, node: "action/0" }],
    ["trace/debug/breakpoint/clear", { ...item, node: "*", run_id: "run" }],
    ["trace/debug/continue", { ...item, run_id: "run" }],
    ["trace/debug/continue", { ...item, run_id: "second" }],
  ]);
  assert.equal(h.hits.length, 1);
  assert.deepEqual(h.warnings, []);
});

test("another client changing this target prevents commands to any run", async () => {
  const h = home();
  const session = await h.start();
  await session.set(["action/0"]);
  h.fire();
  await setImmediate();
  h.list.push({ ...point, node: "*", run_id: "another" });
  await assert.rejects(session.resume("run", "continue"), /Another debugger/);
  await session.close();
  assert.equal(h.writes.length, 1);
  assert.equal(h.state.releases, 1);
  assert.equal(h.warnings.length, 1);
});

test("stale session during a list check cannot set a breakpoint", async () => {
  const h = home();
  const session = await h.start();
  h.state.before = () => {
    h.state.current = false;
  };
  await assert.rejects(session.set(["action/0"]), /no longer active/);
  await session.close();
  assert.deepEqual(h.writes, []);
  assert.equal(h.state.releases, 1);
});

test("disconnect before cleanup warns about unresolved pauses without exposing the error", async () => {
  const h = home();
  const session = await h.start();
  await session.set(["action/0"]);
  h.fire();
  await setImmediate();
  h.state.before = () => {
    throw new Error("private data");
  };
  await session.close();
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /paused runs/);
  assert.doesNotMatch(h.warnings[0], /private/);
  assert.equal(h.state.releases, 1);
});

test("a late set reply is accounted for before detaching without installing further breakpoints", async () => {
  const h = home();
  const session = await h.start();
  h.state.before = (type) => {
    if (type.endsWith("/set")) void session.close();
  };
  await assert.rejects(
    session.set(["action/0", "action/1"]),
    /no longer active/,
  );
  await session.close();
  assert.deepEqual(h.writes, [
    ["trace/debug/breakpoint/set", { ...item, node: "action/0" }],
    ["trace/debug/breakpoint/clear", { ...item, node: "action/0" }],
  ]);
  assert.equal(h.state.releases, 1);
});

test("unexpected pauses on the same target stop debugging without claiming foreign runs", async () => {
  const h = home();
  const session = await h.start();
  await session.set(["action/0"]);
  h.fire("action/1", "other");
  await session.close();
  assert.deepEqual(h.hits, []);
  assert.equal(h.writes.length, 1);
  assert.equal(h.warnings.length, 1);
});

test("a second simultaneous resume cannot control a subsequent pause", async () => {
  const h = home();
  const session = await h.start();
  await session.set(["action/0"]);
  h.fire();
  await setImmediate();
  const stepping = session.resume("run", "step");
  await assert.rejects(session.resume("run", "stop"));
  await stepping;
  h.fire("action/1");
  await setImmediate();
  await session.resume("run", "continue");
  await session.close();
  assert.deepEqual(h.writes.slice(1, 3), [
    ["trace/debug/step", { ...item, run_id: "run" }],
    ["trace/debug/continue", { ...item, run_id: "run" }],
  ]);
  assert.equal(h.warnings.length, 0);
});

test("negotiated snapshots stay with their own run and malformed scopes fall back to changes", async () => {
  const h = home(true);
  const session = await h.start();
  await session.set([point.node]);
  const scope = [
    {
      name: "trigger",
      value: "Trigger",
      children: [{ name: "platform", value: "time_pattern" }],
    },
    {
      name: "this",
      value: "Entity",
      children: [{ name: "entity_id", value: "automation.porch" }],
    },
    { name: "sleeping", value: "false" },
    { name: "lux", value: "12" },
    {
      name: "repeat",
      value: "1 field",
      children: [{ name: "index", value: "2" }],
    },
  ];
  h.scopedHit("a", scope);
  h.scopedHit("b", [{ name: "password", value: "private" }]);
  await setImmediate();
  assert.deepEqual(h.hits, [
    { runId: "a", path: point.node, scope },
    { runId: "b", path: point.node },
  ]);
  await session.close();
  assert.equal(h.state.releases, 1);
});

for (const code of ["not_found", "timeout"])
  test("detach after a step returns " + code, async () => {
    const h = home();
    const link = await h.start();
    await link.set([point.node]);
    h.fire();
    await setImmediate();
    h.state.before = (type) => {
      if (type === "trace/debug/step")
        throw Object.assign(new Error(), { code });
    };
    await assert.rejects(link.resume("run", "step"));
    await link.close();
    if (code === "timeout") {
      assert.equal(h.writes.length, 1);
      assert.equal(h.warnings.length, 1);
    } else
      assert.deepEqual(h.writes.at(-1), [
        "trace/debug/continue",
        { ...item, run_id: "run" },
      ]);
  });
for (const switching of [true, false])
  test(
    "release pauses before " + (switching ? "switching" : "disconnecting"),
    async () => {
      const h = home();
      h.remote.client.close = () => {
        h.writes.push("closed");
      };
      const session = new Session(() => {});
      await session.switchTo(async () => h.remote);
      const link = await h.start();
      await link.set([point.node]);
      h.fire();
      await setImmediate();
      if (switching) await session.switchTo(async () => home().remote);
      else await session.disconnect();
      assert.deepEqual(h.writes.slice(-2), [
        ["trace/debug/continue", { ...item, run_id: "run" }],
        "closed",
      ]);
      assert.equal(h.state.releases, 1);
    },
  );
