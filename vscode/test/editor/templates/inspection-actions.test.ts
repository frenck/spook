import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {
    registerCodeActionsProvider(selector,provider) {this.actions=provider.provideCodeActions;}
  };
  export const workspace={isTrusted:true};
  export const CodeActionKind={Refactor:{}}, CodeActionTriggerKind={Automatic:2};
  export class CodeAction {constructor(title,kind){this.title=title;this.kind=kind}}
`);
const { languages, workspace, CodeActionKind } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerInspectionActions } =
  await import("../../../src/editor/templates/inspection-actions.ts");
hooks.deregister();

const text =
  "alias: 🌙\nmessage: 'Hello {{ private }}!'\nother: '{{ second }}'";
const base = 41;
const start = base + text.indexOf("{{");
const end = base + text.indexOf("}}") + 2;
const doc = {
  uri: { path: "/scripts.yaml", toString: () => "file:///scripts.yaml" },
  version: 8,
  offsetAt: Number,
};
const data = {} as HomeData;
const commandId = (item: { command: { command: string } }) =>
  item.command.command;
const source = { text, start: base, data, current: () => true };
const commands = [
  "spook.decodeTemplate",
  "spook.renderTemplate",
  "spook.tryInScratchpad",
  "spook.watchTemplate",
];

test("cursor and valid selections offer template commands with absolute positions only", async () => {
  registerInspectionActions(async () => source);
  for (const range of [
    { start, end: start },
    { start, end },
  ]) {
    const actions = await languages.actions(doc, range, {}, {});
    assert.deepEqual(actions.map(commandId), commands);
    for (const action of actions) {
      assert.equal(action.kind, CodeActionKind.Refactor);
      assert.deepEqual(action.command.arguments, [
        { uri: doc.uri.toString(), version: 8, ...range },
      ]);
    }
    assert.doesNotMatch(JSON.stringify(actions), /private/);
  }
  for (const range of [
    { start: base, end: base },
    { start, end: start + 3 },
    { start, end: base + text.length - 1 },
    { start, end: base + text.length + 1 },
  ])
    assert.equal(await languages.actions(doc, range, {}, {}), undefined);
});

test("offline and untrusted sources can inspect and try locally without render or watch", async () => {
  for (const trusted of [true, false]) {
    workspace.isTrusted = trusted;
    registerInspectionActions(async () => ({
      ...source,
      data: trusted ? undefined : data,
    }));
    const actions = await languages.actions(doc, { start, end }, {}, {});
    assert.deepEqual(actions.map(commandId), [
      "spook.decodeTemplate",
      "spook.tryInScratchpad",
    ]);
  }
  workspace.isTrusted = true;
});

test("decline stale, automatic, cancelled and unrelated requests", async () => {
  const range = { start, end };
  registerInspectionActions(async () =>
    assert.fail("Unexpected source resolution"),
  );
  const actions = (context = {}, token = {}, uri = doc.uri) =>
    languages.actions({ ...doc, uri }, range, context, token);
  assert.equal(await actions({ triggerKind: 2 }), undefined);
  assert.equal(await actions({ only: { contains: () => false } }), undefined);
  assert.equal(await actions({}, { isCancellationRequested: true }), undefined);
  assert.equal(
    await actions({}, {}, { ...doc.uri, path: "/SECRETS.yml" }),
    undefined,
  );
  registerInspectionActions(async () => ({ ...source, current: () => false }));
  assert.equal(await actions(), undefined);
});

test("skip watch for oversized decoded templates and reject tagged values", async () => {
  let source = "value: '{{ " + "x".repeat(4096) + " }}'";
  registerInspectionActions(async () => ({
    text: source,
    start: 0,
    data,
    current: () => true,
  }));
  const cursor = () =>
    languages.actions(
      doc,
      { start: source.indexOf("{"), end: source.indexOf("{") },
      {},
      {},
    );
  assert.deepEqual((await cursor()).map(commandId), commands.slice(0, 3));
  source = "value: !secret '{{ name }}'";
  assert.equal(await cursor(), undefined);
});

test("a whole selected scalar can escape the Jinja delimiters in YAML", async () => {
  const text = String.raw`message: "\u007b\u007b name }}"`;
  registerInspectionActions(async () => ({ ...source, text, data: undefined }));
  const range = { start: base + text.indexOf('"'), end: base + text.length };
  const actions = await languages.actions(doc, range, {}, {});
  assert.deepEqual(actions.map(commandId), [
    "spook.decodeTemplate",
    "spook.tryInScratchpad",
  ]);
  assert.equal(
    await languages.actions(doc, { ...range, end: range.end - 1 }, {}, {}),
    undefined,
  );
});
