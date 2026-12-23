import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand(name,handler) {this[name]=handler} }, workspace = {}, window = {};
  export const Uri = { joinPath() {} }, ColorThemeKind = {};
  export class ThemeColor {}
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
  export class Range {}
  export function cardMarkdown(card) {return card}
`);
const { commands, workspace, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name === "../hover/hover-markdown.ts"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerLiveEditor } =
  await import("../../../src/editor/live/live-editor.ts");
hooks.deregister();

function setup(editors: unknown[], feedback = "all") {
  const idle = () => ({ dispose() {} });
  const visible = new Set<(editors: unknown[]) => void>();
  Object.assign(window, {
    activeColorTheme: { kind: 1 },
    visibleTextEditors: editors,
    createTextEditorDecorationType: idle,
    onDidChangeActiveTextEditor: idle,
    onDidChangeTextEditorSelection: idle,
    onDidChangeVisibleTextEditors: (fn: (editors: unknown[]) => void) =>
      visible.add(fn),
    onDidChangeActiveColorTheme: idle,
  });
  let config!: (event: { affectsConfiguration(key: string): boolean }) => void;
  Object.assign(workspace, {
    isTrusted: true,
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) =>
        key === "feedback" ? feedback : fallback,
    }),
    onDidChangeConfiguration: (fn: typeof config) => {
      config = fn;
    },
    onDidCloseTextDocument: idle,
    onDidChangeTextDocument: idle,
    onDidSaveTextDocument: idle,
  });

  return {
    visible,
    disable() {
      feedback = "off";
      config({ affectsConfiguration: (key) => key === "spook.live.feedback" });
    },
  };
}

for (const hide of [true, false]) {
  test(`${hide ? "hiding both editors" : "disabling feedback"} releases both condition drafts without resubscribing`, async () => {
    const editors = ["hall", "kitchen"].map((room) => ({
      document: {
        uri: { scheme: "spook", path: room },
        getText: () => `conditions:
  - condition: numeric_state
    entity_id: sensor.${room}
    below: 20`,
        lineCount: 4,
        lineAt: () => ({
          range: {
            union() {
              return this;
            },
          },
        }),
      },
      setDecorations() {},
    }));
    const { visible, disable } = setup(editors);
    const calls: { type: string; ids?: string[]; stops: number }[] = [];
    const remote = {
      home: "home",
      client: {
        async subscribe(type: string, fields: { entity_ids?: string[] }) {
          const call = { type, ids: fields.entity_ids, stops: 0 };
          calls.push(call);
          return () => {
            call.stops++;
          };
        },
      },
    } as unknown as Remote;
    const live = registerLiveEditor(
      { subscriptions: [] } as unknown as ExtensionContext,
      () => ({ home: "home", kind: "automation" }) as Draft,
      async () => undefined,
    );
    live.changeHome(remote);
    await Promise.resolve();
    const active = calls.filter((call) => !call.stops);
    assert.equal(
      active.filter((call) => call.type === "subscribe_condition").length,
      2,
    );
    assert.deepEqual(
      active.find((call) => call.type === "subscribe_entities")?.ids,
      ["sensor.hall", "sensor.kitchen"],
    );
    assert.equal(
      calls.filter((call) => call.type === "subscribe_entities").length,
      1,
    );
    const before = calls.length;
    if (hide) {
      window.visibleTextEditors = [];
      for (const listener of visible) listener(window.visibleTextEditors);
    } else disable();
    await Promise.resolve();
    assert.deepEqual(calls.slice(before), []);
    assert.ok(calls.every((call) => call.stops === 1));
  });
}

test("Show Live Checks distinguishes listening triggers and navigates to a spoken verdict", async () => {
  const text = `triggers:
  - trigger: state
    entity_id: binary_sensor.hall
  - trigger: numeric_state
    entity_id: sensor.lux
    below: 10
conditions:
  - condition: state
    entity_id: sensor.mode
    state: "$(warning) day"
  - condition: state
    entity_id: sensor.mode
    state: "$(warning) day"`;
  const hoverLocations = new Set<string>();
  const revealed: number[] = [];
  const editor = {
    document: {
      uri: { scheme: "spook" },
      version: 1,
      getText: () => text,
      lineCount: 13,
      lineAt: (line: number) => ({
        range: {
          start: line,
          end: line,
          union() {
            return this;
          },
        },
      }),
    },
    setDecorations(
      _: unknown,
      marks: { hoverMessage?: { location: string } }[],
    ) {
      for (const { hoverMessage } of marks)
        if (hoverMessage) hoverLocations.add(hoverMessage.location);
    },
    revealRange(range: { start: number }) {
      revealed.push(range.start);
    },
  };
  setup([editor]);
  window.activeTextEditor = editor;
  const live = registerLiveEditor(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => ({ home: "home", kind: "automation" }) as Draft,
    async () => undefined,
  );
  live.changeHome({
    home: "home",
    client: {
      async subscribe(
        type: string,
        _: unknown,
        emit: (event: unknown) => void,
      ) {
        if (type === "subscribe_condition") emit({ result: false });
        if (type === "subscribe_entities")
          emit({
            a: {
              "sensor.mode": {
                s: "night",
                a: { friendly_name: "$(check) Hall\u202e" },
              },
            },
          });
        return () => {};
      },
    },
  } as unknown as Remote);
  await Promise.resolve();
  window.showQuickPick = (
    rows: { label: string; detail: string }[],
    options: { matchOnDetail: boolean },
  ) => {
    assert.equal(options.matchOnDetail, true);
    assert.deepEqual(
      rows.map((row) => row.label),
      [
        "Line 2 · Trigger listening for changes",
        "Line 4 · Trigger listening for changes",
        "Line 8 · Condition does not pass · ＄(check) Hall currently reads night",
        "Line 11 · Condition does not pass · ＄(check) Hall currently reads night",
      ],
    );
    assert.match(rows[0].detail, /State trigger for binary_sensor.hall/);
    assert.match(rows[1].detail, /Numeric state trigger for sensor.lux/);
    assert.equal(rows[2].detail, rows[3].detail);
    assert.doesNotMatch(rows[0].detail, /Evaluated by Home Assistant/);
    assert.equal(
      rows[2].detail,
      "Mode must be “＄(warning) day”. Evaluated by Home Assistant. No actions are run.",
    );
    assert.doesNotMatch(JSON.stringify(rows), /\$\(|\p{Cf}/u);
    return rows[3];
  };
  const executed: string[] = [];
  commands.executeCommand = async (name: string) => executed.push(name);
  await commands["spook.showLiveChecks"]();
  assert.deepEqual(revealed, [10]);
  assert.deepEqual(executed, ["workbench.action.focusActiveEditorGroup"]);
  assert.deepEqual(
    hoverLocations,
    new Set(["Line 2", "Line 4", "Line 8", "Line 11"]),
  );
  live.changeHome();
});

function splitAutomation(feedback = "all") {
  const document = {
    uri: { scheme: "spook", path: "hall" },
    getText: () => `triggers:
  - trigger: state
    entity_id: binary_sensor.hall
conditions:
  - condition: numeric_state
    entity_id: sensor.lux
    below: 20
actions:
  - action: light.turn_on
    data:
      brightness_pct: "{{ states('sensor.lux') }}"`,
    lineCount: 11,
    positionAt: (offset: number) => offset,
    lineAt: () => ({
      range: {
        union() {
          return this;
        },
      },
    }),
  };
  function split() {
    return {
      document,
      marks: 0,
      decorations: new Map<unknown, number>(),
      setDecorations(kind: unknown, marks: unknown[]) {
        this.decorations.set(kind, marks.length);
        this.marks += marks.length;
      },
    };
  }
  const left = split();
  const right = split();
  const { visible } = setup([left], feedback);
  function show(...editors: ReturnType<typeof split>[]) {
    window.visibleTextEditors = editors;
    for (const listener of visible) listener(editors);
  }
  let home = "home";
  const live = registerLiveEditor(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => ({ home, kind: "automation" }) as Draft,
    async () => undefined,
  );
  function connect(nextHome = "home") {
    home = nextHome;
    const calls: {
      type: string;
      emit: (event: unknown) => void;
      stops: number;
    }[] = [];
    live.changeHome({
      home: nextHome,
      client: {
        async subscribe(
          type: string,
          _: unknown,
          emit: (event: unknown) => void,
        ) {
          const call = { type, emit, stops: 0 };
          calls.push(call);
          return () => call.stops++;
        },
      },
    } as unknown as Remote);
    return calls;
  }
  return { left, right, show, live, connect };
}

test("results-only Live Checks lists what is still waiting and notes but not template previews", async () => {
  const { left, live, connect } = splitAutomation("results");
  window.activeTextEditor = left;
  const messages: string[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  const rows: string[] = [];
  window.showQuickPick = (items: { label: string }[]) => {
    rows.push(...items.map(({ label }) => label));
  };
  const empty = "No live trigger or condition checks to show here.";
  for (const [text, expected] of [
    [
      "triggers:\n  - trigger: state\n    entity_id: binary_sensor.hall",
      "Line 2 · Trigger listening for changes",
    ],
    [
      "conditions:\n  - condition: state\n    entity_id: sensor.mode\n    state: night",
      "Line 2 · Condition waiting for a result",
    ],
    [
      'conditions:\n  - condition: template\n    value_template: "{{ private_variable }}"',
      "Line 2 · No live verdict",
    ],
    [
      `actions:\n  - action: light.turn_on\n    data:\n      brightness_pct: "{{ states('sensor.lux') }}"`,
      empty,
    ],
    ["actions: []", empty],
  ]) {
    left.document.getText = () => text;
    connect();
    await Promise.resolve();
    await commands["spook.showLiveChecks"]();
    assert.deepEqual(
      [...rows.splice(0), ...messages.splice(0)],
      [expected],
      text,
    );
    live.changeHome();
  }
});

const observers = [
  "render_template",
  "subscribe_condition",
  "subscribe_entities",
  "subscribe_trigger",
];

test("two splits of one automation share observers until the last split closes", async () => {
  const { left, right, show, live, connect } = splitAutomation();
  const calls = connect();
  show(left, right);
  await Promise.resolve();
  assert.deepEqual(calls.map((call) => call.type).sort(), observers);
  const condition = calls.find((call) => call.type === "subscribe_condition")!;
  left.marks = right.marks = 0;
  condition.emit({ result: true });
  assert.ok(left.marks > 0);
  assert.equal(left.marks, right.marks);
  show(right);
  left.marks = right.marks = 0;
  condition.emit({ result: false });
  assert.equal(left.marks, 0);
  assert.ok(right.marks > 0);
  assert.ok(calls.every((call) => !call.stops));
  show();
  await Promise.resolve();
  live.changeHome();
  assert.equal(calls.length, observers.length);
  assert.ok(calls.every((call) => call.stops === 1));
});

test("moving two splits to another home restores one observer set and detaches the previous one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { left, right, show, live, connect } = splitAutomation();
  show(left, right);
  const previous = connect("home");
  await Promise.resolve();
  assert.deepEqual(previous.map((call) => call.type).sort(), observers);

  const next = connect("other");
  await Promise.resolve();
  assert.ok(previous.every((call) => call.stops === 1));
  assert.deepEqual(next.map((call) => call.type).sort(), observers);
  assert.ok(next.every((call) => !call.stops));

  left.marks = right.marks = 0;
  for (const call of previous)
    call.emit(
      call.type === "subscribe_entities"
        ? { a: { "sensor.lux": { s: "12" } } }
        : { result: true },
    );
  t.mock.timers.tick(2000);
  assert.equal(left.marks, 0);
  assert.equal(right.marks, 0);

  next
    .find((call) => call.type === "subscribe_condition")!
    .emit({ result: true });
  assert.ok(left.marks > 0);
  assert.equal(left.marks, right.marks);
  live.changeHome();
  assert.ok([...previous, ...next].every((call) => call.stops === 1));
});

test("same-home reconnect restores one observer set across splits and ignores retired callbacks", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { left, right, show, live, connect } = splitAutomation();
  show(left, right);
  const old = connect();
  await Promise.resolve();
  assert.deepEqual(old.map((call) => call.type).sort(), observers);
  old
    .find((call) => call.type === "subscribe_condition")!
    .emit({ result: true });
  for (const editor of [left, right])
    assert.ok([...editor.decorations.values()].some(Boolean));

  live.changeHome();
  assert.ok(old.every((call) => call.stops === 1));
  for (const editor of [left, right])
    assert.ok([...editor.decorations.values()].every((count) => count === 0));

  const current = connect();
  show(right, left);
  await Promise.resolve();
  assert.deepEqual(current.map((call) => call.type).sort(), observers);
  left.marks = right.marks = 0;
  for (const call of old)
    call.emit(
      call.type === "subscribe_entities"
        ? { a: { "sensor.lux": { s: "12" } } }
        : { result: true },
    );
  t.mock.timers.tick(2000);
  assert.equal(left.marks, 0);
  assert.equal(right.marks, 0);

  current
    .find((call) => call.type === "subscribe_condition")!
    .emit({ result: false });
  assert.ok(left.marks > 0);
  assert.equal(left.marks, right.marks);
  assert.ok(current.every((call) => !call.stops));
  live.changeHome();
  assert.ok([...old, ...current].every((call) => call.stops === 1));
});
