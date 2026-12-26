import assert from "node:assert/strict";
import test from "node:test";

import { fakeModule, fakeVscode } from "../../fake-vscode.ts";

const { languages, CompletionItemKind } = fakeVscode({
  languages: {
    registerCompletionItemProvider(_, provider) {
      this.provider = provider;
      return { dispose() {} };
    },
    registerSignatureHelpProvider: () => ({ dispose() {} }),
  },
});
fakeModule("../hover/hover-markdown.ts", { cardMarkdown() {} });
const { registerTemplateHelp } =
  await import("../../../src/editor/templates/template-help.ts");

type Item = {
  label: string;
  kind: number;
  detail: string;
  range: { start: { offset: number }; end: { offset: number } };
};

async function suggestions(expression: string): Promise<Item[]> {
  const prefix = "script:\n  night:\n";
  const source = `    fields:
      room_name:
        name: Room
        selector:
          text: {}
    sequence:
      - action: notify.send_message
        data:
          message: "{{ ${expression} }}"`;
  const at = prefix.length + source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const doc = {
    offsetAt: () => at,
    positionAt: (offset: number) => ({
      offset,
      line: (prefix + text).slice(0, offset).split("\n").length - 1,
    }),
  };
  const disposable = registerTemplateHelp(async () => ({
    kind: "script",
    text,
    start: prefix.length,
    current: () => true,
  }));
  try {
    return (
      (await languages.provider.provideCompletionItems(
        doc,
        doc.positionAt(at),
        { isCancellationRequested: false },
      )) ?? []
    );
  } finally {
    disposable.dispose();
  }
}

test("Jinja completion offers a declared script field as a variable without a connection", async () => {
  const items = await suggestions("roo⌖m");
  const fields = items.filter((item) => item.label === "room_name");
  assert.equal(fields.length, 1);
  const [field] = fields;
  assert.equal(field.kind, CompletionItemKind.Variable);
  assert.equal(field.detail, "Script field");
  assert.equal(field.range.end.offset - field.range.start.offset, 4);
  for (const expression of ["'roo⌖m'", "roo⌖m()", "value | roo⌖m"])
    assert.ok(
      !(await suggestions(expression)).some(
        (item) => item.label === "room_name",
      ),
      expression,
    );
});
