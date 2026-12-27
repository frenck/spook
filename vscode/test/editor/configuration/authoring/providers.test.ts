import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";
import { fakeDocument } from "../../../document.ts";
import { fakeModule, fakeVscode } from "../../../fake-vscode.ts";

const { languages } = fakeVscode({
  languages: {
    registerCompletionItemProvider(_, provider) {
      this.provider = provider;
    },
    registerHoverProvider() {},
  },
});
fakeModule("./phrase-providers.ts", { registerPhrases() {} });
const { registerAuthoring } =
  await import("../../../../src/editor/configuration/authoring/providers.ts");

async function complete(source: string) {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const doc = fakeDocument(text, {
    offsetAt: () => offset,
    lineAt: () => ({ text }),
  });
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
