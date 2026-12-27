import assert from "node:assert/strict";
import test from "node:test";

import type { TextEditor } from "vscode";

import type { EnterHelp } from "../../../../src/editor/yaml/typing/after-enter.ts";
import { fakeMemento } from "../../../storage.ts";
import { openEditor } from "../typing-editor.ts";

const { window } = await import("vscode");
const { startsLines } =
  await import("../../../../src/editor/yaml/new-line/enter-typing.ts");
const { registerAfterEnter } =
  await import("../../../../src/editor/yaml/typing/after-enter.ts");
const { ownChanges } =
  await import("../../../../src/editor/yaml/typing/own-changes.ts");

test("wait for the cursor and the unsaved text, which VS Code tells later", async () => {
  const line = "- alias: Hall";
  const editor = openEditor(
    line + "\n",
    () => {
      const own = ownChanges(fakeMemento());
      registerAfterEnter(own, [startsLines(async () => true, own)]);
    },
    { saved: true },
  );
  const entered = editor.typed("\n", line.length);

  const { selection } = window.activeTextEditor as TextEditor & {
    selection: { active: object };
  };
  const below = selection.active;
  selection.active = below.translate(-1, 0);
  setTimeout(() => {
    editor.document.isDirty = true;
    setTimeout(() => (selection.active = below), 3);
  }, 3);

  await entered;
  assert.equal(editor.text(), line + "\n  ");
});

// Enter at ⌖, with help that always has something to add at the end.
function waiting(source: string) {
  const at = source.indexOf("⌖");
  const editor = openEditor(
    source.replace("⌖", "\n"),
    () => {
      const own = ownChanges(fakeMemento());
      const helps: EnterHelp = ({ doc }) => {
        return async () => {
          const end = doc.getText().length;
          return { help: "id", edits: [{ start: end, end, text: "!" }] };
        };
      };
      registerAfterEnter(own, [helps]);
    },
    { saved: true },
  );
  const { selection } = window.activeTextEditor as TextEditor & {
    selection: { active: { translate(lines: number, by: number): object } };
  };
  return {
    ...editor,
    selection,
    enter: () => editor.typed("\n", at),
    async saves(entered: Promise<void>) {
      editor.document.isDirty = true;
      await entered;
      return editor.text();
    },
  };
}

test("a line break that somebody else adds is no Enter", async () => {
  const editor = waiting("a: 1⌖\nb: 2\nc: 3");
  const entered = editor.enter();
  // Nobody was typing there: the cursor is further down.
  editor.selection.active = editor.document.positionAt(
    "a: 1\n\nb: 2\nc".length,
  );
  assert.equal(await editor.saves(entered), "a: 1\n\nb: 2\nc: 3");
});

test("an undo during the wait ends it", async () => {
  const editor = waiting("a: 1⌖");
  const entered = editor.enter();
  // Also when it only takes away what came after the Enter.
  const next = editor.typed("\n", 5, true);
  await editor.undo();
  editor.selection.active = editor.selection.active.translate(-1, 0);
  assert.equal(await editor.saves(entered), "a: 1\n");
  await next;
});

test("a line that comes in above during the wait ends it", async () => {
  const editor = waiting("a: 1⌖");
  const entered = editor.enter();
  editor.replace(0, 0, "# mine\n");
  editor.selection.active = editor.selection.active.translate(1, 0);
  assert.equal(await editor.saves(entered), "# mine\na: 1\n");
});

test("typing on during the wait does not", async () => {
  const editor = waiting("a: 1⌖");
  const entered = editor.enter();
  editor.replace(5, 5, "b:\n");
  editor.selection.active = editor.selection.active.translate(1, 0);
  assert.equal(await editor.saves(entered), "a: 1\nb:\n!");
});
