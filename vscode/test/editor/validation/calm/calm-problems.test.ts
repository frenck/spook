import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { Diagnostic, Uri } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {}, window = {}, workspace = {};
  export class Range {
    constructor(line, character, endLine, endCharacter) {
      this.start = {line, character};
      this.end = {line: endLine, character: endCharacter};
    }
  }
`);
const { languages, window, workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const {
  calmProblems,
  evidence,
  leaveIgnored,
  showEveryProblem,
  sortedProblems,
  weighProblems,
} = await import("../../../../src/editor/validation/calm/calm-problems.ts");
hooks.deregister();

const uri = { toString: () => "spook:/hall" } as Uri;

function problem(message: string, line: number, from = 2, to = 8, code = "") {
  const range = new Range(line, from, line, to);
  return { message, range, severity: 0, code } as Diagnostic;
}

function host(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listeners = new Map<string, (event?: unknown) => void>();
  const listen = (name: string) => (run: (event?: unknown) => void) => {
    listeners.set(name, run);
    return { dispose: () => listeners.delete(name) };
  };
  let shown: readonly Diagnostic[] = [];
  let writes = 0;
  const document = { uri };
  const editor = { document, selections: [{ active: { line: 0 } }] };
  languages.createDiagnosticCollection = () => ({
    set(_: Uri, items: readonly Diagnostic[]) {
      shown = items;
      writes++;
    },
    delete() {
      shown = [];
    },
    clear() {
      shown = [];
    },
    dispose() {},
  });
  Object.assign(workspace, {
    onDidChangeTextDocument: listen("edit"),
    onDidSaveTextDocument: listen("save"),
    onDidCloseTextDocument: listen("close"),
  });
  Object.assign(window, {
    activeTextEditor: editor,
    onDidChangeTextEditorSelection: listen("select"),
    onDidChangeActiveTextEditor: listen("activate"),
  });
  const problems = calmProblems("test");
  t.after(() => problems.dispose());

  function cursor(line: number) {
    editor.selections = [{ active: { line } }];
    listeners.get("select")!();
  }
  function type(line: number, character: number, text: string, to = character) {
    const range = new Range(line, character, line, to);
    const contentChanges = [{ range, text }];
    listeners.get("edit")!({ document, contentChanges });
    cursor(line + text.split("\n").length - 1);
  }
  return {
    problems,
    cursor,
    type,
    editor,
    writes: () => writes,
    fire: (name: string, event?: unknown) => listeners.get(name)!(event),
    messages: () => shown.map(({ message }) => message),
    lines: () => shown.map(({ range }) => range.start.line),
  };
}

test("a problem on the line being written waits until the cursor leaves it", (t) => {
  const h = host(t);
  h.cursor(3);
  h.type(3, 4, "o");
  h.problems.set(uri, [problem("Unknown field", 3), problem("Elsewhere", 6)]);
  assert.deepEqual(h.messages(), ["Elsewhere"]);
  const writes = h.writes();
  h.type(3, 12, "n");
  assert.deepEqual(h.messages(), ["Elsewhere"]);
  assert.equal(h.writes(), writes);

  h.cursor(4);
  assert.deepEqual(h.messages(), ["Unknown field", "Elsewhere"]);
});

test("typing that clearly stopped shows what waited, and more typing starts over", (t) => {
  const h = host(t);
  h.type(0, 9, "o");
  h.problems.set(uri, [problem("Unknown field", 0)]);
  t.mock.timers.tick(1999);
  h.type(0, 10, "n");
  t.mock.timers.tick(1999);
  assert.deepEqual(h.messages(), []);
  t.mock.timers.tick(1);
  assert.deepEqual(h.messages(), ["Unknown field"]);
});

test("all collections follow the same cursor, until the last one is gone", (t) => {
  const h = host(t);
  const own = languages.createDiagnosticCollection;
  let second: readonly Diagnostic[] = [];
  languages.createDiagnosticCollection = () => ({
    ...own(),
    set: (_: Uri, items: readonly Diagnostic[]) => (second = items),
  });
  let registered = 0;
  const listen = workspace.onDidChangeTextDocument;
  workspace.onDidChangeTextDocument = (run: () => void) => {
    registered++;
    return listen(run);
  };
  let timers = 0;
  const start = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => {
    timers++;
    return start(run, ms);
  });

  // The other one starts while somebody is typing already.
  h.cursor(3);
  h.type(3, 4, "o");
  const other = calmProblems("other");
  t.after(() => other.dispose());
  h.type(3, 5, "n");
  assert.deepEqual([registered, timers], [0, 2]);

  // Its first answer comes late, and waits just the same.
  other.set(uri, [problem("Late", 3), problem("Elsewhere", 6)]);
  h.problems.set(uri, [problem("Unknown field", 3)]);
  const late = () => second.map(({ message }) => message);
  assert.deepEqual([h.messages(), late()], [[], ["Elsewhere"]]);

  // One goes, and the other still knows about the cursor.
  h.problems.dispose();
  h.type(3, 12, "f");
  assert.deepEqual(late(), ["Elsewhere"]);
  t.mock.timers.tick(2000);
  assert.deepEqual(late(), ["Late", "Elsewhere"]);

  other.dispose();
  assert.throws(() => h.cursor(1));
});

test("a problem that was there stays unless the edit touches it", (t) => {
  const h = host(t);
  h.problems.set(uri, [problem("Old", 2, 2, 8), problem("Below", 5)]);
  const { length } = h.messages();
  assert.equal(length, 2);
  const writes = h.writes();

  // Behind it on the same line: nothing is even drawn again.
  h.cursor(2);
  h.type(2, 20, "x");
  assert.equal(h.writes(), writes);
  h.problems.set(uri, [
    problem("Old", 2, 2, 8),
    problem("New", 2, 20, 21),
    problem("Below", 5),
  ]);
  assert.deepEqual(h.messages(), ["Old", "Below"]);

  // In the middle of it: the old verdict is about text that is gone.
  h.type(2, 4, "x");
  assert.deepEqual(h.messages(), ["Below"]);
});

test("problems move along with the text above them", (t) => {
  const h = host(t);
  h.problems.set(uri, [problem("Same line", 1, 6, 9), problem("Below", 5)]);
  h.cursor(1);
  h.type(1, 2, "\n");
  assert.deepEqual(h.lines(), [2, 6]);
  h.cursor(0);
  h.type(0, 0, "# one\n# two\n");
  assert.deepEqual(h.lines(), [4, 8]);
});

test("a paste is measured once, however many problems are below it", (t) => {
  const h = host(t);
  h.problems.set(
    uri,
    Array.from({ length: 50 }, (_, index) => problem("Below", 10 + index)),
  );
  const pasted = "delay: 1\n".repeat(20);
  const split = t.mock.method(String.prototype, "split");
  h.fire("edit", {
    document: h.editor.document,
    contentChanges: [{ range: new Range(2, 0, 2, 0), text: pasted }],
  });
  const measured = split.mock.calls.filter(
    (call) => String(call.this) === pasted,
  );
  split.mock.restore();
  assert.equal(measured.length, 1);
  assert.equal(h.lines()[0], 30);
  assert.equal(h.lines().at(-1), 79);
});

test("Enter behind a problem finishes that line and keeps the problem in place", (t) => {
  const h = host(t);
  h.cursor(2);
  h.type(2, 7, "x");
  h.problems.set(uri, [problem("Unknown field", 2, 2, 8)]);
  assert.deepEqual(h.messages(), []);
  h.type(2, 8, "\n  ");
  assert.deepEqual(h.messages(), ["Unknown field"]);
  assert.deepEqual(h.lines(), [2]);
});

test("an unfinished line that breaks the file changes nothing on the other lines", (t) => {
  const h = host(t);
  h.problems.set(uri, [problem("Known", 7)]);
  h.cursor(2);
  h.type(2, 4, "{");
  h.problems.set(uri, [problem("Broken", 3, 0, 1, "yaml.syntax")]);
  assert.deepEqual(h.messages(), ["Known"]);
  t.mock.timers.tick(2000);
  assert.deepEqual(h.messages(), ["Broken"]);
});

test("a mistake above the line being written waits when that line brings it to light", (t) => {
  const h = host(t);
  h.cursor(5);
  h.type(5, 4, "d");
  const dash = problem(
    "Start this action with a dash.",
    3,
    2,
    8,
    "yaml.syntax",
  );
  h.problems.set(uri, [dash]);
  assert.deepEqual(h.messages(), [dash.message]);

  h.problems.set(uri, []);
  evidence.set(dash, 2);
  h.problems.set(uri, [dash]);
  assert.deepEqual(h.messages(), []);
  h.cursor(6);
  assert.deepEqual(h.messages(), [dash.message]);
});

test("a save shows everything at once, and so does a check of any kind", (t) => {
  for (const show of ["save", "check"]) {
    const h = host(t);
    h.type(0, 4, "o");
    h.problems.set(uri, [problem("Unknown field", 0)]);
    assert.deepEqual(h.messages(), []);
    if (show === "save") h.fire("save", { uri });
    else showEveryProblem(uri);
    assert.deepEqual(h.messages(), ["Unknown field"], show);
    h.problems.dispose();
    t.mock.timers.reset();
  }
});

test("a fix away from the cursor is nobody writing", (t) => {
  const h = host(t);
  h.cursor(9);
  h.fire("edit", {
    document: h.editor.document,
    contentChanges: [{ range: new Range(3, 0, 3, 4), text: "state" }],
  });
  h.problems.set(uri, [problem("Unknown field", 3)]);
  assert.deepEqual(h.messages(), ["Unknown field"]);
});

test("a finding about text that is gone cannot come back with an older list", (t) => {
  const h = host(t);
  const old = problem("Old", 4);
  h.problems.set(uri, [old]);
  h.cursor(4);
  h.type(4, 3, "x");
  t.mock.timers.tick(2000);
  h.problems.set(uri, [old]);
  assert.deepEqual(h.messages(), []);
});

test("what a comment loses waits until the cursor leaves it, not for a pause or a save", (t) => {
  const h = host(t);
  h.cursor(2);
  h.type(2, 4, "x");
  h.problems.set(uri, [
    problem("Kept as a note", 2, 2, 8, "roundtrip.note"),
    problem("Unknown field", 2, 10, 12),
  ]);
  assert.deepEqual(h.messages(), []);
  h.fire("save", { uri });
  assert.deepEqual(h.messages(), ["Unknown field"]);
  t.mock.timers.tick(5000);
  assert.deepEqual(h.messages(), ["Unknown field"]);

  // A later answer about the same line waits just the same.
  h.problems.set(uri, [problem("Still a note", 2, 2, 8, "roundtrip.note")]);
  assert.deepEqual(h.messages(), []);
  h.cursor(3);
  assert.deepEqual(h.messages(), ["Still a note"]);
});

test("an explicit check shows a comment that can become a note too", (t) => {
  const h = host(t);
  h.cursor(2);
  h.type(2, 4, "x");
  h.problems.set(uri, [problem("A note", 2, 2, 8, "roundtrip.note")]);
  showEveryProblem(uri);
  assert.deepEqual(h.messages(), ["A note"]);
});

test("what is ignored has no line, comes back when that ends, and moves along", (t) => {
  const { problems, messages, type } = host(t);
  let quiet = true;
  leaveIgnored((_, { message }) => message === "old lamp" && quiet);
  t.after(() => leaveIgnored());
  problems.set(uri, [problem("old lamp", 4), problem("new lamp", 5)]);
  assert.deepEqual(messages(), ["new lamp"]);
  const named = () => sortedProblems(uri).quiet.map(({ message }) => message);
  assert.deepEqual(named(), ["old lamp"]);

  type(1, 0, "\n");
  assert.equal(sortedProblems(uri).quiet[0].range.start.line, 5);
  quiet = false;
  weighProblems(uri);
  assert.deepEqual(messages(), ["old lamp", "new lamp"]);
  assert.deepEqual(named(), []);
});

test("a line waits for the first answer, and then stays the way it was", (t) => {
  const { problems, messages } = host(t);
  let quiet: boolean | undefined;
  leaveIgnored(() => quiet);
  t.after(() => leaveIgnored());
  const lamp = () => [problem("old lamp", 4)];
  problems.set(uri, lamp());
  assert.deepEqual(messages(), []);

  quiet = false;
  weighProblems(uri);
  assert.deepEqual(messages(), ["old lamp"]);

  // Nobody knows for a moment. A new look at the text changes nothing.
  quiet = undefined;
  problems.set(uri, lamp());
  assert.deepEqual(messages(), ["old lamp"]);
  quiet = true;
  problems.set(uri, lamp());
  quiet = undefined;
  problems.set(uri, lamp());
  assert.deepEqual(messages(), []);
});
