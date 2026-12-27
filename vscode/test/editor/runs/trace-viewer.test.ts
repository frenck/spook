import assert from "node:assert/strict";
import test from "node:test";

import type { CodeLensProvider, ExtensionContext } from "vscode";

import type { Recording } from "../../../src/editor/runs/recording.ts";
import type {
  RecordedVisit,
  Step,
} from "../../../src/editor/runs/trace-data.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";
import { fakeStatusBarItem } from "../../status-bar-item.ts";
import { MarkdownString } from "../../vscode.ts";

const { commands, env, languages, window, workspace } = fakeVscode({
  Uri: {
    joinPath: (_, folder, name) => folder + "/" + name,
    from: (parts: { authority: string }) => ({
      ...parts,
      toString: () => parts.authority,
    }),
  },
  // Only what is said, without the marks around it.
  MarkdownString: class extends MarkdownString {
    override appendMarkdown() {
      return this;
    }
  },
});
Object.assign(languages, {
  registerDefinitionProvider() {},
  registerCodeLensProvider(_: unknown, provider: CodeLensProvider) {
    languages.lenses = provider.provideCodeLenses;
    provider.onDidChangeCodeLenses!(() => (languages.refreshed = true));
  },
});
Object.assign(window, {
  createStatusBarItem: () => (window.status = fakeStatusBarItem()),
  createTextEditorDecorationType: (options: unknown) => options,
  onDidChangeActiveTextEditor() {},
});
Object.assign(workspace, {
  textDocuments: [],
  registerTextDocumentContentProvider() {},
  onDidCloseTextDocument(listener: unknown) {
    workspace.close = listener;
  },
  openTextDocument: (uri: unknown) => ({
    uri,
    positionAt: (line: number) => ({ line }),
    lineAt: (line: number) => ({ range: { start: { line } } }),
  }),
});
env.clipboard = {
  writeText: async (text: string) => {
    env.copied = text;
  },
};
const { registerTraceViewer } =
  await import("../../../src/editor/runs/trace-viewer.ts");

// What a lens says of the whole run has tests of its own.
const stepLenses = (doc: unknown): import("vscode").CodeLens[] =>
  languages
    .lenses(doc)
    .filter((lens: import("vscode").CodeLens) => lens.command?.command);

async function viewer(
  steps: Step[],
  current?: () =>
    import("../../../src/connection/session.ts").Remote | undefined,
  visit?: RecordedVisit,
  choose?: Parameters<typeof registerTraceViewer>[1]["choose"],
  changes?: Recording["changes"],
  home = "home",
  more: Partial<Recording> = {},
) {
  type Marker = { gutterIconPath?: string };
  const decorated = new Map<Marker, string[]>();
  const repainted: string[] = [];
  function hovers(icon: string) {
    return [...decorated].flatMap(([mark, values]) =>
      mark.gutterIconPath === icon ? values : [],
    );
  }
  const ends: string[] = [];
  const messages: string[] = [];
  const lines: number[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showTextDocument = (document: unknown) =>
    (window.activeTextEditor = {
      document,
      setDecorations(
        mark: Marker,
        options: {
          hoverMessage: { value: string };
          renderOptions: { after: { contentText: string } };
        }[],
      ) {
        if (mark.gutterIconPath) {
          repainted.push(mark.gutterIconPath);
          ends.push(
            ...options.map(
              ({ renderOptions }) => renderOptions.after.contentText,
            ),
          );
          decorated.set(
            mark,
            options.map((option) => option.hoverMessage.value),
          );
        }
      },
      revealRange(range: { start: { line: number } }) {
        lines.push(range.start.line);
      },
    });
  const unexpected = async () =>
    assert.fail("Navigation must stay in the recorded snapshot");
  const { show, snapshot } = registerTraceViewer(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      reopen: unexpected,
      choose: choose ?? unexpected,
      follow: unexpected,
      matches: () => false,
      current: current ?? (() => undefined),
    },
  );
  const recording = {
    home,
    domain: "script",
    key: "test",
    source: { path: "/test.yaml" },
    text: "actions: []",
    run: { id: "run", outcome: "Finished", start: 0, failed: false },
    labels: new Map(),
    clock: { timeZone: "UTC" },
    story: { endedItself: false, replaced: false, conditions: 1 },
    changes,
    steps,
    ranges: new Map([
      ["condition/0", { start: 1, end: 2 }],
      ["action/0", { start: 3, end: 4 }],
    ]),
    ...more,
  } as unknown as Recording;
  await show(recording, visit);
  return {
    recording,
    show,
    snapshot,
    ends,
    repainted,
    hovers,
    lines,
    messages,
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
  const remote = fakeRemote({
    home: "home",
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
  });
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

test("inspecting a visit of a run that is gone says so", async () => {
  const remote = fakeRemote({
    home: "home",
    async request() {
      throw new Error("The trace could not be found");
    },
  });
  const h = await viewer(
    [{ time: 0, path: "sequence/0", failed: false, outcome: "Recorded" }],
    () => remote,
  );
  await commands["spook.traceVariables"]();
  assert.equal(h.messages.length, 1);
  assert.match(h.messages[0], /may have removed it from history/);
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
      outcome: "Asked",
      child: { ...child, runId: "latest" },
    },
    { ...step, time: 6 },
    { ...step, time: 7, path: "condition/0" },
    { ...step, time: 8, path: "condition/1" },
  ]);
  const doc = window.activeTextEditor.document;
  const lenses = stepLenses(doc);
  const uri = doc.uri.toString();
  assert.deepEqual(
    lenses.map((lens) => [
      lens.range.start.line,
      lens.command?.title,
      lens.command?.command,
      lens.command?.arguments?.slice(0, 3),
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
      [3, "Show Full Error", "spook.traceStepLens", [uri, 1, "error"]],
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
  assert.deepEqual(stepLenses(window.activeTextEditor.document), []);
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
  // Ends with the run in one sentence, for who does not see its first line.
  const label = () =>
    window.status.accessibilityInformation.label.replace(
      /, Started at Jan 1, 1970, 12:00\sAM, finished\.$/,
      "",
    );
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
  const remote = fakeRemote({
    home: "home",
    async request(type: string) {
      requests.push(type);
    },
  });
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

test("Copilot lens selects the failed visit once per line", async () => {
  workspace.isTrusted = true;
  workspace.getConfiguration = () => ({ get: () => false });
  try {
    await viewer([
      { path: "action/0", time: 1, failed: false, outcome: "Not passed" },
      { path: "action/0", time: 2, failed: true, outcome: "Failed" },
    ]);
    const doc = window.activeTextEditor.document;
    const lenses = languages
      .lenses(doc)
      .filter(
        (l: import("vscode").CodeLens) =>
          l.command?.arguments?.[2] === "explain",
      );
    assert.equal(lenses.length, 1);
    assert.equal(lenses[0].command.arguments[1], 1);
    const calls: unknown[] = [];
    commands.executeCommand = (...args: unknown[]) => calls.push(args);
    await commands["spook.traceStepLens"](...lenses[0].command.arguments);
    assert.deepEqual(calls, [["spook.askCopilot", doc.uri]]);
  } finally {
    workspace.isTrusted = false;
  }
});

test("a practice run has no Copilot, because no connected home holds it", async () => {
  workspace.isTrusted = true;
  workspace.getConfiguration = () => ({ get: () => false });
  const failed = { path: "action/0", time: 1, failed: true, outcome: "Failed" };
  const explains = async (home: string) => {
    await viewer([failed], undefined, undefined, undefined, undefined, home);
    return languages
      .lenses(window.activeTextEditor.document)
      .some(
        ({ command }: import("vscode").CodeLens) =>
          command?.arguments?.[2] === "explain",
      );
  };
  try {
    assert.equal(await explains("home"), true);
    assert.equal(await explains("practice"), false);
  } finally {
    workspace.isTrusted = false;
  }
});

test("gutter marks and hovers follow each loop visit without extra requests", async () => {
  const first = {
    path: "action/0",
    time: 1,
    failed: false,
    outcome: "Recorded",
  };
  const second = { ...first, time: 2 };
  const failed = {
    path: "condition/0",
    time: 3,
    failed: true,
    outcome: "Failed",
  };
  const { hovers, repainted } = await viewer(
    [first, second, failed],
    undefined,
    first,
    undefined,
    new Map([
      [first, [{ label: "level", description: "85" }]],
      [second, [{ label: "level", description: "86" }]],
    ]),
  );
  const hover = () => hovers("media/trace-step.svg")[0];
  assert.match(hover(), /Visit 1 \/ 2.*level = 85/);
  assert.doesNotMatch(hover(), /level = 86/);
  assert.match(hovers("media/fail.svg")[0], /Earlier change.*level = 86/);
  repainted.length = 0;
  await commands["spook.nextTraceStep"]();
  assert.deepEqual(repainted, ["media/trace-step.svg"]);
  assert.match(hover(), /Visit 2 \/ 2.*level = 86/);
});

test("ordinary step navigation moves focus without resending gutter marks", async () => {
  const first = {
    path: "condition/0",
    time: 1,
    failed: false,
    outcome: "Passed",
  };
  const second = { ...first, path: "action/0", time: 2, outcome: "Recorded" };
  const { repainted, lines } = await viewer([first, second], undefined, first);
  repainted.length = 0;
  await commands["spook.nextTraceStep"]();
  await commands["spook.previousTraceStep"]();
  assert.deepEqual(lines, [1, 3, 1]);
  assert.deepEqual(repainted, []);
});

test("leaving an earlier visit restores the last outcome and clears its old icon", async () => {
  const first = {
    path: "condition/0",
    time: 1,
    failed: false,
    outcome: "Passed",
  };
  const other = { ...first, path: "action/0", time: 2, outcome: "Recorded" };
  const last = { ...first, time: 3, outcome: "Not passed" };
  const { hovers } = await viewer([first, other, last], undefined, first);
  assert.match(hovers("media/pass.svg")[0], /Visit 1/);
  await commands["spook.nextTraceStep"]();
  assert.deepEqual(hovers("media/pass.svg"), []);
  assert.match(hovers("media/trace-stop.svg")[0], /Visit 2/);
  await commands["spook.previousTraceStep"]();
  assert.deepEqual(hovers("media/trace-stop.svg"), []);
  assert.match(hovers("media/pass.svg")[0], /Visit 1/);
});

test("refresh preserves a working trace on failure and invalidates obsolete lenses", async () => {
  const step = {
    path: "action/0",
    time: 1,
    failed: true,
    outcome: "Failed",
    child: { domain: "script" as const, key: "child", runId: "id" },
  };
  const { recording, show, snapshot, lines } = await viewer([step]);
  const doc = window.activeTextEditor.document;
  const old = languages
    .lenses(doc)
    .find(
      (lens: import("vscode").CodeLens) =>
        lens.command?.arguments?.[2] === "follow",
    );
  const open = workspace.openTextDocument;
  workspace.textDocuments = [doc];
  try {
    workspace.openTextDocument = async () => {
      throw new Error("failed");
    };
    await assert.rejects(show(recording));
    assert.equal(snapshot(doc.uri)?.steps, recording.steps);
    let fail!: (error: Error) => void;
    workspace.openTextDocument = () =>
      new Promise((_, reject) => {
        fail = reject;
      });
    const pending = show(recording);
    workspace.openTextDocument = open;
    const steps = [{ ...step, child: undefined }];
    await show({ ...recording, steps });
    fail(new Error("late"));
    await assert.rejects(pending);
    assert.equal(snapshot(doc.uri)?.steps, steps);
    assert.ok(languages.refreshed);
    const count = lines.length;
    await commands["spook.traceStepLens"](...old.command.arguments);
    assert.equal(lines.length, count);
  } finally {
    workspace.openTextDocument = open;
    workspace.textDocuments = [];
  }
});

test("a run that cannot be shown leaves nothing behind", async () => {
  const step = { path: "action/0", time: 1, failed: false, outcome: "" };
  const { recording, show, snapshot } = await viewer([step]);
  const showDocument = window.showTextDocument;
  let uri!: import("vscode").Uri;
  window.showTextDocument = (document: import("vscode").TextDocument) => {
    ({ uri } = document);
    return Object.assign(showDocument(document), {
      setDecorations() {
        throw new Error("failed");
      },
    });
  };
  try {
    await assert.rejects(show(recording), /failed/);
    assert.equal(snapshot(uri), undefined);
  } finally {
    window.showTextDocument = showDocument;
  }
});

test("a lens without the run it belongs to does nothing", async () => {
  const step = { path: "action/0", time: 1, failed: false, outcome: "" };
  await viewer([step]);
  window.activeTextEditor.document = { uri: "file:///test.yaml" };
  await commands["spook.traceStepLens"]("file:///test.yaml", 0, "source");
});

type Lens = import("vscode").CodeLens;
const failure = { path: "action/0", time: 1, failed: true, outcome: "Failed" };
const headed = () =>
  languages
    .lenses(window.activeTextEditor.document)
    .filter(({ range }: Lens) => range.start.line === 0)
    .map(({ command }: Lens) => [
      command!.title.replace(/\s/g, " "),
      command!.command,
    ]);

test("the first line tells the run, and what somebody has to know before reading on", async () => {
  const says = "Started at Jan 1, 1970, 12:00 AM, finished.";
  await viewer([]);
  assert.deepEqual(headed()[0], [says, ""]);
  assert.ok(window.status.tooltip.replace(/\s/g, " ").startsWith(says));

  const zone = { clock: { timeZone: "Pacific/Chatham" } };
  const args = [undefined, undefined, undefined, undefined, "home"] as const;
  await viewer([], ...args, { ...zone, older: true });
  assert.deepEqual(headed().slice(1), [
    ["This run is from before your last save.", ""],
    ["Compare with Draft", "spook.compareTrace"],
    ["Times are those of your home, Pacific/Chatham.", ""],
  ]);
});

test("the line that failed says why in one line, and the hover has all of it", async () => {
  const around = { ...failure, path: "action", time: 0 };
  // The emoji is right where the line is cut.
  const long =
    "Unknown entity light.hall. ".padEnd(98, "And more. ") + "💡 And more.";
  const h = await viewer(
    [around, failure],
    undefined,
    undefined,
    undefined,
    undefined,
    "home",
    {
      errors: new Map([
        [around, long],
        [failure, long],
      ]),
      ranges: new Map([
        ["action", { start: 2, end: 9 }],
        ["action/0", { start: 3, end: 4 }],
      ]),
    },
  );
  assert.equal(h.ends[0], "Failed");
  assert.match(h.ends[1], /^Failed here: Unknown entity light\.hall\. .*💡…$/u);
  assert.ok(h.ends[1].length < 120);
  const [outer, inner] = h.hovers("media/fail.svg");
  assert.ok(inner.includes(long));
  assert.ok(inner.includes("Show Full Error"));
  assert.ok(!outer.includes("Unknown entity"));

  // An older Spook in Home Assistant. The line is as it was.
  const old = await viewer([failure]);
  assert.deepEqual(old.ends, ["Failed"]);
});

test("the full error is read when somebody asks, with a warning, and copied only on request", async () => {
  const at = "1970-01-01T00:00:00.001Z";
  let answer: unknown = {
    trace: { "action/0": [{ timestamp: at, error: "token hunter2" }] },
  };
  const calls: string[] = [];
  const remote = fakeRemote({
    home: "home",
    async request(type: string) {
      calls.push(type);
      return answer;
    },
  });
  let connected: typeof remote | undefined = remote;
  const h = await viewer([failure], () => connected);
  assert.deepEqual(calls, [], "Nobody asked yet.");

  const shown: { message: string; detail?: string }[] = [];
  let choice: string | undefined;
  window.showInformationMessage = async (
    message: string,
    options?: { modal: boolean; detail: string },
  ) => {
    shown.push({ message, detail: options?.detail });
    return choice;
  };
  const lens = stepLenses(window.activeTextEditor.document).find(
    ({ command }) => command!.title === "Show Full Error",
  )!;
  await commands["spook.traceStepLens"](...lens.command!.arguments!);
  assert.match(shown[0].detail!, /can hold a code or a token/);
  assert.match(shown[0].detail!, /token hunter2$/);
  assert.equal(env.copied, undefined);
  assert.ok(
    !JSON.stringify(h.snapshot(window.activeTextEditor.document.uri)).includes(
      "hunter2",
    ),
  );

  choice = "Copy";
  await commands["spook.showFullError"]();
  assert.equal(env.copied, "token hunter2");

  // Nobody could read the end of this one, so it is not copied either.
  const long = "x".repeat(5000) + "token hunter3";
  answer = { trace: { "action/0": [{ timestamp: at, error: long }] } };
  await commands["spook.showFullError"]();
  const { detail } = shown.at(-1)!;
  assert.match(detail!, /^This is the first part of what Home Assistant wrote/);
  assert.ok(detail!.endsWith("\n\n" + env.copied));
  assert.doesNotMatch(env.copied, /hunter3/);

  answer = { trace: {} };
  await commands["spook.showFullError"]();
  assert.match(shown.at(-1)!.message, /recorded no error/);
  answer = undefined;
  await commands["spook.showFullError"]();
  assert.match(shown.at(-1)!.message, /may have removed it/);

  connected = undefined;
  const count = calls.length;
  await commands["spook.showFullError"]();
  assert.match(shown.at(-1)!.message, /original home/);
  assert.equal(calls.length, count);

  // A link in a hover from before a refresh leads nowhere.
  const before = shown.length;
  await commands["spook.showFullError"](
    window.activeTextEditor.document.uri.toString(),
    0,
    -1,
  );
  assert.equal(shown.length, before);
});

test("an error that no step holds still has a way to read it", async () => {
  const story = {
    endedItself: false,
    replaced: false,
    conditions: 1,
    error: "Went wrong.",
  };
  await viewer([], undefined, undefined, undefined, undefined, "home", {
    story,
    run: { id: "run", outcome: "Failed", start: 0, failed: true },
  });
  assert.match(headed()[0][0], /failed: Went wrong\.$/);
  assert.deepEqual(headed()[1], ["Show Full Error", "spook.showFullError"]);
});

test("an action says what was asked, never what came of it", async () => {
  const step = { ...failure, failed: false, outcome: "Asked" };
  for (const [asked, expected] of [
    ["light.turn_on", "Asked to turn on"],
    ["light.turn_off", "Asked to turn off"],
    ["light.toggle", "Asked to toggle"],
    ["notify.send_message", "Asked for notify.send_message"],
    [undefined, "Asked"],
  ] as const) {
    const h = await viewer([{ ...step, asked }]);
    assert.deepEqual(h.ends, [expected]);
    assert.ok(window.status.text.includes(expected));
  }
});
