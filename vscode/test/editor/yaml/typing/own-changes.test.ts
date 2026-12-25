import assert from "node:assert/strict";
import test from "node:test";

import type { ResolveSource } from "../../../../src/editor/completion/source.ts";
import {
  loadTyping,
  memento,
  openEditor,
  said,
  settings,
} from "../typing-editor.ts";

const { finishesLines } = await loadTyping(
  () => import("../../../../src/editor/yaml/line-end/typing.ts"),
);
const { registerDashes, startsLines } = await loadTyping(
  () => import("../../../../src/editor/yaml/new-line/enter-typing.ts"),
);
const { registerNewLines } = await loadTyping(
  () => import("../../../../src/editor/yaml/new-line/typing.ts"),
);
const { closesBlocks } = await loadTyping(
  () => import("../../../../src/editor/templates/writing/closing-typing.ts"),
);
const { registerAfterEnter } = await loadTyping(
  () => import("../../../../src/editor/yaml/typing/after-enter.ts"),
);
const { ownChanges } = await loadTyping(
  () => import("../../../../src/editor/yaml/typing/own-changes.ts"),
);

const resolve: ResolveSource = async (doc) => ({
  text: doc.getText(),
  start: 0,
  kind: "automation",
  current: () => true,
});

// An editor with all the help while typing, like the extension sets it up.
function open(text: string, state = memento()) {
  let own!: ReturnType<typeof ownChanges>;
  const editor = openEditor(text, () => {
    own = ownChanges(state);
    const recognized = async () => true;
    registerNewLines(recognized, own);
    registerAfterEnter(own, [
      startsLines(recognized, own),
      finishesLines(resolve, own).help,
      closesBlocks(resolve, own),
    ]);
    registerDashes(recognized, own);
  });

  return {
    ...editor,
    own,
    // Type at the end of this text, or of everything there is.
    async type(value: string, behind = editor.text()) {
      const at = editor.text().indexOf(behind) + behind.length;
      await editor.typed(value, at, true);
      return editor.text();
    },
    async undone() {
      await editor.undo();
      return editor.text();
    },
  };
}

const state = "triggers:\n  - trigger: state\n    ";

for (const [what, before, key, after] of [
  ["quotes", state + "to: on", "\n    ", state + 'to: "on"\n    '],
  ["a duration", state + "for: 5m", "\n    ", state + 'for: "00:05:00"\n    '],
  ["a template", "a: {", "{", "a: >\n  {{"],
  ["a text", "a: ", "|", "a: |\n  "],
  ["a list", "to: ", "-", "to:\n  -"],
  ["a comma", "to: home", ",", "to:\n  - home\n  - "],
  ["the next item", "a:\n  - b", "\n  ", "a:\n  - b\n  - "],
  ["the end of a list", "a:\n  - b\n  - ", "\n  ", "a:\n  - b\n"],
  [
    "a dash",
    "actions:\n  - action: a.b\n    ",
    "-",
    "actions:\n  - action: a.b\n  -",
  ],
  [
    "a closing tag",
    "x: >\n  {% if a %}",
    "\n  ",
    "x: >\n  {% if a %}\n    ¦\n  {% endif %}",
  ],
])
  test(`one undo gives back what somebody typed: ${what}`, async () => {
    const h = open(before);
    assert.equal(await h.type(key), after);
    assert.equal(await h.undone(), before + key);
  });

test("everything one Enter changes goes away in one undo", async () => {
  settings.set("spook.typing.addFloat", true);
  try {
    const list = state + "to:\n      - on";
    const item = open(list);
    assert.equal(
      await item.type("\n      "),
      state + 'to:\n      - "on"\n      - ',
    );
    assert.equal(await item.undone(), list + "\n      ");

    const template = "x: >\n  {% if states('sensor.a') < 5 %}";
    const block = open(template);
    assert.equal(
      await block.type("\n  "),
      "x: >\n  {% if states('sensor.a') | float < 5 %}\n    ¦\n  {% endif %}",
    );
    assert.equal(await block.undone(), template + "\n  ");
  } finally {
    settings.clear();
  }
});

test("the indentation of a new line goes away together with its Enter", async () => {
  const h = open("message: |");
  assert.equal(await h.type("\n"), "message: |\n  ");
  assert.equal(await h.undone(), "message: |");
  assert.deepEqual(said, []);
});

test("Spook leaves an undone spot alone until somebody edits it", async () => {
  const line = state + "to: on";
  const h = open(line);
  await h.type("\n    ");
  await h.undone();

  // Enter, a line above it and typing elsewhere do not touch the value.
  await h.type("\n    ", line);
  h.replace(0, 0, "# Hall\n");
  await h.type("\n    ", "to: on");
  assert.match(h.text(), /to: on\n/);

  // Another value is another chance to help.
  const at = h.text().indexOf("to: on") + 4;
  h.replace(at, at + 2, "off");
  await h.type("\n    ", "to: off");
  assert.match(h.text(), /to: "off"\n/);
});

test("finishing the next item leaves the undone one above it alone", async () => {
  const list = state + "to:\n      - on";
  const h = open(list);
  await h.type("\n      ");
  await h.undone();
  await h.type("- off");
  await h.type("\n      ");
  assert.equal(h.text(), list + '\n      - "off"\n      - ');
});

test("a dash and a comma that were undone stay on their line", async () => {
  const dash = open("to: ");
  await dash.type("-");
  await dash.undone();
  assert.equal(await dash.type(" "), "to: - ");

  const comma = open("to: home");
  await comma.type(",");
  await comma.undone();
  assert.equal(await comma.type(" "), "to: home, ");
});

test("a key Spook swallows after moving a text comes back with one undo", async () => {
  const text = open("a: ");
  await text.type("|");
  assert.equal(await text.type("\n  "), "a: |\n  ");
  assert.equal(await text.undone(), "a: |\n  \n  ");

  const sign = open("a: ");
  await sign.type("|");
  assert.equal(await sign.type("-"), "a: |-\n  ");
  assert.equal(await sign.undone(), "a: |\n  -");

  const comma = open("to: home");
  await comma.type(",");
  assert.equal(await comma.type(" "), "to:\n  - home\n  - ");
  assert.equal(await comma.undone(), "to:\n  - home\n  -  ");
});

test("redo brings the change back, and undoing it again leaves the spot alone", async () => {
  const line = state + "to: on";
  const h = open(line);
  await h.type("\n    ");
  await h.undone();
  const at = line.length - 2;
  h.replace(at, at + 2, '"on"');
  await h.undone();
  await h.type("\n    ", line);
  assert.ok(h.text().startsWith(line + "\n"));
});

test("each kind of help explains itself once, in one window", async () => {
  const known = memento();
  const quotes = "Spook added quotes. States are text.";
  const first = open(state + "to: on", known);
  await first.type("\n    ");
  assert.deepEqual(said, [quotes]);
  await first.type("from: off");
  await first.type("\n    ");
  assert.deepEqual(said, [quotes]);
  await first.type("for: 5m");
  await first.type("\n    ");
  assert.equal(said.length, 2);

  // Another window, or the next day.
  const second = open(state + "to: on", known);
  await second.type("\n    ");
  assert.deepEqual(said, []);
});

test("two kinds of help in one Enter explain themselves one at a time", async () => {
  const h = open(state + "to:\n      - on");
  await h.type("\n      ");
  assert.equal(said.length, 1);
  await h.type("off");
  await h.type("\n      ");
  assert.equal(said.length, 2);
  assert.equal(new Set(said).size, 2);
});

test("a paste explains itself when it happened, and is plain after an undo", async () => {
  const h = open("actions:\n  ");
  const doc = h.document as unknown as Parameters<typeof h.own.offerPaste>[0];
  const edit = { start: 9, end: 11, text: "  - action: a.b" };

  // Somebody chose the plain text after all.
  h.own.offerPaste(doc, edit);
  h.replace(11, 11, "- action: a.b");
  assert.deepEqual(said, []);
  await h.undo();

  h.own.offerPaste(doc, edit);
  h.replace(edit.start, edit.end, edit.text);
  assert.deepEqual(said, ["Spook fitted the pasted YAML in here."]);
  assert.equal(h.own.undone(doc, edit), false);
  await h.undo();
  assert.equal(h.own.undone(doc, edit), true);
});
