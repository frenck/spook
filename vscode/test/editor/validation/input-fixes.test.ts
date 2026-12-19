import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { homeData } from "../../../src/editor/home/home-data.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const CodeActionKind = { QuickFix: "quickfix" }, CodeActionTriggerKind = { Automatic: 2 };
  export const SnippetString = {}, SnippetTextEdit = {};
  export class CodeAction { constructor(title) { this.title = title } }
  export class Range { constructor(start, end) { this.start = start; this.end = end } }
  export class WorkspaceEdit { replace(uri, range, value) { this.range = range; this.value = value } }
  export const languages = {
    registerCodeActionsProvider(_, provider) { this.provide = provider.provideCodeActions }
  };
`);
const { languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerInputFixes } =
  await import("../../../src/editor/validation/input-fixes.ts");
hooks.deregister();

async function fixes(scope: "trigger" | "condition", prefix: string) {
  const data = homeData(
    {
      request: async <T>() =>
        ({
          schema: {
            type: "object",
            properties: { entity_id: {} },
            additionalProperties: false,
          },
        }) as T,
    },
    ["platform.schema"],
  );
  const text = `${scope}s:\n  - ${scope}: state\n    'entit_id': light.hall\n`;
  const source = prefix + text;
  registerInputFixes(async () => ({
    text,
    start: prefix.length,
    data,
    kind: "automation",
    current: () => true,
  }));
  const start = source.indexOf("'entit_id'");
  const doc = {
    uri: { scheme: prefix ? "file" : "spook" },
    version: 1,
    getText: () => source,
    offsetAt: () => start + 1,
    positionAt: (offset: number) => offset,
  };
  const actions = await languages.provide(
    doc,
    { start },
    {
      triggerKind: 2,
      diagnostics: [{ source: "Spook", code: scope + ".field" }],
    },
    {},
  );
  return { actions, start };
}

test("automatic platform fixes preserve quoting and linked file offsets", async () => {
  for (const scope of ["trigger", "condition"] as const) {
    const { actions, start } = await fixes(
      scope,
      scope === "trigger" ? "" : "# Hall\n",
    );
    assert.equal(actions.length, 1);
    const { edit } = actions[0];
    assert.equal(edit.value, "'entity_id'");
    assert.equal(edit.range.start, start);
    assert.equal(edit.range.end, start + "'entit_id'".length);
  }
});

test("automatic platform fixes skip a linked section inside an anchor", async () => {
  const { actions } = await fixes("trigger", "&shared\n");
  assert.equal(actions, undefined);
});
