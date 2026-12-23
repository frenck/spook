import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { QuickPickItem, QuickPickOptions } from "vscode";
import {
  runs,
  runTimestamp,
  type Run,
} from "../../../src/editor/runs/trace-data.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const QuickPickItemKind={Separator:-1};
 export const window={};
 export function registerTraceViewer(context,reopen,choose) {
    window.compare=choose;
    return (recording,visit)=>window.shown.push([recording.run.id,visit]);
 }
`);
const { window, QuickPickItemKind } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode" || name.endsWith("/trace-viewer.ts")
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerHistory } =
  await import("../../../src/editor/runs/run-history.ts");
hooks.deregister();

const midnight = new Date(2026, 1, 7).getTime();
function entry(run_id: string, start: number, duration?: number) {
  return {
    domain: "automation",
    item_id: "42",
    run_id,
    trigger: "time pattern",
    script_execution: "finished",
    timestamp: {
      start: new Date(start).toISOString(),
      finish:
        duration === undefined
          ? undefined
          : new Date(start + duration).toISOString(),
    },
  };
}
const history = [
  entry("old", midnight - 1, 65000),
  entry("short", midnight + 2, 125),
  entry("current", midnight + 3),
];
const [latest, short, old] = runs(history, "automation", "42");
type Item = QuickPickItem & { run?: Run };

function host() {
  const calls: string[] = [];
  const state = {
    full: {},
    pick: "short",
    items: [] as Item[],
    options: {} as QuickPickOptions,
    afterPick: () => {},
    afterRead: () => {},
    // Homes that are there next to the connected one.
    homes: {} as Record<string, object>,
  };
  const source = {
    home: "house",
    domain: "automation",
    id: "automation.hall",
    key: "42",
    source: "uri",
  };
  const doc = { uri: source.source, isClosed: false };
  const draft = {
    home: source.home,
    kind: source.domain,
    key: source.key,
    ref: { id: source.id },
  };
  const remote = {
    home: source.home,
    client: {
      async request(type: string, fields: { run_id?: string }) {
        calls.push(type);
        if (type === "trace/list") return history;
        assert.equal(type, "trace/get");
        state.afterRead();
        return {
          domain: "automation",
          item_id: "42",
          run_id: fields.run_id,
          config: { actions: [] },
          trace: {},
          ...state.full,
        };
      },
    },
  };
  let current = remote;
  window.shown = [];
  window.showQuickPick = (items: Item[], options: QuickPickOptions) => {
    state.items = items;
    state.options = options;
    state.afterPick();
    return items.find((item) => item.run?.id === state.pick);
  };
  const args = [
    {},
    (home: string) => state.homes[home] ?? current,
    () => assert.fail("Unexpected reopen"),
    async () => source.source,
  ] as unknown as Parameters<typeof registerHistory>;
  const api = registerHistory(...args);
  const openArgs = [doc, draft] as unknown as Parameters<typeof api.history>;
  return {
    calls,
    state,
    doc,
    remote,
    openRun: api.open,
    switchHome: () => {
      current = { ...remote, home: "other" };
    },
    open: () => api.history(...openArgs),
    compare: (exclude: Run) => window.compare(doc, source, exclude),
  };
}

test("group runs at local midnight and retain selectable timestamps, trigger and duration", async () => {
  const h = host();
  await h.open();
  const day = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
  const { items, options } = h.state;
  assert.deepEqual(
    items.map((item) =>
      item.kind === QuickPickItemKind.Separator ? item.label : item.run?.id,
    ),
    [day.format(midnight), "current", "short", day.format(midnight - 1), "old"],
  );
  assert.equal(items[1].description, runTimestamp(latest));
  assert.equal(items[2].description, runTimestamp(short) + " · 125 ms");
  assert.equal(items[4].description, runTimestamp(old) + " · 1 min 5 s");
  assert.equal(items[2].detail, "time pattern");
  assert.ok(options.matchOnDescription && options.matchOnDetail);
  assert.deepEqual(window.shown, [["short", undefined]]);
});

test("compare filters the selected run before grouping and keeps the selected run's duration in the prompt", async () => {
  const h = host();
  const result = await h.compare(old);
  assert.equal(result.run.id, "short");
  assert.equal(
    h.state.items.filter((item) => item.kind === QuickPickItemKind.Separator)
      .length,
    1,
  );
  assert.ok(h.state.items.every((item) => item.run?.id !== old.id));
  assert.ok(
    h.state.options.placeHolder?.includes(runTimestamp(old) + " · 1 min 5 s"),
  );
});

test("cancelled or superseded choices and late recordings do not open a viewer", async () => {
  const cancelled = host();
  cancelled.state.pick = "";
  await cancelled.open();
  assert.deepEqual(cancelled.calls, ["trace/list"]);
  const switched = host();
  switched.state.afterPick = switched.switchHome;
  assert.equal(await switched.compare(old), undefined);
  assert.deepEqual(switched.calls, ["trace/list"]);
  const closed = host();
  closed.state.afterRead = () => {
    closed.doc.isClosed = true;
  };
  await closed.open();
  assert.deepEqual(closed.calls, ["trace/list", "trace/get"]);
  assert.deepEqual(window.shown, []);
});

test("a full trace supersedes the status from the picker", async () => {
  const h = host();
  h.state.full = {
    ...entry("short", midnight + 2, 300),
    script_execution: "error",
  };
  const recording = await h.compare(latest);
  assert.equal(recording.run.outcome, "Failed");
  assert.equal(recording.run.finish, midnight + 302);
});

test("a run of a home beside the connection opens, and survives a switch of that connection", async () => {
  const h = host();
  const practice = { ...h.remote, home: "practice" };
  const match = { domain: "automation", key: "42", id: "hall", run: short };
  type Args = Parameters<typeof h.openRun>;
  const open = () => h.openRun(...([practice, match] as unknown as Args));

  await open();
  assert.deepEqual(window.shown, [], "It is not the connected home.");

  h.state.homes = { practice };
  h.state.afterRead = h.switchHome;
  await open();
  assert.deepEqual(window.shown, [["short", undefined]]);
});

test("a step with many variables says the hover has only the first ones", async () => {
  const path = "action/0";
  const variables = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => ["lux_" + i, i]),
    );
  for (const count of [8, 9]) {
    const h = host();
    h.state.full = {
      ...entry("short", midnight + 2, 300),
      config: { actions: [{ delay: 1 }] },
      trace: {
        [path]: [
          {
            path,
            timestamp: new Date(midnight + 3).toISOString(),
            changed_variables: variables(count),
          },
        ],
      },
    };
    const { changes } = await h.compare(latest);
    const [rows] = [...changes.values()] as { label: string }[][];
    assert.equal(rows.length, count);
    assert.equal(rows.at(-1)!.label, count > 8 ? "More variables" : "lux_7");
  }
});
