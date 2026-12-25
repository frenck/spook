import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { yamlMistakes } from "../../../../src/editor/yaml/mistakes/mistakes.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = { isTrusted: true }, CodeActionKind = { QuickFix: 'quickfix' };
  export const languages = {registerCodeActionsProvider: (_, provider) => provider};
  export class Range {constructor(start,end) { Object.assign(this,{start,end}) }}
  export class CodeAction {constructor(title) { this.title=title }}
  export class WorkspaceEdit {
    edits=[]; replace(_,range,text) { this.edits.push([range.start,range.end,text]) }
  }
`);
const { workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { shortCircuit: true, url: api } : next(name, context),
});
const { registerMistakeFixes } =
  await import("../../../../src/editor/yaml/mistakes/fixes.ts").finally(() =>
    hooks.deregister(),
  );

const text = `triggers: []
actions:
  - action: light.turn_on
     target:
       entity_id: light.hall
  -delay: 5
`;

async function fixes(during = () => {}, moved = 0) {
  workspace.isTrusted = true;
  const doc = {
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
    offsetAt: (offset: number) => offset,
  };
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
      (text: string, [start, end, next]: [number, number, string]) =>
        text.slice(0, start) + next + text.slice(end),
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
