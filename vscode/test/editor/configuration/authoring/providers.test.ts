import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const CompletionItemKind={}, ColorThemeKind={}, window={}, commands={}, env={}, Uri={}, workspace={};
  export class CompletionItem { constructor(label){this.label=label} }
  export class Range { constructor(start,end){Object.assign(this,{start,end})} }
  export class MarkdownString {}
  export class Hover {}
  export class SnippetString {}
  export const Disposable={from(){}};
  export function registerPhrases(){}
  export const languages={
    registerCompletionItemProvider(_, provider){this.provider=provider},
    registerHoverProvider(){}
  };
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name === "./phrase-providers.ts"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerAuthoring } =
  await import("../../../../src/editor/configuration/authoring/providers.ts").finally(
    () => hooks.deregister(),
  );

async function complete(source: string) {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const doc = {
    getText: () => text,
    offsetAt: () => offset,
    positionAt: (n: number) => n,
    lineAt: () => ({ text }),
  };
  const local = {
    doc,
    source: async () => ({
      current: () => true,
      data: { area: () => "rest_command:named" },
    }),
  };
  registerAuthoring(
    local as unknown as ConfigurationFile,
    async () => undefined,
  );
  return languages.provider.provideCompletionItems(
    doc,
    { line: 0, character: offset },
    {},
  );
}

test("mid-token completions replace complete integration values but leave keys and templates alone", async () => {
  const items = await complete("method: 'p⌖ost' # keep");
  const put = items.find((item: { label: string }) => item.label === "put");
  assert.equal(put.insertText, "'put'");
  assert.equal(put.filterText, "'put");
  assert.equal(put.range.start, 8);
  assert.equal(put.range.end, 14);
  assert.equal(await complete("me⌖thod: post"), undefined);
  assert.equal(await complete("method: 'p⌖ost{{ suffix }}'"), undefined);
});
