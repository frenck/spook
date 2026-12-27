import assert from "node:assert/strict";
import test from "node:test";

import { yamlMistakes } from "../../../../src/editor/yaml/mistakes/mistakes.ts";
import { fakeDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";

const { workspace, Range } = fakeVscode({
  workspace: { isTrusted: true },
  languages: {
    registerCodeActionsProvider: (_, provider) => provider,
  },
});

const { registerMistakeFixes } =
  await import("../../../../src/editor/yaml/mistakes/fixes.ts");

const text = `triggers: []
actions:
  - action: light.turn_on
     target:
       entity_id: light.hall
  -delay: 5
`;

async function fixes(during = () => {}, moved = 0) {
  workspace.isTrusted = true;
  const doc = fakeDocument(text);
  const provider = registerMistakeFixes("yaml", async (doc) => {
    during();
    return yamlMistakes(doc.getText(), "automation");
  }) as any;
  const diagnostics = yamlMistakes(text, "automation").map(
    ({ start, end, message }) => ({
      source: "Spook",
      code: "yaml.syntax",
      message,
      range: new Range(start + moved, end),
    }),
  );
  return (
    (await provider.provideCodeActions(
      doc,
      undefined,
      { diagnostics },
      { isCancellationRequested: false },
    )) ?? []
  );
}

test("each mistake has its own fix, which does what the message says", async () => {
  const [line, dash, ...others] = await fixes();
  assert.deepEqual(others, []);
  assert.deepEqual(
    [line.title, dash.title],
    ["Take away 1 space", "Add a space after the dash"],
  );
  assert.ok(line.isPreferred);
  assert.match(line.diagnostics[0].message, /^This line has 1 space too many/);
  const result = line.edit.edits
    .reverse()
    .reduce(
      (text: string, { range, text: next }: any) =>
        text.slice(0, range.start) + next + text.slice(range.end),
      text,
    );
  assert.equal(
    result,
    text
      .replace("     target", "    target")
      .replace("       ent", "      ent"),
  );
});

test("a message about other text, and a folder nobody trusts, get no fix", async () => {
  assert.deepEqual(await fixes(undefined, 1), []);
  assert.deepEqual(await fixes(() => (workspace.isTrusted = false)), []);
});
