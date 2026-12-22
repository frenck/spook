import assert from "node:assert/strict";
import test from "node:test";
import {
  executed,
  loadTyping,
  openEditor,
  settings,
  type Options as EditorOptions,
} from "../typing-editor.ts";

const { registerNewLines } = await loadTyping(
  () => import("../../../../src/editor/yaml/new-line/typing.ts"),
);

type Options = EditorOptions & { typed?: string; recognized?: boolean };

// The document right after typing, where ¦ marks the last typed character.
async function type(marked: string, options: Options = {}) {
  const { typed = "{}", recognized = true } = options;
  const editor = openEditor(
    marked.replaceAll("¦", ""),
    () => registerNewLines(async () => recognized),
    options,
  );
  await editor.typed(typed, marked.indexOf("¦"));
  return editor.text();
}

const moved = "a: >\n  {{}}";

test("opening a template moves it and suggests functions again", async () => {
  assert.equal(await type("a: {¦{}}"), moved);
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
});

test("it also works without closing brackets, and for blocks", async () => {
  assert.equal(await type("a: {¦{", { typed: "{" }), "a: >\n  {{");
  assert.equal(await type("a: {¦%}", { typed: "%" }), "a: >\n  {%}");
});

test("typing on before the edit lands does not lose the move", async () => {
  const refuse = (text: string) => text.replace("{{}}", "{{ st}}");
  assert.equal(await type("a: {¦{}}", { refuse }), "a: >\n  {{ st}}");
});

test("the setting turns it off", async () => {
  settings.set("spook.templates.startOnNewLine", false);
  try {
    assert.equal(await type("a: {¦{}}"), "a: {{}}");
  } finally {
    settings.clear();
  }
});

test("suggestions stay closed for someone who turned them off", async () => {
  settings.set("editor.suggestOnTriggerCharacters", false);
  try {
    assert.equal(await type("a: {¦{}}"), moved);
    assert.deepEqual(executed, []);
  } finally {
    settings.clear();
  }
});

for (const [name, marked, options] of [
  ["undo", "a: {¦{}}", { reason: 1 }],
  ["redo", "a: {¦{}}", { reason: 2 }],
  ["other files", "a: {¦{}}", { recognized: false }],
  ["several cursors", "a: {¦{}}", { cursors: 2 }],
  ["pasted text", "a: ¦{{ now() }}", { typed: "{{ now() }}" }],
  ["a value behind it", "a: {¦{states('a.b')", { typed: "{" }],
] as [string, string, Options][])
  test("the document stays as it is: " + name, async () => {
    assert.equal(await type(marked, options), marked.replaceAll("¦", ""));
  });

test("a dash behind a list key moves, and leaves suggestions to the space", async () => {
  assert.equal(await type("to: ¦-", { typed: "-" }), "to:\n  -");
  assert.deepEqual(executed, []);
});

test("the space makes a list behind any key, with suggestions", async () => {
  assert.equal(await type("message: ¦-", { typed: "-" }), "message: -");
  assert.equal(await type("message: -¦ ", { typed: " " }), "message:\n  - ");
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
});

test("a space typed before the edit lands moves along", async () => {
  const refuse = (text: string) => text + " ";
  assert.equal(await type("to: ¦-", { typed: "-", refuse }), "to:\n  - ");
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
});

test("lists and templates have their own setting", async () => {
  settings.set("spook.yaml.startListOnNewLine", false);
  try {
    assert.equal(await type("to: ¦-", { typed: "-" }), "to: -");
    assert.equal(await type("a: {¦{}}"), moved);
  } finally {
    settings.clear();
  }
});

test("a comma behind a value makes it a list, with suggestions", async () => {
  assert.equal(
    await type("entity_id: light.one¦,", { typed: "," }),
    "entity_id:\n  - light.one\n  - ",
  );
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
  assert.equal(
    await type("to:\n  - home¦,", { typed: "," }),
    "to:\n  - home\n  - ",
  );
  assert.equal(await type("message: Hi¦,", { typed: "," }), "message: Hi,");
});

test("the space people type behind a comma is not doubled", async () => {
  const editor = openEditor("to: home,", () =>
    registerNewLines(async () => true),
  );
  await editor.typed(",", 8);
  const list = "to:\n  - home\n  - ";
  assert.equal(editor.text(), list);
  await editor.typed(" ", list.length, true);
  assert.equal(editor.text(), list);
  // Only that first one.
  await editor.typed(" ", list.length, true);
  assert.equal(editor.text(), list + " ");
});

test("the comma has its own setting", async () => {
  settings.set("spook.yaml.startListOnComma", false);
  try {
    assert.equal(await type("to: home¦,", { typed: "," }), "to: home,");
  } finally {
    settings.clear();
  }
});

for (const [marked, result] of [
  ["a: ¦|", "a: |\n  "],
  ["a: ¦>", "a: >\n  "],
  ["- ¦|", "- |\n  "],
  ["- a: ¦|\n  b: 1", "- a: |\n    \n  b: 1"],
])
  test("a text starts on its own line: " + marked, async () => {
    const typed = marked[marked.indexOf("¦") + 1];
    assert.equal(await type(marked, { typed }), result);
  });

for (const marked of [
  "a: ¦|\n  there already",
  "a: b ¦|",
  "a: '¦|'",
  "a: |\n  b: ¦>",
  "a: {{ b ¦|",
])
  test("this is not the start of a text: " + marked, async () => {
    const typed = marked[marked.indexOf("¦") + 1];
    assert.equal(await type(marked, { typed }), marked.replace("¦", ""));
  });

test("what people type behind | still ends up right", async () => {
  const start = async () => {
    const editor = openEditor("a: |", () => registerNewLines(async () => true));
    await editor.typed("|", 3);
    return editor;
  };
  const text = "a: |\n  ";

  const enter = await start();
  await enter.typed("\n  ", text.length, true);
  assert.equal(enter.text(), text);
  // Only that first one.
  await enter.typed("\n  ", text.length, true);
  assert.equal(enter.text(), text + "\n  ");

  const strip = await start();
  await strip.typed("-", text.length, true);
  assert.equal(strip.text(), "a: |-\n  ");
  await strip.typed("\n  ", text.length + 1, true);
  assert.equal(strip.text(), "a: |-\n  ");

  const list = await start();
  await list.typed("-", text.length, true);
  await list.typed(" ", text.length + 1, true);
  assert.equal(list.text(), "a: |\n  - ");
});

test("the text has its own setting, and keeps a sign typed fast", async () => {
  const refuse = (text: string) => text + "-";
  assert.equal(await type("a: ¦|", { typed: "|", refuse }), "a: |-\n  ");
  settings.set("spook.yaml.startTextOnNewLine", false);
  try {
    assert.equal(await type("a: ¦|", { typed: "|" }), "a: |");
  } finally {
    settings.clear();
  }
});
