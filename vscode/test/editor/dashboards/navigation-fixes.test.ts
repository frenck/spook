import assert from "node:assert/strict";
import test from "node:test";

import type { DiagnosticCollection } from "vscode";

import { fakeVscode } from "../../fake-vscode.ts";

const { CodeActionKind, CodeActionTriggerKind, languages } = fakeVscode({
  languages: {
    registerCodeActionsProvider(selector, provider) {
      this.selector = selector;
      this.provider = provider;
      return { dispose() {} };
    },
  },
});

const { registerNavigationFixes } =
  await import("../../../src/editor/dashboards/navigation-fixes.ts");

const source = "views:\n  - path: old\n";
const range = {
  start: { line: 1, character: 10 },
  end: { line: 1, character: 13 },
};
const uri = { scheme: "file", path: "/dashboard.yaml" };
const document = {
  uri,
  getText: (requested?: typeof range) => (requested ? "old" : source),
};

function diagnostic(code = "dashboard.missing_view", extras = {}) {
  return {
    source: "Spook",
    code,
    range,
    ...extras,
  };
}

test("offers a quick fix for an owned, current missing-view diagnostic", async () => {
  const issue = diagnostic("dashboard.missing_view", {
    replacement: "new",
    original: "old",
  });
  const collection = {
    get: (requestedUri: typeof uri) =>
      requestedUri === uri ? [issue] : undefined,
  };
  registerNavigationFixes(collection as unknown as DiagnosticCollection);

  const actions = await languages.provider.provideCodeActions(document, range, {
    diagnostics: [issue],
  });

  assert.equal(actions.length, 1);
  assert.equal(actions[0].title, "Change view link from “old” to “new”");
  assert.equal(actions[0].kind, CodeActionKind.QuickFix);
  const [change] = actions[0].edit.edits;
  assert.equal(change.uri, uri);
  assert.equal(change.range, range);
  assert.equal(change.text, "new");
});

test("ignores foreign, stale, and incomplete diagnostics", async () => {
  const owned = [
    diagnostic("dashboard.missing_view", {
      replacement: "new",
      original: "stale",
    }),
    diagnostic("dashboard.missing_view", { original: "old" }),
    diagnostic("dashboard.missing_view", {
      source: "Other",
      replacement: "wrong source",
      original: "old",
    }),
    diagnostic("dashboard.other", {
      replacement: "wrong code",
      original: "old",
    }),
  ];
  const foreign = diagnostic("dashboard.missing_view", {
    replacement: "foreign",
    original: "old",
  });
  const collection = {
    get: (requestedUri: typeof uri) =>
      requestedUri === uri ? owned : undefined,
  };
  registerNavigationFixes(collection as unknown as DiagnosticCollection);

  const actions = await languages.provider.provideCodeActions(document, range, {
    diagnostics: [foreign, ...owned],
  });

  assert.equal(actions, undefined);
});

test("visibility fixes require the current text and a matching diagnostic", async () => {
  for (const kind of ["condition", "field", "option"]) {
    const issue = diagnostic("dashboard.visibility." + kind, {
      replacement: "new",
      original: "old",
    });
    registerNavigationFixes({
      get: () => [issue],
    } as unknown as DiagnosticCollection);
    const provide = (doc: {
      uri: typeof uri;
      getText: (requested?: typeof range) => string;
    }) =>
      languages.provider.provideCodeActions(doc, range, {
        diagnostics: [issue],
      });
    const [fix] = await provide(document);
    assert.equal(
      fix.title,
      "Change visibility " +
        (kind === "option" ? "value" : kind) +
        " from “old” to “new”",
    );
    const [change] = fix.edit.edits;
    assert.equal(change.range, range);
    assert.equal(change.text, "new");
    assert.equal(
      await provide({ ...document, getText: () => "edited" }),
      undefined,
    );
  }
});

test("offers a confirmed review beside the direct fix on an explicit request", async () => {
  const issue = diagnostic("dashboard.missing_view", {
    replacement: "new",
    original: "old",
  });
  registerNavigationFixes({
    get: () => [issue],
  } as unknown as DiagnosticCollection);

  const actions = await languages.provider.provideCodeActions(document, range, {
    diagnostics: [issue],
    triggerKind: CodeActionTriggerKind.Invoke,
  });

  assert.equal(actions.length, 2);
  assert.equal(actions[0].title, "Change view link from “old” to “new”");
  assert.equal(actions[0].edit.edits[0].metadata, undefined);
  assert.equal(actions[1].title, "Review “old” → “new”…");
  assert.equal(actions[1].kind, CodeActionKind.QuickFix);
  assert.deepEqual(actions[1].diagnostics, [issue]);
  const [change] = actions[1].edit.edits;
  assert.equal(change.text, "new");
  assert.deepEqual(change.metadata, {
    label: "old → new",
    needsConfirmation: true,
  });
});
