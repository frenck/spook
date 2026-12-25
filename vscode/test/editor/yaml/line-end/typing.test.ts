import assert from "node:assert/strict";
import test from "node:test";

import type { ResolveSource } from "../../../../src/editor/completion/source.ts";
import {
  loadTyping,
  memento,
  openEditor,
  type Options,
  settings,
} from "../typing-editor.ts";

const { finishesLines } = await loadTyping(
  () => import("../../../../src/editor/yaml/line-end/typing.ts"),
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

function register() {
  const own = ownChanges(memento());
  registerAfterEnter(own, [finishesLines(resolve, own).help]);
}

const row = "triggers:\n  - trigger: state\n    ";
const enter = "\n    ";

async function finish(line: string, options: Options = {}) {
  const editor = openEditor(row + line + enter, register, options);
  await editor.typed(enter, (row + line).length);
  return editor.text().slice(row.length);
}

test("Enter quotes a state and converts a duration", async () => {
  assert.equal(await finish("to: on"), 'to: "on"' + enter);
  assert.equal(await finish("to: [on, off]"), 'to: ["on", "off"]' + enter);
  assert.equal(await finish("for: 5m"), 'for: "00:05:00"' + enter);
});

test("typing on before the edit lands does not lose it", async () => {
  const refuse = (text: string) => text + "id: x";
  assert.equal(
    await finish("to: on", { refuse }),
    'to: "on"' + enter + "id: x",
  );
});

test("undo, redo and several cursors change nothing", async () => {
  for (const options of [{ reason: 1 }, { reason: 2 }, { cursors: 2 }])
    assert.equal(await finish("to: on", options), "to: on" + enter);
});

test("a file that was reverted stays as it was saved", async () => {
  for (const line of ["to: on", "for: 5m"])
    assert.equal(await finish(line, { saved: true }), line + enter);
});

test("splitting a line leaves both halves alone", async () => {
  const text = row + "to: on" + enter + "off";
  const editor = openEditor(text, register);
  await editor.typed(enter, (row + "to: on").length);
  assert.equal(editor.text(), text);
});

test("one setting turns off both, and adding float is off until turned on", async () => {
  const compared = "value_template: \"{{ states('sensor.a') > 5 }}\"";
  try {
    assert.equal(await finish(compared), compared + enter);
    settings.set("spook.typing.fixValues", false);
    assert.equal(await finish("to: on"), "to: on" + enter);
    assert.equal(await finish("for: 5m"), "for: 5m" + enter);
    settings.set("spook.typing.addFloat", true);
    assert.equal(
      await finish(compared),
      compared.replace(" >", " | float >") + enter,
    );
  } finally {
    settings.clear();
  }
});

test("an attribute typed later gives a state its type back", async () => {
  const line = row + "to: 5" + enter;
  const editor = openEditor(line, register);
  await editor.typed(enter, line.length - enter.length);
  assert.equal(editor.text(), row + 'to: "5"' + enter);
  const rest = "attribute: brightness";
  await editor.typed(rest, editor.text().length, true);
  await editor.typed(enter, editor.text().length, true);
  assert.equal(editor.text(), row + "to: 5" + enter + rest + enter);
});

test("quotes that someone typed stay, also when Spook quoted the same value", async () => {
  const first = row + "to: 5" + enter;
  const editor = openEditor(first, register);
  await editor.typed(enter, first.length - enter.length);
  const second = '\n  - trigger: state\n    to: "5"' + enter;
  await editor.typed(second, editor.text().length, true);
  const rest = "attribute: brightness";
  await editor.typed(rest, editor.text().length, true);
  await editor.typed(enter, editor.text().length, true);
  assert.equal(editor.text(), row + 'to: "5"' + enter + second + rest + enter);
});
