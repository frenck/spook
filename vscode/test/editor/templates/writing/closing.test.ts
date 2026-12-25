import assert from "node:assert/strict";
import test from "node:test";

import type { ResolveSource } from "../../../../src/editor/completion/source.ts";
import {
  loadTyping,
  memento,
  openEditor,
  type Options,
  settings,
} from "../../yaml/typing-editor.ts";

const { closesBlocks } = await loadTyping(
  () => import("../../../../src/editor/templates/writing/closing-typing.ts"),
);
const { registerAfterEnter } = await loadTyping(
  () => import("../../../../src/editor/yaml/typing/after-enter.ts"),
);
const { ownChanges } = await loadTyping(
  () => import("../../../../src/editor/yaml/typing/own-changes.ts"),
);

function register(resolve: ResolveSource) {
  const own = ownChanges(memento());
  registerAfterEnter(own, [closesBlocks(resolve, own)]);
}

const resolve: ResolveSource = async (doc) => ({
  text: doc.getText(),
  start: 0,
  kind: "automation",
  current: () => true,
});

// ¦ marks where Enter is pressed, and afterwards where the cursor is.
async function enter(marked: string, options: Options = {}) {
  const at = marked.indexOf("¦");
  const line = marked.slice(marked.lastIndexOf("\n", at) + 1, at);
  const typed = "\n" + /^ */.exec(line)![0];
  const editor = openEditor(
    marked.replace("¦", typed),
    () => register(resolve),
    options,
  );
  await editor.typed(typed, at);
  return editor.text();
}

test("Enter behind the start of a block closes it", async () => {
  assert.equal(
    await enter("x: >\n  {% if a > 1 %}¦\n"),
    "x: >\n  {% if a > 1 %}\n    ¦\n  {% endif %}\n",
  );
  assert.equal(
    await enter("x: >\n  {%- for a in b -%}¦\n"),
    "x: >\n  {%- for a in b -%}\n    ¦\n  {%- endfor -%}\n",
  );
});

test("raw text and a quote behind a backslash do not stop it", async () => {
  assert.equal(
    await enter("x: >\n  {% raw %}{% if b %}{% endraw %}\n  {% if a %}¦\n"),
    "x: >\n  {% raw %}{% if b %}{% endraw %}\n  {% if a %}\n    ¦\n  {% endif %}\n",
  );
  const quote = String.raw`x: >\n  {% if a == 'it\'s' %}`.replace("\\n", "\n");
  assert.equal(await enter(quote + "¦\n"), quote + "\n    ¦\n  {% endif %}\n");
});

test("a block that is closed already is left alone", async () => {
  for (const text of [
    "x: >\n  {% if a %}¦\n  {% endif %}\n",
    "x: >\n  {% if a %}¦\n    {% for b in c %}{% endfor %}\n  {% endif %}\n",
    "x: >\n  {% set a = 1 %}¦\n",
    "x: >\n  {% else %}¦\n",
    "x: >\n  {% if a %}{% for b in c %}¦\n",
    "x: >\n  {% if a %}{% endif %}{% for b in c %}¦\n",
    "x: |\n  {% raw %}\n  {% if a %}¦\n  {% endraw %}\n",
  ])
    assert.ok(!(await enter(text)).includes("¦"), text);
});

test("one block that is still open on a line is closed", async () => {
  assert.equal(
    await enter("x: >\n  {% if a %}{% for b in c %}{% endfor %}¦\n"),
    "x: >\n  {% if a %}{% for b in c %}{% endfor %}\n    ¦\n  {% endif %}\n",
  );
});

test("a new block inside another one gets its own closing tag", async () => {
  const same = "x: >\n  {% if a %}\n    {% if b %}¦\n  {% endif %}\n";
  assert.match(await enter(same), /\n {6}¦\n {4}{% endif %}\n {2}{% endif %}/);
  const other = "x: >\n  {% if a %}\n    {% for b in c %}¦\n  {% endif %}\n";
  assert.match(await enter(other), /\n {6}¦\n {4}{% endfor %}\n {2}{% endif/);
});

test("what was typed meanwhile ends up inside the block", async () => {
  const refuse = (text: string) => text.replace("%}\n  \n", "%}\n  yes\n");
  assert.equal(
    await enter("x: >\n  {% if a %}¦\n", { refuse }),
    "x: >\n  {% if a %}\n    yes¦\n  {% endif %}\n",
  );
});

test("the setting, Undo and a reverted file keep blocks open", async () => {
  const text = "x: >\n  {% if a %}¦\n";
  assert.ok(!(await enter(text, { reason: 1 })).includes("endif"));
  assert.ok(!(await enter(text, { saved: true })).includes("endif"));
  settings.set("spook.typing.newLines", false);
  assert.ok(!(await enter(text)).includes("endif"));
  settings.clear();
});

test("a macro file closes its blocks too, also in the first column", async () => {
  const editor = openEditor("{% macro a(b) %}\n\n{{ a }}", () =>
    register(async (doc) => ({
      text: doc.getText(),
      start: 0,
      jinja: true,
      current: () => true,
    })),
  );
  await editor.typed("\n", 16);
  assert.equal(editor.text(), "{% macro a(b) %}\n  ¦\n{% endmacro %}\n{{ a }}");
});
