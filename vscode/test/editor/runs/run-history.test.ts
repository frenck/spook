import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { QuickPickItem, QuickPickOptions } from "vscode";

import {
  type Run,
  runs,
  runTimestamp,
} from "../../../src/editor/runs/trace-data.ts";
import { useDutch } from "../../dutch.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const QuickPickItemKind={Separator:-1};
 export const window={}, ProgressLocation={}, workspace={}, env={};
 export const commands={
   run:[],
   registerCommand(id,fn){this[id]=fn},
   executeCommand(...args){this.run.push(args)},
 };
 export class Uri {constructor(value){this.value=value} toString(){return this.value}}
 export class Selection {}
 export class WorkspaceEdit {}
 export function registerTraceViewer(context,reopen,choose) {
    window.compare=choose;
    return (recording,visit)=>{window.recording=recording;window.shown.push([recording.run.id,visit])};
 }
`);
const { window, commands, QuickPickItemKind, Uri } = await import(stub);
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
type Item = QuickPickItem & { match?: { run: Run }; keeps?: true };

function host() {
  const calls: string[] = [];
  const asked: unknown[] = [];
  const state = {
    full: {},
    pick: "short",
    items: [] as Item[],
    options: {} as QuickPickOptions,
    afterPick: () => {},
    afterRead: () => {},
    // Homes that are there next to the connected one.
    homes: {} as Record<string, object>,
    list: undefined as object | undefined,
    ending: undefined as object | undefined,
    saved: undefined as object | undefined,
    owner: undefined as string | undefined,
  };
  const source = {
    home: "house",
    domain: "automation",
    id: "automation.hall",
    key: "42",
    source: new Uri("spook:hall"),
  };
  const doc = { uri: source.source, isClosed: false };
  const draft = {
    isNew: false,
    home: source.home,
    kind: source.domain,
    key: source.key,
    ref: { id: source.id },
  };
  const remote = {
    home: source.home,
    timeZone: undefined as string | undefined,
    client: {
      result: { capabilities: [] as string[] },
      async request(type: string, fields: { run_id?: string }) {
        if (type === "spook/editor/ownership")
          return state.owner
            ? [{ entity_id: source.id, ownership: state.owner }]
            : [];
        calls.push(type);
        asked.push(fields);
        if (type === "spook/editor/recent_runs") return state.list;
        if (type === "spook/editor/run_ending") {
          if (!state.ending) throw new Error("not_found");
          return state.ending;
        }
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
    return items.find((item) =>
      state.pick === "keeps" ? item.keeps : item.match?.run.id === state.pick,
    );
  };
  const did: unknown[] = [];
  const said: string[] = [];
  window.activeTextEditor = { document: doc };
  window.showErrorMessage = (text: string) => said.push(text);
  window.showInformationMessage = async (
    text: string,
    ...buttons: string[]
  ) => {
    said.push([text, ...buttons].join(" | "));
    return state.pick === "button" ? buttons[0] : undefined;
  };
  commands.run.length = 0;
  const args = [
    { subscriptions: [] },
    (home: string) => state.homes[home] ?? current,
    () => assert.fail("Unexpected reopen"),
    async () => source.source,
    (uri: unknown) => (uri === source.source ? draft : undefined),
    {
      nameOf: () => undefined,
      saved: async () => state.saved,
      edit: async (_: unknown, item: { id: string }, inFile: boolean) =>
        did.push(["edit", item.id, inFile]),
      keepMore: async (
        _: unknown,
        item: { id: string },
        key: string,
        keeps: number,
      ) => did.push(["keep", item.id, key, keeps]),
    },
  ] as unknown as Parameters<typeof registerHistory>;
  const api = registerHistory(...args);
  return {
    calls,
    asked,
    did,
    said,
    draft,
    state,
    doc,
    remote,
    openRun: api.open,
    switchHome: () => {
      current = { ...remote, home: "other" };
    },
    open: (target?: unknown): Promise<void> =>
      commands["spook.runHistory"](target),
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
      item.kind === QuickPickItemKind.Separator
        ? item.label
        : item.match?.run.id,
    ),
    [day.format(midnight), "current", "short", day.format(midnight - 1), "old"],
  );
  assert.equal(items[1].description, runTimestamp({}, latest));
  assert.equal(items[2].description, runTimestamp({}, short) + " · 125 ms");
  assert.equal(items[4].description, runTimestamp({}, old) + " · 1 min 5 s");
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
  assert.ok(h.state.items.every((item) => item.match?.run.id !== old.id));
  assert.ok(
    h.state.options.placeHolder?.includes(
      runTimestamp({}, old) + " · 1 min 5 s",
    ),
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

type Host = ReturnType<typeof host>;

function newer(h: Host, more: object = {}) {
  h.remote.client.result.capabilities = [
    "recent.runs",
    "run.ending",
    "editor.ownership",
  ];
  h.state.list = {
    limited: false,
    kept: { "automation.hall": 5 },
    runs: history.map((run) => ({ ...run, entity_id: "automation.hall" })),
    ...more,
  };
}

test("the Home view and the toolbar show the same runs", async () => {
  const h = host();
  newer(h);
  const target = {
    remote: h.remote,
    ref: { kind: "automation", id: "automation.hall" },
    traceKey: "42",
  };
  window.activeTextEditor = undefined;
  await commands["spook.showItemRuns"](target);
  assert.deepEqual(h.asked[0], { domain: "automation", item_id: "42" });
  assert.deepEqual(window.shown, [["short", undefined]]);

  await commands["spook.showItemRuns"]({ ...target, traceKey: undefined });
  assert.deepEqual(h.asked.at(-3), { entity_id: "automation.hall" });
});

test("a draft that is not there, or not saved yet, has no runs to show", async () => {
  const h = host();
  h.draft.isNew = true;
  await h.open();
  window.activeTextEditor = undefined;
  await h.open();
  assert.deepEqual(h.said, [
    "Save this draft to Home Assistant first.",
    "Select a Spook draft first.",
  ]);
  assert.deepEqual(h.calls, []);
});

test("keeping more runs is offered below the oldest one, where it can be changed", async () => {
  for (const [owner, did, label] of [
    ["managed", ["keep", "automation.hall", "42", 5], /Keep More Runs…/],
    ["file", ["edit", "automation.hall", true], /Open YAML File/],
  ] as const) {
    const h = host();
    newer(h);
    h.state.owner = owner;
    h.state.pick = "keeps";
    await h.open();
    const last = h.state.items.at(-1)!;
    assert.match(last.label, label);
    assert.match(last.detail!, /keeps the last 5 runs of this automation/);
    assert.deepEqual(h.did, [did]);
  }

  // Who changes it is not known, there is no more to keep, the oldest run is
  // not in the list, or it is a list to compare with.
  for (const [owner, more] of [
    [undefined, {}],
    ["managed", { kept: { "automation.hall": 100 } }],
    ["managed", { limited: true }],
  ] as const) {
    const h = host();
    newer(h, more);
    h.state.owner = owner;
    await h.open();
    assert.ok(h.state.items.every((item) => !item.keeps));
  }
  const h = host();
  newer(h);
  h.state.owner = "managed";
  await h.compare(latest);
  assert.ok(h.state.items.every((item) => !item.keeps));
});

test("no runs says why, with a way to do something about it", async () => {
  const ref = { kind: "automation", id: "automation.hall" };
  for (const [why, owner, message, result] of [
    ["off", "file", /It is off.* \| Turn On$/, ["spook.turnOnAutomation"]],
    [
      "not_loaded",
      "managed",
      /could not load.*Unknown trigger.* \| Validate in Home Assistant$/,
      ["spook.validateDraft"],
    ],
    ["not_loaded", "file", /could not load.* \| Open YAML File$/, "edit"],
    ["no_id", "file", /with an id: in its YAML.* \| Open YAML File$/, "edit"],
    [
      "keeps_none",
      "managed",
      /stored_traces is 0\..* \| Keep More Runs…$/,
      "keep",
    ],
    [
      "not_since_start",
      "managed",
      /since it started\. \(auto[^|]*$/,
      undefined,
    ],
    [undefined, "managed", /cannot tell why\. \(auto[^|]*$/, undefined],
  ] as const) {
    const h = host();
    newer(h, {
      runs: [],
      why,
      ...(why === "not_loaded" && { load_error: "Unknown trigger." }),
    });
    h.state.owner = owner;
    h.state.pick = "button";
    await h.open();
    assert.equal(h.said.length, 1);
    assert.match(h.said[0], message);
    if (Array.isArray(result))
      assert.deepEqual(commands.run, [[...result, { remote: h.remote, ref }]]);
    else assert.equal((h.did[0] as string[] | undefined)?.[0], result);
  }
});

test("every reason has a sentence in another language too", async (context) => {
  useDutch(context);
  for (const domain of ["automation", "script"])
    for (const why of [
      "off",
      "not_loaded",
      "no_id",
      "keeps_none",
      "not_since_start",
      "unknown",
    ]) {
      const h = host();
      h.draft.kind = domain;
      newer(h, { runs: [], why });
      await h.open();
      assert.doesNotMatch(h.said[0], / has no runs | keeps no | recorded no /);
    }
});

test("what the home says of the end comes along, and nothing of the raw run stays", async () => {
  const h = host();
  newer(h);
  const at = new Date(midnight + 3).toISOString();
  const step = { path: "action/0", timestamp: at };
  h.state.full = {
    ...entry("short", midnight + 2, 300),
    script_execution: "aborted",
    config: { actions: [{ action: "light.turn_on" }] },
    trace: {
      "action/0": [{ ...step, error: "token hunter2" }],
      "action/1": [{ ...step, path: "action/1", result: {} }],
    },
  };
  h.state.ending = {
    errors: [
      { path: "action/0", step_time: at, error: "Cleaned." },
      { path: "action/1", step_time: at, error: "Not a failed step." },
    ],
    error: "Cleaned.",
    failed: true,
  };
  await h.open();
  const { recording } = window;
  assert.deepEqual([...recording.errors.values()], ["Cleaned."]);
  assert.equal(recording.story.error, "Cleaned.");
  assert.equal(JSON.stringify(recording).includes("hunter2"), false);

  // An older Spook, or a run that went away in between, is no failure.
  h.state.ending = undefined;
  await h.open();
  assert.equal(window.recording.errors.size, 0);
  h.remote.client.result.capabilities = [];
  await h.open();
  assert.equal(h.calls.at(-1), "trace/get");
  assert.deepEqual(h.said, []);
});

test("a run says that it is older only when the saved one does something else", async () => {
  for (const [saved, older] of [
    [{ key: "42", config: { actions: [] } }, false],
    [{ key: "42", config: { alias: "New name", actions: [] } }, false],
    [{ key: "42", config: { actions: [{ delay: 1 }] } }, true],
    [{ key: "43", config: { actions: [{ delay: 1 }] } }, false],
    [undefined, false],
  ] as const) {
    const h = host();
    h.state.saved = saved;
    await h.open();
    assert.equal(window.recording.older, older);
  }
});
