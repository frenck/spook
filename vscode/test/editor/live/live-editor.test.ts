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
  export function cardMarkdown() {}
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

function setup(editors: unknown[]) {
  const idle = () => ({ dispose() {} });
  const visible = new Set<(editors: unknown[]) => void>();
  let feedback = "all";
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
    state: "$(warning) day"`;
  const revealed: number[] = [];
  const editor = {
    document: {
      uri: { scheme: "spook" },
      version: 1,
      getText: () => text,
      lineCount: 10,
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
    setDecorations() {},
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
    rows: { label: string; description: string; detail: string }[],
    options: { matchOnDetail: boolean },
  ) => {
    assert.equal(options.matchOnDetail, true);
    assert.deepEqual(
      rows.map((row) => row.description),
      ["Line 2", "Line 4", "Line 8"],
    );
    assert.match(rows[0].detail, /State trigger for binary_sensor.hall/);
    assert.match(rows[1].detail, /Numeric state trigger for sensor.lux/);
    assert.equal(rows[2].label, "Condition does not pass");
    assert.match(rows[2].detail, /Hall currently reads night/);
    assert.doesNotMatch(JSON.stringify(rows), /\$\(|\p{Cf}/u);
    return rows[2];
  };
  await commands["spook.showLiveChecks"]();
  assert.deepEqual(revealed, [7]);
  live.changeHome();
});

test("two splits of one automation share observers until the last split closes", async () => {
  const document = {
    uri: { scheme: "spook", path: "hall" },
    getText: () => `triggers:
  - trigger: state
    entity_id: binary_sensor.hall
conditions:
  - condition: numeric_state
    entity_id: sensor.lux
    below: 20`,
    lineCount: 7,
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
      setDecorations(_: unknown, marks: unknown[]) {
        this.marks += marks.length;
      },
    };
  }
  const left = split();
  const right = split();
  const { visible } = setup([left]);
  function show(...editors: ReturnType<typeof split>[]) {
    window.visibleTextEditors = editors;
    for (const listener of visible) listener(editors);
  }
  const calls: {
    type: string;
    emit: (event: unknown) => void;
    stops: number;
  }[] = [];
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
        const call = { type, emit, stops: 0 };
        calls.push(call);
        return () => call.stops++;
      },
    },
  } as unknown as Remote);
  show(left, right);
  await Promise.resolve();
  assert.deepEqual(calls.map((call) => call.type).sort(), [
    "subscribe_condition",
    "subscribe_entities",
    "subscribe_trigger",
  ]);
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
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.stops === 1));
});
