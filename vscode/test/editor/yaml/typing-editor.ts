// A document and editor that change like VS Code's do, for code that reacts to
// typing. Import what is tested after this, as this gives it a VS Code.
import assert from "node:assert/strict";

import { linedDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { SnippetString } from "../../vscode.ts";

export const executed: string[] = [];
export const said: string[] = [];
export const settings = new Map<string, unknown>();
type Listener = (event: object) => unknown;
const listeners: Listener[] = [];

const vscode = fakeVscode({
  window: { setStatusBarMessage: (text) => said.push(text) },
  commands: { executeCommand: async (id) => void executed.push(id) },
  workspace: {
    onDidChangeTextDocument(listener) {
      listeners.push(listener);
      return { dispose() {} };
    },
    getConfiguration: (section) => ({
      get: (key: string, fallback: unknown) =>
        settings.get(section + "." + key) ?? fallback,
    }),
  },
  // The cursor is a character here, to see in the text where it ends up.
  SnippetString: class extends SnippetString {
    override appendTabstop() {
      return this.appendText("¦");
    }
  },
});

export type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
export type Options = {
  reason?: number;
  cursors?: number;
  // The text is the same as in the file, like after a revert.
  saved?: boolean;
  // Refuse the first edit, because this was typed in the meantime.
  refuse?: (text: string) => string;
};

export function openEditor(
  initial: string,
  register: () => unknown,
  { reason, cursors = 1, saved = false, refuse }: Options = {},
) {
  let text = initial;
  // The text before each step of undo, and whether the last one can grow.
  const steps: string[] = [];
  let open = false;
  function step(before: string, { stopBefore = false, stopAfter = false }) {
    if (!open || stopBefore) steps.push(before);
    open = !stopAfter;
  }
  type Stops = { undoStopBefore?: boolean; undoStopAfter?: boolean };
  const stops = ({ undoStopBefore, undoStopAfter }: Stops = {}) => ({
    stopBefore: undoStopBefore ?? true,
    stopAfter: undoStopAfter ?? true,
  });
  const report = (event: object) =>
    Promise.all(listeners.map((listener) => listener({ document, ...event })));
  const document = linedDocument(() => text, {
    uri: { path: "/config/scripts.yaml" },
    isDirty: !saved,
  });
  const { positionAt, offsetAt } = document;
  // What VS Code reports about a change, in terms of the text before it.
  function reported(range: Range, value: string) {
    const rangeOffset = offsetAt(range.start);
    const rangeLength = offsetAt(range.end) - rangeOffset;
    return { text: value, range, rangeOffset, rangeLength };
  }
  function replace({ start, end }: Range, value: string) {
    text = text.slice(0, offsetAt(start)) + value + text.slice(offsetAt(end));
    document.version++;
  }
  function refused() {
    if (!refuse) return false;
    const lines = text.split("\n").length;
    text = refuse(text);
    // The cursor goes along with every Enter in what was typed.
    selection.active = selection.active.translate(
      text.split("\n").length - lines,
      0,
    );
    document.version++;
    refuse = undefined;
    return true;
  }
  const selection = { active: positionAt(0) };
  vscode.window.activeTextEditor = {
    document,
    selection,
    selections: Array(cursors).fill(selection),
    async edit(change: (edit: object) => void, options?: Stops) {
      // It never happens before everyone heard about the edit it answers.
      await Promise.resolve();
      if (refused()) return false;
      const before = text;
      // Every range refers to the text before the edit.
      const edits: [Range, string][] = [];
      change({
        replace: (range: Range, value: string) => edits.push([range, value]),
        insert: (at: Position, value: string) =>
          edits.push([{ start: at, end: at }, value]),
        delete: (range: Range) => edits.push([range, ""]),
      });
      edits.sort(([a], [b]) => offsetAt(b.start) - offsetAt(a.start));
      const contentChanges = edits.map((edit) => reported(...edit));
      for (const [range, value] of edits) replace(range, value);
      if (edits.length) step(before, stops(options));
      void report({ contentChanges });
      return true;
    },
    // The text shows where the cursor ends up with ¦.
    async insertSnippet(
      { value }: { value: string },
      range: Range,
      options?: Stops,
    ) {
      if (refused()) return false;
      const contentChanges = [reported(range, value)];
      const before = text;
      replace(range, value);
      step(before, stops(options));
      void report({ contentChanges });
      return true;
    },
  };
  listeners.length = 0;
  executed.length = said.length = 0;
  register();

  return {
    document,
    text: () => text,
    // Change something else while the code under test is still looking.
    replace(from: number, to: number, value: string) {
      const range = new vscode.Range(positionAt(from), positionAt(to));
      const contentChanges = [reported(range, value)];
      const before = text;
      replace(range, value);
      step(before, {});
      void report({ contentChanges });
    },
    async undo() {
      const before = text;
      const after = steps.pop();
      assert.ok(after !== undefined, "There is nothing to undo");
      open = false;

      // VS Code reports only the part that differs.
      let start = 0;
      while (start < after.length && before[start] === after[start]) start++;
      let same = 0;
      while (
        same < Math.min(before.length, after.length) - start &&
        before.at(-1 - same) === after.at(-1 - same)
      )
        same++;
      const range = new vscode.Range(
        positionAt(start),
        positionAt(before.length - same),
      );
      const value = after.slice(start, after.length - same);
      const contentChanges = [reported(range, value)];
      replace(range, value);
      await report({ contentChanges, reason: 1 });
    },
    // Report what was typed at this offset. It is in the text already, unless
    // insert puts it there first.
    async typed(value: string, offset: number, insert = false) {
      const start = positionAt(offset);
      const contentChanges = [reported(new vscode.Range(start, start), value)];
      if (insert) replace({ start, end: start }, value);
      const lines = value.split("\n");
      const before = text.slice(0, offset) + text.slice(offset + value.length);
      step(before, { stopBefore: lines.length > 1 });
      selection.active = new vscode.Position(
        start.line + lines.length - 1,
        lines.length > 1 ? lines.at(-1)!.length : start.character,
      );
      await report({ reason, contentChanges });
    },
  };
}
