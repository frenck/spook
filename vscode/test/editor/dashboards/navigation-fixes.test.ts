import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { DiagnosticCollection } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const CodeActionKind = { QuickFix: "quickfix" };
  export const CodeActionTriggerKind = { Invoke: 1, Automatic: 2 };
  export class CodeAction {
    constructor(title, kind) { this.title = title; this.kind = kind; }
  }
  export class WorkspaceEdit {
    replace(uri, range, value, metadata) {
      this.uri = uri; this.range = range; this.value = value; this.metadata = metadata;
    }
  }
  export const languages = {
    registerCodeActionsProvider(selector, provider) {
      this.selector = selector;
      this.provider = provider;
      return { dispose() {} };
    }
  };
`);
const { CodeActionTriggerKind, languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerNavigationFixes } =
  await import("../../../src/editor/dashboards/navigation-fixes.ts");
hooks.deregister();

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
  assert.equal(actions[0].kind, "quickfix");
  assert.equal(actions[0].edit.uri, uri);
  assert.equal(actions[0].edit.range, range);
  assert.equal(actions[0].edit.value, "new");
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
    assert.equal(fix.edit.range, range);
    assert.equal(fix.edit.value, "new");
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
  assert.equal(actions[0].edit.metadata, undefined);
  assert.equal(actions[1].title, "Review “old” → “new”…");
  assert.equal(actions[1].kind, "quickfix");
  assert.deepEqual(actions[1].diagnostics, [issue]);
  assert.equal(actions[1].edit.value, "new");
  assert.deepEqual(actions[1].edit.metadata, {
    label: "old → new",
    needsConfirmation: true,
  });
});
