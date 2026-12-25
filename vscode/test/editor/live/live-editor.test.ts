import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import { lineEnds } from "../../../src/editor/live/line-ends.ts";
import { practiceText } from "../../../src/editor/practice/hallway.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand(name,handler) {this[name]=handler} }, workspace = {}, window = {};
  export const Uri = { joinPath: (...parts) => parts.at(-1) }, ColorThemeKind = {};
  export class ThemeColor {}
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
  export class Range {constructor(start,end){this.start=start;this.end=end}}
  // Like a MarkdownString, it says nothing in JSON. Its text is in value.
  export function cardMarkdown(card) {
    return Object.create(card, { value: { get: () => JSON.stringify(card) } });
  }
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

type Hover = { value: string };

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
    onDidOpenTextDocument: idle,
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
      address: "home",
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
      lineEnds(),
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

test("Show Live Checks distinguishes listening triggers and navigates to a spoken verdict", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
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
  type Hover = { title: string; description?: string; facts?: Fact[] };
  type Fact = { label: string; value: string };
  const hovers = new Map<string, Hover>();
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
    setDecorations(_: unknown, marks: { hoverMessage?: Hover }[]) {
      for (const { hoverMessage } of marks)
        if (hoverMessage) hovers.set(hoverMessage.title, hoverMessage);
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
    lineEnds(),
  );
  live.changeHome({
    home: "home",
    address: "home",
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
  t.mock.timers.tick(100);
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
  assert.ok(hovers.has("Trigger listening for changes"));

  // The outcome comes first, then why, then what was read.
  const verdict = hovers.get("Condition does not pass now")!;
  assert.equal(verdict.description, "Mode must be “$(warning) day”.");
  assert.deepEqual(verdict.facts, [
    { label: "$(check) Hall\u202e", value: "night" },
    {
      label: "Live check",
      value: "Evaluated by Home Assistant. No actions are run.",
    },
  ]);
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
    lineEnds(),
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
      address: nextHome,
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

test("two splits of one automation share observers until the last split closes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { left, right, show, live, connect } = splitAutomation();
  const calls = connect();
  show(left, right);
  await Promise.resolve();
  assert.deepEqual(calls.map((call) => call.type).sort(), observers);
  const condition = calls.find((call) => call.type === "subscribe_condition")!;
  t.mock.timers.tick(100);
  t.mock.timers.tick(100);
  left.marks = right.marks = 0;
  condition.emit({ result: true });
  assert.ok(left.marks > 0);
  assert.equal(left.marks, right.marks);
  show(right);
  left.marks = right.marks = 0;
  condition.emit({ result: false });
  t.mock.timers.tick(100);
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

  t.mock.timers.tick(100);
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
  t.mock.timers.tick(100);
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

// One automation in one editor, with what is drawn in it by kind of mark.
function watched(
  t: TestContext,
  text: string,
  file?: string,
  resolve: Parameters<typeof registerLiveEditor>[2] = async () => undefined,
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let content = text;
  const drawn = new Map<string, unknown[]>();
  let draws = 0;
  const lines = () => content.split("\n");
  const document = {
    uri: file
      ? { scheme: "file", path: file }
      : { scheme: "spook", path: "hall" },
    version: 1,
    offsetAt: (offset: number) => offset,
    getText: () => content,
    get lineCount() {
      return lines().length;
    },
    positionAt: (offset: number) => offset,
    lineAt: (line: number) => ({
      text: lines()[line],
      range: {
        line,
        union(other: { line: number }) {
          return { line, endLine: other.line };
        },
      },
    }),
  };
  const editor = {
    document,
    selection: { active: 0 },
    setDecorations(kind: { name: string }, marks: unknown[]) {
      draws++;
      drawn.set(kind.name, marks);
    },
  };
  setup([editor]);
  window.activeTextEditor = editor;
  commands.executeCommand = async () => {};
  let icons = 0;
  let edit!: (event: unknown) => void;
  window.createTextEditorDecorationType = (options: {
    gutterIconPath?: string;
  }) => ({ name: options.gutterIconPath ?? `other ${icons++}`, dispose() {} });
  workspace.onDidChangeTextDocument = (listener: typeof edit) => {
    edit = listener;
    return { dispose() {} };
  };
  const live = registerLiveEditor(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => ({ home: "home", kind: "automation" }) as Draft,
    resolve,
    lineEnds(),
  );
  const calls: {
    type: string;
    fields: any;
    emit: (event: unknown) => void;
  }[] = [];
  let refuses = false;
  const remote = (home = "home") =>
    ({
      home,
      address: home,
      client: {
        async subscribe(
          type: string,
          fields: unknown,
          emit: (event: unknown) => void,
        ) {
          calls.push({ type, fields, emit });
          if (refuses) throw new Error("Not yet.");
          return () => {};
        },
      },
    }) as unknown as Remote;

  return {
    live,
    remote,
    calls,
    refuse(value: boolean) {
      refuses = value;
    },
    // The answers of the latest subscriptions, one for each condition. What
    // comes back sends the readings.
    async answer(...results: boolean[]) {
      await Promise.resolve();
      const latest = calls.splice(0);
      const conditions = latest.filter(
        ({ type }) => type === "subscribe_condition",
      );
      for (const [index, result] of results.entries())
        conditions[index].emit({ result });
      t.mock.timers.tick(100);
      return latest.flatMap(({ type, emit }) =>
        type === "subscribe_entities" ? [emit] : [],
      );
    },
    hover: () =>
      [...drawn.values()]
        .flat()
        .map((mark) => (mark as { hoverMessage?: Hover }).hoverMessage?.value)
        .join("\n"),
    icons: () =>
      Object.fromEntries(
        [...drawn].flatMap(([name, marks]) =>
          name.endsWith(".svg") && marks.length ? [[name, marks.length]] : [],
        ),
      ),
    draws: () => draws,
    type(from: string, to: string) {
      const rangeOffset = content.indexOf(from);
      const before = content.slice(0, rangeOffset).split("\n");
      const start = {
        line: before.length - 1,
        character: before.at(-1)!.length,
      };
      const end = {
        line: start.line,
        character: start.character + from.length,
      };
      content = content.replace(from, to);
      edit({
        document,
        contentChanges: [
          {
            range: { start, end },
            rangeOffset,
            rangeLength: from.length,
            text: to,
          },
        ],
      });
    },
  };
}

const twoConditions = `conditions:
  - condition: state
    entity_id: light.hall
    state: "on"
  - condition: state
    entity_id: light.kitchen
    state: "on"`;

test("an edit takes away the mark of its block at once and draws nothing else again", async (t) => {
  const h = watched(t, twoConditions);
  h.live.changeHome(h.remote());
  await h.answer(true, false);
  assert.deepEqual(h.icons(), { "pass.svg": 1, "not-passed.svg": 1 });

  h.type("light.kitchen", "light.kitche");
  assert.deepEqual(h.icons(), { "pass.svg": 1 });

  // The other half of the marks is about lines nobody touched.
  const draws = h.draws();
  h.type("light.kitche", "light.kitch");
  assert.equal(h.draws(), draws);
  t.mock.timers.tick(250);
  await h.answer(true);
  assert.deepEqual(h.icons(), { "pass.svg": 2 });
  h.live.changeHome();
});

test("a reading that arrives after the verdict still reaches the hover", async (t) => {
  const h = watched(
    t,
    `conditions:
  - condition: numeric_state
    entity_id: sensor.lux
    below: 20`,
  );
  h.live.changeHome(h.remote());
  const [read] = await h.answer(true);
  assert.doesNotMatch(h.hover(), /lx/);

  const lux = (s: string) => ({
    "sensor.lux": { s, a: { unit_of_measurement: "lx" } },
  });
  read({ a: lux("12") });
  assert.match(h.hover(), /12 lx/);

  // The verdict stays the same, so only the hover has something new to say.
  read({ c: { "sensor.lux": { "+": { s: "14" } } } });
  t.mock.timers.tick(100);
  assert.match(h.hover(), /14 lx/);
  h.live.changeHome();
});

test("a lost connection dates the marks until each has a new answer", async (t) => {
  const h = watched(t, twoConditions);
  h.live.changeHome(h.remote());
  await h.answer(true, false);

  h.live.changeHome(undefined, true);
  const earlier = { "pass-earlier.svg": 1, "not-passed-earlier.svg": 1 };
  assert.deepEqual(h.icons(), earlier);

  h.live.changeHome(h.remote());
  assert.deepEqual(h.icons(), earlier);
  await h.answer(true);
  assert.deepEqual(h.icons(), { "pass.svg": 1, "not-passed-earlier.svg": 1 });
  h.live.changeHome();
  assert.deepEqual(h.icons(), {});
});

test("the answers of one sensor are drawn together, and none after the end", async (t) => {
  const h = watched(
    t,
    "conditions:\n" +
      [...Array(24).keys()]
        .map(
          (below) =>
            `  - condition: numeric_state\n    entity_id: sensor.lux\n    below: ${below}\n`,
        )
        .join(""),
  );
  h.live.changeHome(h.remote());
  await Promise.resolve();
  const conditions = h.calls.filter(
    ({ type }) => type === "subscribe_condition",
  );
  assert.equal(conditions.length, 24);
  for (const { emit } of conditions) emit({ result: false });
  t.mock.timers.tick(100);
  assert.deepEqual(h.icons(), { "not-passed.svg": 24 });
  t.mock.timers.tick(100);

  const before = h.draws();
  for (const { emit } of conditions) emit({ result: true });
  // The first is there at once. The rest is one more time.
  assert.deepEqual(h.icons(), { "pass.svg": 1, "not-passed.svg": 23 });
  t.mock.timers.tick(100);
  assert.deepEqual(h.icons(), { "pass.svg": 24 });
  assert.ok(h.draws() - before <= 6, String(h.draws() - before));
  t.mock.timers.tick(100);

  for (const { emit } of conditions) emit({ result: false });
  h.live.changeHome();
  const after = h.draws();
  assert.deepEqual(h.icons(), {});
  t.mock.timers.tick(5000);
  assert.equal(h.draws(), after);
});

test("a draft that changed without a connection asks only for what it says now", async (t) => {
  const h = watched(t, twoConditions);
  h.live.changeHome(h.remote());
  await h.answer(true, false);
  h.live.changeHome(undefined, true);
  h.type("light.kitchen", "light.attic");

  h.live.changeHome(h.remote());
  await Promise.resolve();
  assert.deepEqual(
    h.calls
      .filter(({ type }) => type === "subscribe_condition")
      .map(({ fields }) => fields.condition.entity_id),
    ["light.hall", "light.attic"],
  );
  assert.deepEqual(
    h.calls.find(({ type }) => type === "subscribe_entities")!.fields
      .entity_ids,
    ["light.attic", "light.hall"],
  );
  h.live.changeHome();
});

test("what a home refused while it started is asked again when it is ready", async (t) => {
  const h = watched(t, twoConditions);
  h.refuse(true);
  h.live.changeHome(h.remote());
  await settled();
  t.mock.timers.tick(100);
  assert.deepEqual(h.icons(), {});
  assert.match(h.hover(), /Condition unavailable/);

  h.refuse(false);
  h.calls.length = 0;
  h.live.homeStarted();
  await h.answer(true, false);
  assert.deepEqual(h.icons(), { "pass.svg": 1, "not-passed.svg": 1 });

  // Nothing was refused this time.
  h.live.homeStarted();
  assert.deepEqual(h.calls, []);
  h.live.changeHome();
});

for (const [name, linked] of [
  ["listens again once it is sure of its home", true],
  ["lets go when it is no longer linked", false],
] as const)
  test(`after a lost connection a file ${name}`, async (t) => {
    const text = `- alias: Hall
  triggers: []
  conditions:
    - condition: state
      entity_id: light.hall
      state: "on"
  actions: []
`;
    let found = true;
    let lookup: Promise<void> | undefined;
    const h = watched(t, text, "/config/automations.yaml", async (doc) => {
      await lookup;
      return found
        ? {
            current: () => true,
            sections: documentSections(doc, "automation"),
          }
        : undefined;
    });
    h.live.changeHome(h.remote());
    t.mock.timers.tick(250);
    await settled();
    await h.answer(true);
    assert.deepEqual(h.icons(), { "pass.svg": 1 });

    // Somebody is in a panel beside it, so there is no active editor.
    h.live.changeHome(undefined, true);
    window.activeTextEditor = undefined;
    let release!: () => void;
    lookup = new Promise((resolve) => (release = resolve));
    found = linked;
    h.live.changeHome(h.remote());
    await settled();
    assert.deepEqual(h.calls, [], "nothing before it is sure");
    assert.deepEqual(h.icons(), { "pass-earlier.svg": 1 });

    t.mock.timers.tick(250);
    release();
    await settled();
    assert.deepEqual(
      h.calls.map(({ type }) => type).sort(),
      linked ? ["subscribe_condition", "subscribe_entities"] : [],
    );
    if (linked) await h.answer(false);
    assert.deepEqual(h.icons(), linked ? { "not-passed.svg": 1 } : {});
    h.live.changeHome();
  });

for (const [goodbye, next] of [
  ["signing out", undefined],
  ["another home", "other"],
] as const)
  test(`${goodbye} clears the marks a lost connection left behind`, async (t) => {
    const h = watched(t, twoConditions);
    h.live.changeHome(h.remote());
    await h.answer(true, false);
    h.live.changeHome(undefined, true);
    h.live.changeHome(next && h.remote(next));
    assert.deepEqual(h.icons(), {});
    h.live.changeHome();
  });

function practiceEditor(feedback: string) {
  let text = practiceText();
  type Mark = {
    title: string;
    facts: { label: string; value: string }[];
    line: number;
  };
  const hovers = new Map<unknown, Mark[]>();
  const editor = {
    document: {
      uri: { scheme: "spook-practice", path: "/hall.yaml" },
      isDirty: false,
      getText: () => text,
      get lineCount() {
        return text.split("\n").length;
      },
      lineAt: (line: number) => ({
        range: {
          line,
          union() {
            return this;
          },
        },
      }),
    },
    setDecorations(
      kind: unknown,
      marks: { hoverMessage?: Hover; range: { line: number } }[],
    ) {
      hovers.set(
        kind,
        marks.flatMap(({ hoverMessage, range }) =>
          hoverMessage
            ? { ...JSON.parse(hoverMessage.value), line: range.line }
            : [],
        ),
      );
    },
  };
  setup([editor], feedback);
  let edited!: (event: unknown) => void;
  workspace.onDidChangeTextDocument = (fn: typeof edited) => {
    edited = fn;
  };
  const document = {} as Record<"close" | "open", (doc: unknown) => void>;
  workspace.onDidCloseTextDocument = (fn: typeof document.close) => {
    document.close = fn;
  };
  workspace.onDidOpenTextDocument = (fn: typeof document.open) => {
    document.open = fn;
  };

  const live = registerLiveEditor(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => undefined,
    async () => undefined,
    lineEnds(),
  );
  return {
    live,
    editor,
    shown: () => [...hovers.values()].flat(),
    changeLanguage() {
      document.close(editor.document);
      document.open(editor.document);
    },
    edit(next: string) {
      const line = text.split("\n").findIndex((row) => /above|below/.test(row));
      const range = { start: { line }, end: { line } };
      text = next;
      edited({ document: editor.document, contentChanges: [{ range, text }] });
    },
  };
}

test("the practice condition is checked without a home and with live feedback off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const feedback of ["all", "off"]) {
    const h = practiceEditor(feedback);
    h.live.changeHome();
    await Promise.resolve();
    const line = practiceText()
      .split("\n")
      .findIndex((row) => row.includes("condition: numeric_state"));

    const [fail, ...rest] = h.shown();
    assert.deepEqual(rest, []);
    assert.equal(fail.line, line);
    // Not "now": what a practice home reads never changes.
    assert.equal(fail.title, "Practice · Condition does not pass");
    assert.deepEqual(fail.facts, [
      { label: "Hallway illuminance", value: "12 lx" },
      {
        label: "Live check",
        value:
          "Practice home. Its sensors have fixed values. Nothing is switched or saved.",
      },
    ]);

    h.edit(practiceText().replace("above: 20", "below: 20"));
    t.mock.timers.tick(250);
    await Promise.resolve();
    assert.deepEqual(
      h.shown().map(({ title }) => title),
      ["Practice · Condition passes"],
    );

    // What it cannot decide gets no mark, not a wrong one or one that waits.
    h.edit(practiceText().replace("above: 20", "above: sensor.kitchen"));
    t.mock.timers.tick(250);
    await Promise.resolve();
    assert.deepEqual(h.shown(), []);
  }
});

test("the practice mark survives the document getting its language", async () => {
  const h = practiceEditor("all");
  h.live.changeHome();
  await Promise.resolve();
  const before = h.shown();
  assert.equal(before.length, 1);

  h.changeLanguage();
  await Promise.resolve();
  assert.deepEqual(h.shown(), before);
});

test("a connection that comes, drops, changes or goes leaves the practice marks alone", async () => {
  const h = practiceEditor("all");
  const asked: string[] = [];
  const remote = (home: string) =>
    ({
      home,
      address: home,
      client: {
        async subscribe(type: string) {
          asked.push(type);
          return () => {};
        },
      },
    }) as unknown as Remote;
  h.live.changeHome();
  await Promise.resolve();
  const before = h.shown();
  assert.equal(before.length, 1);

  const moves = [
    () => h.live.changeHome(remote("home")),
    () => h.live.changeHome(undefined, true),
    () => h.live.changeHome(remote("home")),
    () => h.live.changeHome(remote("other")),
    () => h.live.changeHome(),
  ];
  for (const move of moves) {
    move();
    await Promise.resolve();
    assert.deepEqual(h.shown(), before);
  }
  assert.deepEqual(asked, [], "A real home never hears of the practice one.");
});
