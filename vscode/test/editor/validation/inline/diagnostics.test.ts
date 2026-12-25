import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument } from "vscode";

import { lineEnds } from "../../../../src/editor/live/line-ends.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const window={}, languages={}, workspace={}, extensions={};
 export const DiagnosticSeverity={Error:0, Warning:1, Information:2, Hint:3};
 export class ThemeColor { constructor(id){this.id=id;} }
 export class Range { constructor(start,end){this.start=start;this.end=end;} }
 export class Disposable {static from(...items){return {dispose(){for(const item of items)item.dispose()}}}}
`);
const { window, languages, workspace, extensions } = await import(api);
const hooks = registerHooks({
  resolve(id, context, next) {
    return id === "vscode"
      ? { url: api, shortCircuit: true }
      : next(id, context);
  },
});
const { registerInlineDiagnostics } =
  await import("../../../../src/editor/validation/inline/diagnostics.ts");
hooks.deregister();

function issue(
  line: number,
  message: string,
  severity = 1,
  source = "Spook",
  character = 0,
) {
  return { message, severity, source, range: { start: { line, character } } };
}

type Mark = {
  range: { start: { line: number; character: number }; end: unknown };
  renderOptions: { after: { contentText: string; color: { id: string } } };
};
function editor(scheme = "file") {
  const uri = { scheme, toString: () => scheme + ":/test.yaml" };
  const document = {
    uri,
    lineCount: 3,
    lineAt: (line: number) => ({ range: { end: { line, character: 10 } } }),
  };
  return {
    document,
    marks: [] as Mark[],
    draws: 0,
    setDecorations(_: unknown, marks: Mark[]) {
      this.draws++;
      this.marks = marks;
    },
  };
}

const besideLine = {
  affectsConfiguration: (key: string) => key === "spook.checks.besideLine",
};

function host() {
  const listeners = new Map<string, (event: never) => void>();
  const listen = (key: string) => (run: (event: never) => void) => {
    listeners.set(key, run);
    return {
      dispose() {
        listeners.delete(key);
      },
    };
  };
  const first = editor();
  const state = {
    installed: false,
    errorLens: new Map<typeof first.document, Record<string, boolean>>(),
    shown: "all",
    disposed: false,
    reads: 0,
    issues: [issue(0, "Initial")],
  };
  Object.assign(window, {
    visibleTextEditors: [first],
    createTextEditorDecorationType: () => ({
      dispose() {
        state.disposed = true;
      },
    }),
    onDidChangeVisibleTextEditors: listen("visible"),
  });
  Object.assign(extensions, {
    getExtension: (id: string) =>
      state.installed && id === "usernamehw.errorlens",
    onDidChange: listen("extensions"),
  });
  Object.assign(languages, {
    getDiagnostics() {
      state.reads++;
      return state.issues;
    },
    onDidChangeDiagnostics: listen("diagnostics"),
  });
  Object.assign(workspace, {
    getConfiguration: (section: string, doc: typeof first.document) => ({
      get: (name: string) => {
        if (section === "errorLens") return state.errorLens.get(doc)?.[name];
        assert.equal(section + "." + name, "spook.checks.besideLine");
        return state.shown;
      },
    }),
    onDidChangeConfiguration: listen("configuration"),
    onDidChangeTextDocument: listen("edit"),
    onDidCloseTextDocument: listen("close"),
  });
  function fire(key: string, event?: unknown) {
    listeners.get(key)?.(event as never);
  }
  return { state, first, fire, listeners };
}

test("show one compact end-of-line message, preferring errors then the first column", () => {
  const { first, state } = host();
  const managed = editor("spook");
  window.visibleTextEditors.push(managed);
  state.issues = [
    issue(0, "Warning"),
    issue(0, "Later", 0, "Spook", 6),
    issue(0, "  Missing\n  name\u202e  ", 0, "Spook templates", 2),
    issue(0, "Duplicate", 0, "Spook templates", 2),
    issue(1, "⚡".repeat(150)),
    issue(1, "Ignored", 0, "YAML"),
    issue(1, "Information", 2),
    issue(2, "Server error", 0, "Home Assistant"),
    issue(3, "Stale", 0),
  ];
  const registration = registerInlineDiagnostics(lineEnds());
  assert.equal(first.marks.length, 2);
  const [error, warning] = first.marks;
  assert.deepEqual(error.range.start, { line: 0, character: 10 });
  assert.equal(error.range.end, error.range.start);
  assert.equal(error.renderOptions.after.contentText, "Error · Missing name");
  assert.equal(error.renderOptions.after.color.id, "editorError.foreground");
  assert.match(warning.renderOptions.after.contentText, /^Warning · ⚡{119}…$/);
  assert.equal(
    warning.renderOptions.after.color.id,
    "editorWarning.foreground",
  );
  assert.equal(
    managed.marks[2].renderOptions.after.contentText,
    "Error · Server error",
  );
  registration.dispose();
});

test("messages step back for Error Lens at runtime, and off hides them", () => {
  const { first, state, fire, listeners } = host();
  state.installed = true;
  const registration = registerInlineDiagnostics(lineEnds());
  assert.equal(first.marks.length, 0);
  state.installed = false;
  fire("extensions");
  assert.equal(first.marks.length, 1);
  state.installed = true;
  fire("extensions");
  assert.equal(first.marks.length, 0);
  state.installed = false;
  fire("extensions");
  assert.equal(first.marks.length, 1);
  state.shown = "off";
  fire("configuration", besideLine);
  assert.equal(first.marks.length, 0);
  registration.dispose();
  assert.ok(state.disposed);
  assert.equal(listeners.size, 0);
});

test("inline messages come back only where Error Lens messages are disabled", () => {
  const { first, state, fire } = host();
  const managed = editor("spook");
  window.visibleTextEditors.push(managed);
  state.installed = true;
  const registration = registerInlineDiagnostics(lineEnds());
  for (const setting of ["enabled", "messageEnabled"]) {
    const config = {
      affectsConfiguration: (key: string) => key === "errorLens." + setting,
    };
    state.errorLens.set(first.document, { [setting]: false });
    fire("configuration", config);
    assert.equal(first.marks.length, 1);
    assert.equal(managed.marks.length, 0);
    state.errorLens.delete(first.document);
    fire("configuration", config);
    assert.equal(first.marks.length, 0);
  }
  registration.dispose();
});

test("edits leave both splits alone until a check says something else", async () => {
  const { first, state, fire } = host();
  const registration = registerInlineDiagnostics(lineEnds());
  const split = editor();
  split.document = first.document;
  window.visibleTextEditors.push(split);
  fire("visible");
  assert.equal(split.marks.length, 1);

  const document = first.document;
  const { draws } = first;
  fire("edit", { document, contentChanges: [{}] });
  await Promise.resolve();
  fire("visible");
  fire("diagnostics", { uris: [document.uri] });
  fire("diagnostics", { uris: [editor("other").document.uri] });
  assert.equal(first.draws, draws);
  assert.equal(first.marks.length, 1);

  // The checks took away what the edit touched, before their event arrives.
  state.issues = [];
  fire("edit", { document, contentChanges: [{}] });
  await Promise.resolve();
  assert.equal(first.marks.length, 0);
  assert.equal(split.marks.length, 0);

  state.issues = [issue(2, "Updated")];
  fire("diagnostics", { uris: [document.uri] });
  assert.equal(first.marks[0].range.start.line, 2);
  assert.equal(split.marks[0].range.start.line, 2);
  state.issues = [];
  fire("diagnostics", { uris: [document.uri] });
  assert.equal(first.marks.length, 0);
  assert.equal(split.marks.length, 0);
  registration.dispose();
});

test("errors-only filters inline messages and refreshes existing splits", () => {
  const { first, state, fire } = host();
  const split = editor();
  split.document = first.document;
  const managed = editor("spook");
  window.visibleTextEditors.push(split, managed);
  state.issues = [
    issue(0, "Warning"),
    issue(1, "Broken template", 0, "Spook templates"),
    issue(2, "Info", 2),
  ];
  const registration = registerInlineDiagnostics(lineEnds());
  assert.equal(first.marks.length, 2);
  state.shown = "errors";
  fire("configuration", besideLine);
  assert.deepEqual(
    first.marks.map((m) => m.renderOptions.after.contentText),
    ["Error · Broken template"],
  );
  assert.equal(first.marks, split.marks);
  assert.equal(managed.marks.length, 1);
  state.shown = "all";
  fire("configuration", besideLine);
  assert.equal(first.marks.length, 2);
  assert.equal(state.issues.length, 3);
  registration.dispose();
});

test("lines with a message are taken, also when Error Lens writes it", () => {
  const { first, state, fire } = host();
  const ends = lineEnds();
  const registration = registerInlineDiagnostics(ends);
  const doc = first.document as unknown as TextDocument;
  assert.equal(ends.free(doc, "live", 0), false);
  assert.equal(ends.free(doc, "live", 1), true);

  state.installed = true;
  fire("extensions");
  assert.equal(first.marks.length, 0);
  assert.equal(ends.free(doc, "live", 0), false);

  state.installed = false;
  state.shown = "off";
  fire("configuration", besideLine);
  assert.equal(ends.free(doc, "live", 0), true);
  registration.dispose();
});

test("a comment that can become a note gets a quiet word behind its last line", () => {
  const { first, state, fire } = host();
  const ends = lineEnds();
  const note = {
    ...issue(0, "Home Assistant won’t keep this comment", 2),
    code: "roundtrip.note",
  };
  Object.assign(note.range, { end: { line: 1, character: 8 } });
  state.issues = [note];
  registerInlineDiagnostics(ends);
  const [mark, ...others] = first.marks;
  assert.equal(others.length, 0);
  assert.equal(mark.range.start.line, 1);
  assert.equal(
    mark.renderOptions.after.contentText,
    "Home Assistant won’t keep this",
  );
  assert.equal(mark.renderOptions.after.color.id, "descriptionForeground");
  const doc = first.document as unknown as TextDocument;
  assert.equal(ends.free(doc, "live", 1), false);

  // A real problem on that line speaks first.
  state.issues = [note, issue(1, "Unknown field")];
  fire("visible");
  assert.deepEqual(
    first.marks.map(({ renderOptions }) => renderOptions.after.contentText),
    ["Warning · Unknown field"],
  );

  state.issues = [note];
  for (const shown of ["errors", "off"]) {
    state.shown = shown;
    fire("configuration", besideLine);
    assert.deepEqual(first.marks, []);
  }
});
