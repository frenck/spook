import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Step } from "../../../src/editor/runs/trace-data.ts";
import type { Recording } from "../../../src/editor/runs/trace-viewer.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(id,handler){this[id]=handler}};
 export const languages={registerDefinitionProvider(){},registerCodeLensProvider(){}};
 export const window={
   createStatusBarItem(){return this.status={show(){},hide(){}}},
   createTextEditorDecorationType(){},
   onDidChangeActiveTextEditor(){},
 };
 export const workspace={
   textDocuments:[],
   registerTextDocumentContentProvider(){},
   onDidCloseTextDocument(fn){this.close=fn},
   openTextDocument(uri){
     return {uri,positionAt:line=>({line}),lineAt:()=>({range:{}})};
   },
 };
 export const Uri={from:parts=>({...parts,toString:()=>parts.authority})};
 export const env={},ColorThemeKind={},StatusBarAlignment={},TextEditorRevealType={};
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class Selection extends Range {}
 export class ThemeColor {}
 export class Location {}
 export class CodeLens {}
 export class MarkdownString {
   appendText(){return this}
   appendMarkdown(){return this}
 }
`);
const { commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerTraceViewer } =
  await import("../../../src/editor/runs/trace-viewer.ts");
hooks.deregister();

async function viewer(steps: Step[]) {
  const messages: string[] = [];
  const lines: number[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showTextDocument = (document: unknown) =>
    (window.activeTextEditor = {
      document,
      setDecorations() {},
      revealRange(range: { start: { line: number } }) {
        lines.push(range.start.line);
      },
    });
  const unexpected = async () =>
    assert.fail("Navigation must stay in the recorded snapshot");
  const show = registerTraceViewer(
    { subscriptions: [] } as unknown as ExtensionContext,
    unexpected,
    unexpected,
    unexpected,
  );
  const recording = {
    source: { path: "/test.yaml" },
    text: "actions: []",
    run: { id: "run", outcome: "Finished", start: 0, failed: false },
    labels: new Map(),
    steps,
    ranges: new Map([
      ["condition/0", { start: 1, end: 2 }],
      ["action/0", { start: 3, end: 4 }],
    ]),
  } as unknown as Recording;
  await show(recording);
  return {
    lines,
    messages,
    next: commands["spook.nextRunIssue"],
    previous: commands["spook.previousRunIssue"],
  };
}

test("navigate failures and unmet conditions in visit order without wrapping or inventing a source", async () => {
  const h = await viewer([
    { time: 0, path: "condition/0", failed: false, outcome: "Not passed" },
    { time: 1, path: "condition/1", failed: false, outcome: "Passed" },
    { time: 2, path: "action/0", failed: true, outcome: "Failed" },
    { time: 3, path: "action/1", failed: false, outcome: "Disabled" },
    { time: 4, path: "action/0", failed: true, outcome: "Template error" },
    { time: 5, path: "action/2", failed: false, outcome: "Not passed" },
  ]);
  assert.match(window.status.text, /3\/6 · Failed/);
  h.previous();
  assert.match(window.status.text, /1\/6 · Not passed/);
  h.previous();
  assert.match(h.messages[0], /No earlier/);
  h.next();
  h.next();
  assert.match(window.status.text, /5\/6 · Template error/);
  h.next();
  assert.match(window.status.text, /6\/6 · Not passed · No source/);
  h.next();
  assert.match(h.messages[1], /No later/);
  assert.deepEqual(h.lines, [3, 1, 3, 3]);
  h.previous();
  assert.match(window.status.text, /5\/6 · Template error/);
  workspace.close(window.activeTextEditor.document);
  h.previous();
  assert.deepEqual(h.lines, [3, 1, 3, 3, 3]);
});

test("distinguish a run with no issues from one with no recorded steps", async () => {
  const clean = await viewer([
    { time: 0, path: "condition/0", failed: false, outcome: "Passed" },
  ]);
  clean.next();
  assert.match(clean.messages[0], /no recorded failures or unmet conditions/i);
  assert.deepEqual(clean.lines, [1]);
  const empty = await viewer([]);
  empty.previous();
  assert.match(empty.messages[0], /no steps/i);
  assert.deepEqual(empty.lines, []);
});
