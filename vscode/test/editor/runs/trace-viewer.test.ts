import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type {
  RecordedVisit,
  Step,
} from "../../../src/editor/runs/trace-data.ts";
import type { Recording } from "../../../src/editor/runs/trace-viewer.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(id,handler){this[id]=handler}};
 export const languages={registerDefinitionProvider(){},registerCodeLensProvider(_,provider){this.lenses=provider.provideCodeLenses}};
 export const window={
   createStatusBarItem(){return this.status={show(){},hide(){}}},
   createTextEditorDecorationType(){},
   onDidChangeActiveTextEditor(){},
 };
 export const workspace={
   textDocuments:[],
   registerTextDocumentContentProvider(){},
   onDidCloseTextDocument(fn){this.close=fn},
   openTextDocument(uri){
     return {uri,positionAt:line=>({line}),lineAt:line=>({range:{start:{line}}})};
   },
 };
 export const Uri={from:parts=>({...parts,toString:()=>parts.authority})};
 export const env={},ColorThemeKind={},StatusBarAlignment={},TextEditorRevealType={};
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class Selection extends Range {}
 export class ThemeColor {}
 export class Location {}
 export class CodeLens {constructor(range,command){this.range=range;this.command=command}}
 export class MarkdownString {
   appendText(){return this}
   appendMarkdown(){return this}
 }
`);
const { commands, languages, window, workspace } = await import(stub);
const openDocument = workspace.openTextDocument;
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerTraceViewer } =
  await import("../../../src/editor/runs/trace-viewer.ts");
hooks.deregister();

async function viewer(
  steps: Step[],
  current?: () =>
    import("../../../src/connection/session.ts").Remote | undefined,
  visit?: RecordedVisit,
  choose?: Parameters<typeof registerTraceViewer>[2],
  overrides: Record<string, unknown> = {},
) {
  const messages: string[] = [];
  const lines: number[] = [];
  const opened: unknown[] = [];
  const shown: unknown[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  workspace.openTextDocument = (target: unknown) => {
    opened.push(target);
    return openDocument(target);
  };
  window.showTextDocument = (document: unknown) => {
    shown.push(document);
    return (window.activeTextEditor = {
      document,
      setDecorations() {},
      revealRange(range: { start: { line: number } }) {
        lines.push(range.start.line);
      },
    });
  };
  const unexpected = async () =>
    assert.fail("Navigation must stay in the recorded snapshot");
  const show = registerTraceViewer(
    { subscriptions: [] } as unknown as ExtensionContext,
    unexpected,
    choose ?? unexpected,
    unexpected,
    () => false,
    current,
  );
  const recording = {
    home: "home",
    domain: "script",
    key: "test",
    source: { path: "/test.yaml" },
    text: "actions: []",
    run: { id: "run", outcome: "Finished", start: 0, failed: false },
    labels: new Map(),
    steps,
    ranges: new Map([
      ["condition/0", { start: 1, end: 2 }],
      ["action/0", { start: 3, end: 4 }],
    ]),
    ...overrides,
  } as unknown as Recording;
  await show(recording, visit);
  return {
    recording,
    lines,
    messages,
    opened,
    shown,
    next: commands["spook.nextRunIssue"],
    previous: commands["spook.previousRunIssue"],
  };
}

test("open a unique visit, fall back for a missing visit and refuse ambiguous navigation", async () => {
  const visit = { path: "action/0", time: 1 };
  const step = { ...visit, failed: false, outcome: "Recorded" };
  const steps = [step, { ...step, time: 2 }, { ...step, path: "condition/0" }];
  const unique = await viewer(steps, undefined, visit);
  assert.deepEqual(unique.lines, [3]);
  assert.deepEqual(unique.messages, []);
  const missing = await viewer(steps, undefined, { ...visit, time: 3 });
  assert.deepEqual(missing.lines, [1]);
  assert.match(missing.messages[0], /no longer available/);
  const active = window.activeTextEditor;
  const ambiguous = await viewer(
    [...steps, { ...step, failed: true, outcome: "Failed" }],
    undefined,
    visit,
  );
  assert.equal(window.activeTextEditor, active);
  assert.deepEqual(ambiguous.lines, []);
  assert.match(ambiguous.messages[0], /Multiple visits.*timestamp/);
});

test("navigate failures and unmet conditions in visit order without wrapping or inventing a source", async () => {
  const h = await viewer([
    { time: 0, path: "condition/0", failed: false, outcome: "Not passed" },
    { time: 1, path: "condition/1", failed: false, outcome: "Passed" },
    { time: 2, path: "action/0", failed: true, outcome: "Failed" },
    { time: 3, path: "action/1", failed: false, outcome: "Disabled" },
    { time: 4, path: "action/0", failed: true, outcome: "Template error" },
    { time: 5, path: "action/2", failed: false, outcome: "Not passed" },
  ]);
  assert.match(window.status.text, /3\/6 · Failed/);
  h.previous();
  assert.match(window.status.text, /1\/6 · Not passed/);
  h.previous();
  assert.match(h.messages[0], /No earlier/);
  h.next();
  h.next();
  assert.match(window.status.text, /5\/6 · Template error/);
  h.next();
  assert.match(window.status.text, /6\/6 · Not passed · No source/);
  h.next();
  assert.match(h.messages[1], /No later/);
  assert.deepEqual(h.lines, [3, 1, 3, 3]);
  h.previous();
  assert.match(window.status.text, /5\/6 · Template error/);
  workspace.close(window.activeTextEditor.document);
  h.previous();
  assert.deepEqual(h.lines, [3, 1, 3, 3, 3]);
});

test("distinguish a run with no issues from one with no recorded steps", async () => {
  const clean = await viewer([
    { time: 0, path: "condition/0", failed: false, outcome: "Passed" },
  ]);
  clean.next();
  assert.match(clean.messages[0], /no recorded failures or unmet conditions/i);
  assert.deepEqual(clean.lines, [1]);
  const empty = await viewer([]);
  empty.previous();
  assert.match(empty.messages[0], /no steps/i);
  assert.deepEqual(empty.lines, []);
});

test("inspecting a visit drops pending variable changes on step or connection changes", async () => {
  let finish!: (value: unknown) => void;
  let calls = 0;
  let active = true;
  const remote = {
    home: "home",
    client: {
      request(type: string, fields: unknown) {
        assert.equal(type, "trace/get");
        assert.deepEqual(fields, {
          domain: "script",
          item_id: "test",
          run_id: "run",
        });
        calls++;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
  } as unknown as import("../../../src/connection/session.ts").Remote;
  const h = await viewer(
    [0, 1].map((i) => ({
      time: i,
      path: "sequence/" + i,
      failed: false,
      outcome: "Recorded",
    })),
    () => (active ? remote : undefined),
  );
  window.showQuickPick = () => assert.fail("stale visit");
  const inspect = commands["spook.traceVariables"];
  const first = inspect();
  commands["spook.previousTraceStep"]();
  finish({});
  await first;
  const second = inspect();
  active = false;
  finish({});
  await second;
  assert.equal(h.messages.length, 0);
  await inspect();
  assert.match(h.messages[0], /original home/);
  assert.equal(calls, 2);
});

for (const change of ["none", "editor", "close", "connection"]) {
  test("compare runs while choosing another run · " + change, async () => {
    let remote = {
      home: "home",
    } as import("../../../src/connection/session.ts").Remote;
    const calls: string[] = [];
    commands.executeCommand = (id: string) => calls.push(id);
    let resolve!: (recording: Recording) => void;
    const { recording } = await viewer(
      [],
      () => remote,
      undefined,
      () =>
        new Promise<Recording>((done) => {
          resolve = done;
        }),
    );
    const pending = commands["spook.compareRuns"]();
    const editor = window.activeTextEditor;
    if (change === "editor") window.activeTextEditor = { ...editor };
    if (change === "close") {
      editor.document.isClosed = true;
      workspace.close(editor.document);
    }
    if (change === "connection") remote = { ...remote };
    resolve({
      ...recording,
      text: "actions: [changed]",
      run: { ...recording.run, id: "another", start: 100 },
    });
    await pending;
    assert.deepEqual(calls, change === "none" ? ["vscode.diff"] : []);
  });
}

test("repeat lenses count failures, unmet conditions and calls independently", async () => {
  const child = { domain: "script" as const, key: "welcome", runId: "first" };
  const step = { path: "action/0", failed: false, outcome: "Not passed" };
  await viewer([
    { ...step, time: 0 },
    { ...step, time: 1, failed: true, outcome: "Failed", child },
    { ...step, time: 2, outcome: "Passed" },
    { ...step, time: 3 },
    { ...step, time: 4, failed: true, outcome: "Template error" },
    {
      ...step,
      time: 5,
      outcome: "Action reached",
      child: { ...child, runId: "latest" },
    },
    { ...step, time: 6 },
    { ...step, time: 7, path: "condition/0" },
    { ...step, time: 8, path: "condition/1" },
  ]);
  const doc = window.activeTextEditor.document;
  const lenses = languages.lenses(doc);
  const uri = doc.uri.toString();
  assert.deepEqual(
    lenses.map((lens: import("vscode").CodeLens) => [
      lens.range.start.line,
      lens.command?.title,
      lens.command?.command,
      lens.command?.arguments,
    ]),
    [
      [
        3,
        "Condition not met · Open in draft ×3",
        "spook.traceStepLens",
        [uri, 0, "source"],
      ],
      [
        3,
        "$(call-outgoing) Follow called run ×2",
        "spook.traceStepLens",
        [uri, 5, "follow"],
      ],
      [
        3,
        "$(error) Failed here · Open in draft ×2",
        "spook.traceStepLens",
        [uri, 1, "source"],
      ],
      [
        1,
        "Condition not met · Open in draft",
        "spook.traceStepLens",
        [uri, 7, "source"],
      ],
    ],
  );
});

test("lenses omit passing branches and steps without source ranges", async () => {
  await viewer([
    { path: "condition/0", time: 0, failed: false, outcome: "Passed" },
    { path: "action/1", time: 1, failed: true, outcome: "Failed" },
    { path: "condition/2", time: 2, failed: false, outcome: "Not passed" },
  ]);
  assert.deepEqual(languages.lenses(window.activeTextEditor.document), []);
});

test("status announces recorded step position and missing source without raw trace content", async () => {
  const h = await viewer([
    { time: 0, path: "condition/0", failed: false, outcome: "Not passed" },
    {
      time: 1,
      path: "private/1",
      failed: true,
      outcome: "Failed",
      detail: "private detail",
    },
  ]);
  const label = () => window.status.accessibilityInformation.label;
  assert.equal(window.status.name, "Spook recorded run");
  assert.equal(
    label(),
    "Recorded run, Finished, Step 2 of 2, Failed, Source unavailable, Browse recorded steps",
  );
  h.previous();
  assert.equal(
    label(),
    "Recorded run, Finished, Step 1 of 2, Not passed, Browse recorded steps",
  );
  await viewer([]);
  assert.equal(label(), "Recorded run, Finished, No recorded steps");
});

test("step both ways through repeated visits without wrapping or calling Home Assistant", async () => {
  const requests: string[] = [];
  const remote = {
    home: "home",
    client: {
      async request(type: string) {
        requests.push(type);
      },
    },
  } as unknown as import("../../../src/connection/session.ts").Remote;
  const first = { time: 1, path: "condition/0" };
  const h = await viewer(
    [
      { ...first, failed: false, outcome: "Passed" },
      { time: 2, path: "action/0", failed: false, outcome: "Recorded" },
      { time: 3, path: "action/0", failed: false, outcome: "Disabled" },
      { time: 4, path: "action/1", failed: false, outcome: "Recorded" },
    ],
    () => remote,
    first,
  );
  const previous = commands["spook.previousTraceStep"];
  const next = commands["spook.nextTraceStep"];
  await previous();
  assert.match(window.status.text, /1\/4 · Passed/);
  await next();
  assert.match(window.status.text, /2\/4 · Recorded/);
  await next();
  assert.match(window.status.text, /3\/4 · Disabled/);
  await next();
  assert.match(window.status.text, /4\/4 · Recorded · No source/);
  await next();
  assert.match(window.status.text, /4\/4 · Recorded · No source/);
  await previous();
  assert.match(window.status.text, /3\/4 · Disabled/);
  await previous();
  assert.match(window.status.text, /2\/4 · Recorded/);
  await previous();
  assert.match(window.status.text, /1\/4 · Passed/);
  assert.deepEqual(h.lines, [1, 1, 3, 3, 3, 3, 1]);
  assert.deepEqual(requests, []);
});

const motion = {
  id: "automation.motion",
  domain: "automation",
  key: "motion",
  text: [
    "alias: Hallway motion",
    "triggers:",
    "  - trigger: state",
    "    id: motion",
    "    entity_id: binary_sensor.hallway_motion",
    '    to: "on"',
    "actions:",
    "  - action: light.turn_on",
    "    target:",
    "      entity_id: light.hallway",
  ].join("\n"),
  ranges: new Map([
    ["trigger/0", { start: 2, end: 5 }],
    ["action/0", { start: 7, end: 9 }],
  ]),
};
const motionSteps: Step[] = [
  { time: 1, path: "trigger/0", failed: false, outcome: "Triggered" },
  { time: 2, path: "action/0", failed: false, outcome: "Recorded" },
];

for (const change of ["cancel", "editor"]) {
  test(
    "make a scenario from an automation run without opening an untitled document · " +
      change,
    async () => {
      let picks = 0;
      window.showQuickPick = async (items: unknown[]) => {
        picks++;
        if (change === "cancel") return undefined;
        window.activeTextEditor = {
          document: { uri: { toString: () => "file:///other.yaml" } },
        };
        return items[0];
      };
      const h = await viewer(
        motionSteps,
        undefined,
        undefined,
        undefined,
        motion,
      );
      const editor = window.activeTextEditor;
      // The viewer opens its own snapshot first; only the command's side effects count.
      h.opened.length = 0;
      h.shown.length = 0;
      await commands["spook.makeScenario"]();
      assert.equal(picks, 1);
      assert.deepEqual(h.opened, []);
      assert.deepEqual(h.shown, []);
      assert.equal(window.activeTextEditor === editor, change === "cancel");
    },
  );
}

test("turn a recorded failure into an untitled YAML expectation", async () => {
  const h = await viewer(
    [motionSteps[0], { ...motionSteps[1], outcome: "Failed", failed: true }],
    undefined,
    undefined,
    undefined,
    {
      ...motion,
      run: { id: "run", outcome: "Failed", failed: true, start: 0 },
    },
  );
  window.showQuickPick = async (items: { action: string | null }[]) =>
    items.find((item) => item.action === "light.turn_on");
  await commands["spook.makeScenario"]();
  assert.equal(h.opened.length, 2);
  assert.equal(h.shown.length, 2);
  const draft = h.opened[1] as { language: string; content: string };
  assert.equal(draft.language, "yaml");
  assert.match(draft.content, /automation: automation\.motion/);
  assert.match(draft.content, /trigger: motion/);
  assert.match(draft.content, /action: light\.turn_on/);
  assert.doesNotMatch(draft.content, /light\.hallway/);
});
