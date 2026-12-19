import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, env={}, window={}, workspace={}, Uri={}, ColorThemeKind={},
    CompletionItemKind={}, Location={}, Position={}, SnippetString={}, SignatureInformation={},
    SignatureHelp={}, ParameterInformation={}, Disposable={from(){}};
  export const languages = {
    registerCompletionItemProvider(_, provider){this.completion ??= provider},
    registerHoverProvider(_, provider){this.hover=provider},
    registerSignatureHelpProvider(){}
  };
  export class Range {constructor(start,end){this.start=start;this.end=end}}
  export class CompletionItem {constructor(label){this.label=label}}
  export class Hover {constructor(contents,range){this.contents=contents;this.range=range}}
  export class MarkdownString {
    constructor(value){this.value=value}
    appendText(text){this.value+=text;return this}
    appendMarkdown(text){return this.appendText(text)}
  }
`);
const { languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerActionCompletion } =
  await import("../../../src/editor/completion/action-completion.ts");
hooks.deregister();

test("offline linked navigation resolves titles and paths only in navigation slots", async () => {
  const text = `views:
  - title: /home
    subview: true
    back_path: '/home?tab=2#popup'`;
  const start = 80;
  const doc = { positionAt: (i: number) => i, offsetAt: (i: number) => i };
  let reads = 0;
  registerActionCompletion(
    () => undefined,
    async () => ({
      text,
      start,
      kind: "dashboard",
      current: () => true,
      dashboardRoutes: () => {
        reads++;
        return [{ path: "/home", title: "Kitchen", start: 0, end: 1 }];
      },
    }),
  );
  const title = start + text.indexOf("/home");
  const path = start + text.lastIndexOf("/home");
  const complete = (i: number) =>
    languages.completion.provideCompletionItems(doc, i, {});
  const hover = (i: number) => languages.hover.provideHover(doc, i, {});
  assert.equal(await complete(title + 1), undefined);
  assert.equal(await hover(title + 1), undefined);
  assert.equal(reads, 0);
  const [item] = await complete(path + 2);
  assert.equal(item.insertText, "/home");
  assert.equal(item.filterText, "/home Kitchen");
  assert.deepEqual([item.range.start, item.range.end], [path, path + 5]);
  const result = await hover(path + 2);
  assert.match(result.contents.value, /Kitchen/);
  assert.match(result.contents.value, /Dashboard/);
  assert.doesNotMatch(result.contents.value, /popup/);
  assert.equal(reads, 2);
});

test("dashboard gestures complete offline and explain quoted actions without moving the range", async () => {
  let text = `views:
  - cards:
      - type: button
        hold_action:
          action: 'navigate'
          nav`;
  const start = 21;
  const doc = { positionAt: (i: number) => i, offsetAt: (i: number) => i };
  languages.completion = undefined;
  registerActionCompletion(
    () => undefined,
    async () => ({ text, start, kind: "dashboard", current: () => true }),
  );
  const complete = (i: number) =>
    languages.completion.provideCompletionItems(doc, start + i, {});
  const field = await complete(text.length);
  assert.ok(
    field.some(
      (item: { insertText: string }) => item.insertText === "navigation_path: ",
    ),
  );
  assert.ok(
    !field.some(
      (item: { insertText: string }) => item.insertText === "action: ",
    ),
  );
  text = text.replace("          nav", "          navigation_path: /rooms");
  const key = text.indexOf("navigation_path");
  const keys = await complete(key + 2);
  assert.ok(
    keys.some(
      (item: { insertText: string }) => item.insertText === "navigation_path",
    ),
  );
  const at = text.indexOf("navigate");
  const values = await complete(at + 2);
  assert.equal(values.length, 7);
  const option = values.find(
    (item: { insertText: string }) => item.insertText === "more-info",
  );
  assert.deepEqual(
    [option.range.start, option.range.end],
    [start + at, start + at + 8],
  );
  const hover = await languages.hover.provideHover(doc, start + at + 2, {});
  assert.deepEqual(
    [hover.range.start, hover.range.end],
    [start + at, start + at + 8],
  );
  assert.match(hover.contents[0].value, /Navigate/);
  assert.match(hover.contents[1].value, /Home Assistant documentation/);
  text = text.replace("button", "custom:button");
  assert.equal(await complete(text.indexOf("navigate") + 2), undefined);
});
