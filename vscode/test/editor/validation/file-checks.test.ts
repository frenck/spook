import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { Diagnostic, ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const Uri = {}, languages = {}, window = {}, workspace = {};
  export const DiagnosticSeverity = {Error: 0, Warning: 1, Information: 2};
  export class Diagnostic {
    constructor(range, message, severity) {
      Object.assign(this, {range, message, severity});
    }
  }
  export class Range {
    constructor(start, end) {this.start = start; this.end = end}
  }
  export class Selection extends Range {}
`);
const { languages, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerFileValidation } =
  await import("../../../src/editor/validation/file-validation.ts");
hooks.deregister();

const automations = `- alias: Hall
  triggers: []
  actions: []
  mode: wrong
- alias: Kitchen
  triggers: []
  actions: []
  mode: wrong
`;

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let text = automations;
  let linked = true;
  let mistakes: { start: number; end: number }[] = [];
  let asked = 0;
  let fails = false;
  let shown: Diagnostic[] = [];
  const positionAt = (offset: number) => {
    const lines = text.slice(0, offset).split("\n");
    return { line: lines.length - 1, character: lines.at(-1)!.length };
  };
  const doc = {
    uri: {
      scheme: "file",
      path: "/config/automations.yaml",
      toString: () => "file:///config/automations.yaml",
    },
    version: 1,
    getText: () => text,
    positionAt,
  };
  const idle = () => ({ dispose() {} });
  const edits: ((event: unknown) => void)[] = [];
  Object.assign(languages, {
    createDiagnosticCollection: () => ({
      set: (_: unknown, items: Diagnostic[]) => (shown = items),
      delete: () => (shown = []),
      dispose() {},
    }),
  });
  Object.assign(window, {
    activeTextEditor: { document: doc, selections: [] },
    onDidChangeTextEditorSelection: idle,
    onDidChangeActiveTextEditor: idle,
  });
  Object.assign(workspace, {
    isTrusted: true,
    getConfiguration: () => ({ get: () => true }),
    onDidChangeTextDocument: (run: (event: unknown) => void) => edits.push(run),
    onDidSaveTextDocument: idle,
    onDidCloseTextDocument: idle,
    onDidChangeConfiguration: idle,
  });
  const remote = {
    client: {
      result: { capabilities: ["editor.validate"] },
      async request(_: string, { config }: { config: { mode?: string } }) {
        asked++;
        if (fails) throw new Error("Connection lost");
        const issue = {
          path: ["mode"],
          message: "Invalid mode",
          code: "invalid_config",
          severity: "error",
        };
        const issues =
          config.mode === "wrong"
            ? [issue]
            : config.mode === "number"
              ? [
                  {
                    ...issue,
                    path: ["triggers", 0, "to"],
                    message: "expected str",
                  },
                ]
              : [];
        return { issues, truncated: false };
      },
    },
  } as unknown as Remote;
  const checks = registerFileValidation(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () =>
      linked
        ? {
            current: () => true,
            sections: documentSections(doc, "automation"),
            mistakes: () => mistakes,
          }
        : undefined,
  );

  return {
    checks,
    lines: () => shown.map(({ range }) => range.start.line),
    unlink: () => (linked = false),
    asked: () => asked,
    fail: () => (fails = true),
    mistake: (line: number) => {
      const start = text.split("\n").slice(0, line).join("\n").length + 1;
      mistakes = [{ start, end: start + 1 }];
    },
    async edit(from: string, to: string) {
      const at = text.indexOf(from);
      const range = {
        start: positionAt(at),
        end: positionAt(at + from.length),
      };
      text = text.slice(0, at) + to + text.slice(at + from.length);
      doc.version++;
      const change = {
        range,
        rangeOffset: at,
        rangeLength: from.length,
        text: to,
      };
      for (const run of edits) run({ document: doc, contentChanges: [change] });
      t.mock.timers.tick(1000);
      await tick();
    },
  };
}

test("checking one automation keeps the findings in the others", async (t) => {
  const h = setup(t);
  await h.edit("Hall", "Hallway");
  await h.edit("Kitchen", "Cellar");
  assert.deepEqual(h.lines(), [3, 7]);
  await h.edit("wrong", "single");
  assert.deepEqual(h.lines(), [7]);
});

test("an unfinished line keeps what is known about the other lines", async (t) => {
  const h = setup(t);
  await h.edit("Kitchen", "Cellar");
  await h.edit("Hall", "[");
  assert.deepEqual(h.lines(), [7]);
});

test("an automation that cannot be checked keeps the findings in the others", async (t) => {
  const h = setup(t);
  await h.edit("Hall", "Hallway");
  await h.edit("Kitchen", "Cellar");
  assert.deepEqual(h.lines(), [3, 7]);
  // What is in there is not sent.
  await h.edit("Cellar", "!secret cellar");
  assert.equal(h.asked(), 2);
  assert.deepEqual(h.lines(), [3]);
});

test("a check that fails keeps the findings in the other automations", async (t) => {
  const h = setup(t);
  await h.edit("Hall", "Hallway");
  await h.edit("Kitchen", "Cellar");
  h.fail();
  await h.edit("Cellar", "Kitchen");
  assert.deepEqual(h.lines(), [3]);
});

test("a file that is no longer linked has no findings", async (t) => {
  const h = setup(t);
  await h.edit("Hall", "Hallway");
  await h.checks.refresh();
  assert.deepEqual(h.lines(), [3]);
  h.unlink();
  await h.checks.refresh();
  assert.deepEqual(h.lines(), []);
});

test("a number where text is needed has one message, and that one has a fix", async (t) => {
  const h = setup(t);
  await h.edit(
    "triggers: []\n  actions: []\n  mode: wrong",
    "triggers:\n    - trigger: state\n      to: 5\n  actions: []\n  mode: number",
  );
  assert.deepEqual(h.lines(), []);
  await h.edit("to: 5", 'to: "5"');
  assert.equal(h.lines().length, 1);
});

test("Home Assistant is not asked about an automation with a mistake in its YAML", async (t) => {
  const h = setup(t);
  h.mistake(2);
  await h.edit("Hall", "Hallway");
  assert.equal(h.asked(), 0);
  assert.deepEqual(h.lines(), []);
  await h.edit("Kitchen", "Cellar");
  assert.equal(h.asked(), 1);
  assert.deepEqual(h.lines(), [7]);
});
