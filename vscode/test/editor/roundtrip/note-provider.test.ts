import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument, Uri } from "vscode";

import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {}, commands = {}, window = {}, workspace = {};
  export class Range {
    constructor(start, end) { this.start = start; this.end = end; }
    intersection(other) {
      return this.start <= other.end && other.start <= this.end
        ? this : undefined;
    }
  }
  export class Disposable { static from() { return { dispose() {} }; } }
  export class Hover {
    constructor(contents, range) { this.contents = contents; this.range = range; }
  }
  export class MarkdownString {
    constructor(value) { this.value = value; }
    appendText(text) { this.value += text; return this; }
    appendMarkdown(text) { this.value += text; return this; }
  }
  export class CodeAction {
    constructor(title, kind) { this.title = title; this.kind = kind; }
  }
  export const CodeActionKind = { QuickFix: "quickfix" };
  export class WorkspaceEdit {
    edits = [];
    replace(uri, range, text) { this.edits.push({ range, text }); }
  }
`);
const { languages, commands, window, workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerNotes } =
  await import("../../../src/editor/roundtrip/note-provider.ts");
const { noteProblems } =
  await import("../../../src/editor/roundtrip/keep-notes.ts");
hooks.deregister();

type Edits = { range: { start: number; end: number }; text: string }[];
type Action = {
  title: string;
  isPreferred: boolean;
  diagnostics: unknown[];
  command: { command: string; arguments: unknown[] };
};

// Positions are plain offsets here, which is all these need.
function open(text: string, kind = "automation") {
  const history: string[] = [];
  const uri = { toString: () => "spook:/hall.yaml" } as Uri;
  const doc = {
    uri,
    version: 1,
    getText: () => text,
    positionAt: (offset: number) => offset,
    lineAt: (line: number) => ({ text: text.split("\n")[line] }),
  };
  workspace.textDocuments = [doc];
  workspace.applyEdit = async ({ edits }: { edits: Edits }) => {
    history.push(text);
    for (const { range, text: written } of [...edits].reverse())
      text = text.slice(0, range.start) + written + text.slice(range.end);
    doc.version++;
    return true;
  };
  const warnings: string[] = [];
  window.showWarningMessage = async (message: string) => {
    warnings.push(message);
  };

  let actions!: {
    provideCodeActions(...args: unknown[]): Action[] | undefined;
  };
  let hover!: {
    provideHover(...args: unknown[]):
      | {
          contents: { value: string; isTrusted: { enabledCommands: string[] } };
          range: { start: number; end: number };
        }
      | undefined;
  };
  languages.registerCodeActionsProvider = (_: unknown, own: typeof actions) => {
    actions = own;
  };
  languages.registerHoverProvider = (_: unknown, own: typeof hover) => {
    hover = own;
  };
  let run!: (...args: unknown[]) => Promise<void>;
  commands.registerCommand = (name: string, own: typeof run) => {
    assert.equal(name, "spook.keepAsNote");
    run = own;
  };
  registerNotes((asked) =>
    asked === uri ? ({ kind } as unknown as Draft) : undefined,
  );

  const at = (needle: string) => text.indexOf(needle) + 1;
  return {
    doc: doc as unknown as TextDocument,
    text: () => text,
    warnings,
    run: (args: unknown[]) => run(...args),
    actions: (needle: string, context: object = { diagnostics: [] }) =>
      actions.provideCodeActions(
        doc,
        new Range(at(needle), at(needle)),
        context,
      ) ?? [],
    hover: (needle: string) => hover.provideHover(doc, at(needle)),
    undo() {
      text = history.pop()!;
      doc.version++;
    },
  };
}

const text = `# The hall
alias: Hall
actions:
  # Only the lamp
  - action: light.turn_on
  # Only the lamp
  - delay: 5
  # entity_id: light.old
  - delay: 6
`;

test("the lightbulb moves one comment, and undo leaves that spot alone", async () => {
  const h = open(text);
  const [action, ...others] = h.actions("# Only");
  assert.equal(others.length, 0);
  assert.equal(action.title, "Keep as Note");
  assert.equal(action.isPreferred, true);
  await h.run(action.command.arguments);
  assert.equal(
    h.text(),
    text.replace(
      "  # Only the lamp\n  - action: light.turn_on\n",
      "  - action: light.turn_on\n    note: Only the lamp\n",
    ),
  );

  h.undo();
  assert.equal(h.text(), text);
  assert.deepEqual(h.actions("# Only"), []);
  assert.equal(h.hover("# Only"), undefined);
  // The same words above another step are another comment.
  assert.deepEqual(
    noteProblems(h.doc, "automation").map(({ leftAlone }) => leftAlone),
    [false, true, false],
  );
});

test("the comment at the top becomes the description", async () => {
  const h = open(text);
  const [action] = h.actions("# The hall");
  assert.equal(action.title, "Keep as Description");
  await h.run(action.command.arguments);
  assert.match(h.text(), /^alias: Hall\ndescription: The hall\n/);
});

test("the lightbulb solves the message on the comment, and no other", () => {
  const h = open(text);
  const at = text.indexOf("# Only");
  const range = new Range(at, at + 15);
  const own = { code: "roundtrip.note", range };
  const [action] = h.actions("# Only", {
    diagnostics: [own, { code: "input.value", range }],
  });
  assert.deepEqual(action.diagnostics, [own]);
  assert.deepEqual(
    h.actions("# Only", {
      diagnostics: [],
      only: { intersects: () => false },
    }),
    [],
  );
});

test("nothing is offered on switched-off YAML, values or other kinds", () => {
  const h = open(text);
  for (const needle of ["# entity_id", "action: light", "delay"]) {
    assert.deepEqual(h.actions(needle), []);
    assert.equal(h.hover(needle), undefined);
  }
  assert.deepEqual(
    open("# The hall\nviews: []\n", "dashboard").actions("#"),
    [],
  );
});

test("the hover offers the same, and trusts nothing but that", async () => {
  const h = open(text);
  const found = h.hover("# Only");
  assert.ok(found);
  const { contents, range } = found;
  assert.equal(h.text().slice(range.start, range.end), "# Only the lamp");
  assert.deepEqual(contents.isTrusted, {
    enabledCommands: ["spook.keepAsNote"],
  });
  const [, args] =
    /\[Keep as Note\]\(command:spook\.keepAsNote\?([^)]+)\)/.exec(
      contents.value,
    )!;
  await h.run(JSON.parse(decodeURIComponent(args)));
  assert.match(h.text(), /note: Only the lamp/);
});

test("an offer from before an edit, or on a closed tab, does nothing", async () => {
  const h = open(text);
  const [action] = h.actions("# Only");
  const [uri, version, start] = action.command.arguments;
  for (const args of [
    [uri, (version as number) - 1, start],
    ["spook:/other.yaml", version, start],
    [uri, version, 3],
    [],
  ])
    await h.run(args);
  assert.equal(h.text(), text);
  assert.deepEqual(h.warnings, []);
});

test("an edit that does not arrive says so, and the offer stays", async () => {
  const h = open(text);
  const [action] = h.actions("# Only");
  workspace.applyEdit = async () => false;
  await h.run(action.command.arguments);
  assert.deepEqual(h.warnings, [
    "Could not move this comment. Nothing changed.",
  ]);
  assert.equal(h.actions("# Only").length, 1);
});
