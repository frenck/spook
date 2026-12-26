import assert from "node:assert/strict";
import test from "node:test";

import { dashboardData } from "../../../src/editor/dashboards/dashboard-data.ts";

const view = { path: "/my-home/café", title: "Kitchen" };
const capabilities = ["dashboard.routes"];

test("saved routes require a capability and share one request only within the connection", async () => {
  const calls: unknown[] = [];
  const client = {
    async request<T>(type: string, fields?: Record<string, unknown>) {
      calls.push([type, fields]);
      return [view] as T;
    },
  };
  assert.deepEqual(await dashboardData(client).routes(), []);
  assert.deepEqual(calls, []);
  const first = dashboardData(client, capabilities);
  assert.deepEqual(await Promise.all([first.routes(), first.routes()]), [
    [view],
    [view],
  ]);
  assert.deepEqual(await first.routes(), [view]);
  assert.deepEqual(calls, [["spook/editor/dashboard_routes", {}]]);
  assert.deepEqual(await dashboardData(client, capabilities).routes(), [view]);
  assert.equal(calls.length, 2);
});

function routes(reply: unknown) {
  return dashboardData(
    {
      async request<T>() {
        if (reply instanceof Error) throw reply;
        return reply as T;
      },
    },
    capabilities,
  ).routes();
}

test("keep only bounded unambiguous dashboard view titles and paths", async () => {
  const limit = { path: "/a/" + "𐐀".repeat(197), title: "👻".repeat(120) };
  const bad = [
    null,
    {},
    42,
    view,
    { ...view, title: "Ambiguous" },
    ...[
      "/home",
      "//host/view",
      "https://home/view",
      "/home/a/b",
      "/home/..",
      "/home/{{ x }}",
      "/home/a?x=1",
      "/home/hass-unused-entities",
      limit.path + "a",
    ].map((path) => ({ path, title: "Room" })),
    ...[null, 1, "  ", "bad\nname", "bad\u202ename", limit.title + "a"].map(
      (title, i) => ({ path: "/home/" + i, title }),
    ),
  ];
  assert.deepEqual(await routes([...bad, { ...limit, config: "private" }]), [
    limit,
  ]);
  for (const raw of [
    null,
    { routes: [view] },
    new Error("offline"),
    [view, ...Array(500).fill(null)],
  ])
    assert.deepEqual(await routes(raw), []);
});

test("dashboard changes expire both lists even with an older request in flight", async () => {
  const calls: string[] = [];
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const data = dashboardData(
    {
      async request<T>(type: string) {
        calls.push(type);
        const old = calls.length <= 2;
        if (old) await waiting;
        const title = old ? "Before" : "After";
        return (
          type === "lovelace/dashboards/list"
            ? [{ url_path: "my-home", title }]
            : [{ ...view, title }]
        ) as T;
      },
    },
    capabilities,
  );
  const read = () => Promise.all([data.dashboards(), data.routes()]);
  const first = read();
  data.invalidate();
  const second = await read();
  release();
  await first;
  assert.deepEqual(
    second.map((entries) => entries[0].title),
    ["After", "After"],
  );
  assert.deepEqual(await read(), second);
  assert.equal(calls.length, 4);
});
