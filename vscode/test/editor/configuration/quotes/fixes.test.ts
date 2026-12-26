import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";
import { quoteProblems } from "../../../../src/editor/configuration/quotes/problems.ts";
import { linedDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";

const { workspace, Range } = fakeVscode({
  workspace: { isTrusted: true },
  languages: {
    registerCodeActionsProvider: (_, provider) => provider,
  },
});

const { registerQuoteFixes } =
  await import("../../../../src/editor/configuration/quotes/fixes.ts");

async function fixes(text: string, during = () => {}) {
  workspace.isTrusted = true;
  const doc = linedDocument(text, {
    uri: "file:///automations.yaml",
  });
  const provider = registerQuoteFixes({
    doc,
    selector: "yaml",
    async source() {
      during();
      return {
        current: () => true,
        path: "automations.yaml",
        data: { area: () => "automation", domain: () => "automation" },
      };
    },
  } as unknown as ConfigurationFile) as any;
  const diagnostics = quoteProblems(doc, "automation", "automation").map(
    ({ start, end, message }) => ({
      source: "Spook",
      code: "yaml.quotes",
      message,
      range: new Range(doc.positionAt(start), doc.positionAt(end)),
    }),
  );
  const actions = await provider.provideCodeActions(
    doc,
    undefined,
    { diagnostics },
    { isCancellationRequested: false },
  );
  return (actions ?? []).map((action: any) => ({
    title: action.title,
    fixes: action.diagnostics.length,
    result: action.edit.edits
      .reverse()
      .reduce(
        (text: string, { range, text: word }: any) =>
          text.slice(0, range.start.offset) +
          word +
          text.slice(range.end.offset),
        text,
      ),
  }));
}

const automation = (row: string) =>
  `- triggers:\r\n    - trigger: state\r\n      ${row}\r\n`;

test("one word gets its quotes", async () => {
  assert.deepEqual(await fixes(automation("to: on # lit")), [
    {
      title: "Add quotes",
      fixes: 1,
      result: automation('to: "on" # lit'),
    },
  ]);
});

test("a list can get them all at once", async () => {
  const actions = await fixes(
    automation("to:\r\n        - on\r\n        - off"),
  );
  assert.deepEqual(
    actions.map(({ title }: { title: string }) => title),
    ["Add quotes", "Add quotes to all 2 values here", "Add quotes"],
  );
  assert.equal(actions[1].fixes, 2);
  assert.equal(
    actions[1].result,
    automation('to:\r\n        - "on"\r\n        - "off"'),
  );
});

test("a guess gets no fix, and a file that moved on neither", async () => {
  assert.deepEqual(await fixes(automation("to: true")), []);
  const stop = () => (workspace.isTrusted = false);
  assert.deepEqual(await fixes(automation("to: on"), stop), []);
});
