import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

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
    setDecorations(_: unknown, marks: Mark[]) {
      this.marks = marks;
    },
  };
}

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
    mode: "auto",
    severity: new Map<typeof first.document, string>(),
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
      get: (name: string, fallback?: string) => {
        if (section === "errorLens") return state.errorLens.get(doc)?.[name];
        if (name === "inlineDiagnosticsSeverity")
          return state.severity.get(doc) ?? fallback;
        return state.mode;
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
  const registration = registerInlineDiagnostics();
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

test("auto tracks Error Lens installation and settings at runtime", () => {
  const { first, state, fire, listeners } = host();
  state.installed = true;
  const registration = registerInlineDiagnostics();
  assert.equal(first.marks.length, 0);
  state.installed = false;
  fire("extensions");
  assert.equal(first.marks.length, 1);
  state.installed = true;
  fire("extensions");
  assert.equal(first.marks.length, 0);
  const config = {
    affectsConfiguration: (key: string) => key === "spook.inlineDiagnostics",
  };
  state.mode = "always";
  fire("configuration", config);
  assert.equal(first.marks.length, 1);
  state.mode = "off";
  fire("configuration", config);
  assert.equal(first.marks.length, 0);
  registration.dispose();
  assert.ok(state.disposed);
  assert.equal(listeners.size, 0);
});

test("auto restores inline messages only where Error Lens messages are disabled", () => {
  const { first, state, fire } = host();
  const managed = editor("spook");
  window.visibleTextEditors.push(managed);
  state.installed = true;
  const registration = registerInlineDiagnostics();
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

test("edits clear both splits until fresh diagnostics arrive and unrelated events leave them alone", () => {
  const { first, state, fire } = host();
  const registration = registerInlineDiagnostics();
  const split = editor();
  split.document = first.document;
  window.visibleTextEditors.push(split);
  fire("visible");
  assert.equal(state.reads, 2);
  assert.equal(split.marks.length, 1);
  const document = first.document;
  fire("edit", { document, contentChanges: [] });
  assert.equal(first.marks.length, 1);
  fire("edit", { document, contentChanges: [{}] });
  fire("visible");
  fire("diagnostics", { uris: [editor("other").document.uri] });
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

test("errors-only filters inline messages per document and refreshes existing splits", () => {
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
  const config = {
    affectsConfiguration: (key: string) =>
      key === "spook.inlineDiagnosticsSeverity",
  };
  const registration = registerInlineDiagnostics();
  assert.equal(first.marks.length, 2);
  state.severity.set(first.document, "errors");
  fire("configuration", config);
  assert.deepEqual(
    first.marks.map((m) => m.renderOptions.after.contentText),
    ["Error · Broken template"],
  );
  assert.equal(first.marks, split.marks);
  assert.equal(managed.marks.length, 2);
  state.severity.set(first.document, "all");
  fire("configuration", config);
  assert.equal(first.marks.length, 2);
  assert.equal(state.issues.length, 3);
  registration.dispose();
});

test("errors-only respects off, auto and always with Error Lens installed", () => {
  const { first, state, fire } = host();
  state.installed = true;
  state.severity.set(first.document, "errors");
  state.issues = [issue(0, "Warning"), issue(1, "Error", 0)];
  const registration = registerInlineDiagnostics();
  assert.equal(first.marks.length, 0);
  const config = {
    affectsConfiguration: (key: string) => key === "spook.inlineDiagnostics",
  };
  state.mode = "always";
  fire("configuration", config);
  assert.deepEqual(
    first.marks.map((mark) => mark.range.start.line),
    [1],
  );
  state.mode = "off";
  fire("configuration", config);
  assert.equal(first.marks.length, 0);
  assert.equal(state.reads, 1);
  registration.dispose();
});
