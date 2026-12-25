import assert from "node:assert/strict";
import test from "node:test";

import { nextLine } from "../../../../src/editor/yaml/new-line/enter.ts";
import {
  loadTyping,
  memento,
  openEditor,
  type Options as EditorOptions,
  settings,
} from "../typing-editor.ts";

const { registerDashes, startsLines } = await loadTyping(
  () => import("../../../../src/editor/yaml/new-line/enter-typing.ts"),
);
const { registerAfterEnter } = await loadTyping(
  () => import("../../../../src/editor/yaml/typing/after-enter.ts"),
);
const { ownChanges } = await loadTyping(
  () => import("../../../../src/editor/yaml/typing/own-changes.ts"),
);

function registerEnter(recognized: () => Promise<boolean>) {
  const own = ownChanges(memento());
  registerAfterEnter(own, [startsLines(recognized, own)]);
  registerDashes(recognized, own);
}

type Options = EditorOptions & { recognized?: boolean };

// Press Enter at ¦, where VS Code keeps the indentation of that line.
async function enter(marked: string, options: Options = {}) {
  const { recognized = true } = options;
  const at = marked.indexOf("¦");
  const editor = openEditor(
    marked.replace("¦", ""),
    () => registerEnter(async () => recognized),
    options,
  );
  const line = marked.slice(marked.lastIndexOf("\n", at) + 1, at);
  await editor.typed("\n" + /^ */.exec(line)![0], at, true);
  return editor.text();
}

for (const [line, added] of [
  ["message: |", 2],
  ["message: >", 2],
  ["message: >-", 2],
  ["message: |+ # As is", 2],
  ["message: | ", 2],
  ["message: !secret |", 2],
  ['"a key": |', 2],
  ["  message: |", 4],
  ["- |", 2],
  // Below the key, not below the dash.
  ["- alias: |", 4],
  ["- - alias: >", 6],
  ["message: |4", 4],
  ["  message: >1-", 3],
] as const)
  test("the text starts below " + line, async () => {
    const list = line.startsWith("  ") ? "a:\n" : "";
    assert.equal(
      await enter(list + line + "¦\n"),
      list + line + "\n" + " ".repeat(added) + "\n",
    );
  });

test("text that is there already decides the indentation", async () => {
  assert.equal(await enter("a: |¦\n    b\n"), "a: |\n    \n    b\n");
  assert.equal(await enter("a: |¦\n\n    b\n"), "a: |\n    \n\n    b\n");
  assert.equal(await enter("a: |¦\nb: 1\n"), "a: |\n  \nb: 1\n");
});

test("a line that only looks like the start of a text stays", async () => {
  for (const marked of [
    "a: |\n  note: >¦\n",
    'a: "|¦\n',
    "# a: |¦\n",
    "a: {{ b |¦\n",
  ]) {
    const line = marked.split("¦")[0].split("\n").at(-1)!;
    const kept = "\n" + /^ */.exec(line)![0];
    assert.equal(await enter(marked), marked.replace("¦", kept), marked);
  }
});

test("typing on while Spook looks is fine", async () => {
  const refuse = (text: string) => text.replace("|\n", "|\nhi");
  assert.equal(await enter("a: |¦", { refuse }), "a: |\n  hi");
});

test("a key someone moved back in the meantime stays there", async () => {
  // VS Code indents behind a colon. Behind a dash, Spook goes further.
  for (const [line, given, typed] of [
    ["  delay:", 2, "motion: x"],
    ["- if:", 2, "then: []"],
  ] as const) {
    const start = "input:\n" + line;
    const editor = openEditor(start, () => registerEnter(async () => true), {
      refuse: (text) => text.replace(/ *$/, typed),
    });
    await editor.typed("\n" + " ".repeat(given), start.length, true);
    assert.equal(editor.text(), start + "\n" + typed);
  }
});

test("also when it is as far as VS Code had it", async () => {
  const start = "input:\n  delay: ";
  const editor = openEditor(start, () => registerEnter(async () => true));
  const enter = editor.typed("\n  ", start.length, true);
  // The spaces are replaced by the same ones, with a key behind them.
  const line = start.length + 1;
  editor.replace(line, line + 2, "  motion: x");
  await enter;
  assert.equal(editor.text(), start + "\n  motion: x");
});

test("not for undo, several cursors, other files or indenting by hand", async () => {
  for (const options of [{ reason: 1 }, { cursors: 2 }, { recognized: false }])
    assert.equal(await enter("a: |¦", options), "a: |\n");
  settings.set("editor.autoIndent", "none");
  assert.equal(await enter("a: |¦"), "a: |\n");
  settings.delete("editor.autoIndent");
});

test("a file that was reverted stays as it was saved", async () => {
  const saved = true;
  assert.equal(await enter("a:\n  - b¦", { saved }), "a:\n  - b\n  ");
  assert.equal(await enter("a: |¦", { saved }), "a: |\n");
});

test("the first Enter in a saved file counts as typing", async () => {
  // VS Code reports the unsaved change right after the Enter itself.
  const editor = openEditor("a: |", () => registerEnter(async () => true), {
    saved: true,
  });
  const typed = editor.typed("\n", 4, true);
  editor.document.isDirty = true;
  await typed;
  assert.equal(editor.text(), "a: |\n  ");
});

for (const [before, after] of [
  // Below the key of a row, where VS Code stops below its dash.
  ["- action: light.turn_on¦\n", "- action: light.turn_on\n  \n"],
  ["- if:¦\n", "- if:\n    \n"],
  ["- repeat:¦\n    count: 2\n", "- repeat:\n    \n    count: 2\n"],
  ["- target: {}¦\n", "- target: {}\n  \n"],
  ["a:¦\n", "a:\n  \n"],
  ["a: # Why¦\n", "a: # Why\n  \n"],
  ["a:¦\n    b: 1\n", "a:\n    \n    b: 1\n"],
  ["a:¦\n- b\n", "a:\n\n- b\n"],
  ["a: 1¦\n", "a: 1\n\n"],
  ["a:\n  b: 1¦\n", "a:\n  b: 1\n  \n"],
  // Not finished yet, or not YAML at all.
  ['- a: "b¦\n  c"\n', '- a: "b\n\n  c"\n'],
  ["- a: [b,¦\n  c]\n", "- a: [b,\n\n  c]\n"],
  ["a: |\n  - b: c¦\n", "a: |\n  - b: c\n  \n"],
] as const)
  test("Enter goes on below " + JSON.stringify(before), async () => {
    assert.equal(await enter(before), after);
  });

test("a list goes on with the next item, until one stays empty", async () => {
  const list = "a:\n  b:\n    - c.d¦\n  e: 1\n";
  const more = list.replace("¦", "\n    - ");
  assert.equal(await enter(list), more);
  assert.equal(
    await enter("a:\n  b:\n    - c.d\n    - ¦\n  e: 1\n"),
    "a:\n  b:\n    - c.d\n  \n  e: 1\n",
  );
  // The first item is not there yet.
  assert.equal(await enter("a:\n  - ¦\n"), "a:\n  - \n  \n");

  settings.set("spook.typing.newLines", false);
  assert.equal(await enter(list), list.replace("¦", "\n    "));
  settings.delete("spook.typing.newLines");
});

// Type a dash at ¦.
async function dash(marked: string, options: EditorOptions = {}) {
  const at = marked.indexOf("¦");
  const editor = openEditor(
    marked.replace("¦", ""),
    () => registerEnter(async () => true),
    options,
  );
  await editor.typed("-", at, true);
  return editor.text();
}

test("a dash behind the last key of a row starts the next row", async () => {
  const row = "actions:\n  - action: a.b\n";
  assert.equal(await dash(row + "    ¦\n"), row + "  -\n");
  const deep = row + "    data:\n      c: 1\n";
  assert.equal(await dash(deep + "      ¦\n"), deep + "  -\n");
  const nested = "actions:\n  - if:\n      - condition: a\n        id: b\n";
  assert.equal(await dash(nested + "        ¦\n"), nested + "      -\n");
});

test("a dash still moves when the row and its Enter are there already", async () => {
  const row = "actions:\n  - action: a.b\n";
  const typed = (enters: string) => ({
    refuse: (text: string) =>
      text.replace("    -\n", "    - delay: 1\n" + enters),
  });
  assert.equal(
    await dash(row + "    ¦\n", typed("      \n")),
    row + "  - delay: 1\n      \n",
  );
  // Further away, someone is busy with something else.
  assert.equal(
    await dash(row + "    ¦\n", typed("      \n\n")),
    row + "    - delay: 1\n      \n\n",
  );
});

test("a dash that is right where it is stays", async () => {
  for (const marked of [
    "- a:\n    ¦\n",
    "- a:\n  ¦\n",
    "a:\n  - b\n  ¦\n",
    "a: |\n  b\n  ¦\n",
    "a:\n  b: 1\n  ¦\n",
  ])
    assert.equal(await dash(marked), marked.replace("¦", "-"), marked);
});

test("a colon without a space behind it does not move the line below", () => {
  assert.equal(nextLine("a:# b\nc: !secret d\n  e:\n    f: 1\n", 0), undefined);
});
