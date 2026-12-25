import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../src/editor/home/home-data.ts";
import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const { CodeActionKind, languages } = fakeVscode({
  languages: {
    registerCodeActionsProvider(_, provider) {
      this.provide = provider.provideCodeActions;
    },
  },
});

const { registerInputFixes } =
  await import("../../../src/editor/validation/input-fixes.ts");

const text = "sequence:\n  - action: demo.wait";
const uri = { scheme: "spook" };
const fields = ["duration", "until"];

function fixes(cancelDuringLookup = false) {
  const token = { isCancellationRequested: false };
  const data = homeData(
    {
      async request<T>() {
        token.isCancellationRequested = cancelDuringLookup;
        return {
          schema: {
            anyOf: fields.map((field) => ({
              type: "object",
              additionalProperties: false,
              properties: { [field]: { type: "string" } },
              required: [field],
            })),
          },
        } as T;
      },
    },
    ["action.schema"],
  );
  registerInputFixes(async () => ({
    text,
    start: 0,
    data,
    kind: "script",
    current: () => true,
  }));
  const identity = (offset: number) => offset;
  return languages.provide(
    fakeDocument(text, { uri, offsetAt: identity, positionAt: identity }),
    { start: text.indexOf("wait") },
    { triggerKind: 2, diagnostics: [] },
    token,
  );
}

test("offer separate managed script Quick Fix snippets for alternative required action fields", async () => {
  const actions = await fixes();
  assert.equal(actions.length, 2);
  for (const field of fields) {
    const action = actions.find(({ title }: { title: string }) =>
      title.includes(field),
    );
    assert.equal(action.kind, CodeActionKind.QuickFix);
    assert.equal(action.edit.edits.length, 1);
    const [edit] = action.edit.edits;
    assert.equal(edit.uri, uri);
    assert.equal(edit.range.start, text.length);
    assert.equal(edit.range.end, text.length);
    assert.equal(edit.snippet.value, "\n    data:\n      " + field + ": $1");
    assert.equal(edit.keepWhitespace, true);
  }
});

test("cancelled schema lookup offers no alternative required field fixes", async () => {
  assert.equal(await fixes(true), undefined);
});
