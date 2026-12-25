import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = { isTrusted: true }, CodeActionKind = { QuickFix: 'quickfix' };
  export const languages = {registerCodeActionsProvider: (_, provider) => provider};
  export class Range {
    constructor(start,end) { Object.assign(this,{start,end}) }
    isEqual(other) { return this.start===other.start && this.end===other.end }
  }
  export class CodeAction {
    constructor(title,kind) { Object.assign(this,{title,kind}) }
  }
  export class WorkspaceEdit {
    replace(uri,range,text,metadata) { Object.assign(this,{uri,range,text,metadata}) }
  }
`);
const { workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerIntegrationFixes } =
  await import("../../../../src/editor/configuration/authoring/integration-fixes.ts").finally(
    () => hooks.deregister(),
  );

function fixture(
  text = "rest_command:\n  porch:\n    urlx: !secret private\n",
) {
  workspace.isTrusted = true;
  const doc = {
    uri: "file:///packages/porch.yaml",
    version: 1,
    isClosed: false,
    positionAt: (i: number) => i,
    getText: () => text,
  };
  const state = { current: true, area: "package", during: () => {} };
  const local = {
    doc,
    selector: "yaml",
    async source() {
      state.during();
      return {
        current: () => state.current,
        path: "packages/porch.yaml",
        data: { area: () => state.area },
      };
    },
  };
  const provider = registerIntegrationFixes(
    local as unknown as ConfigurationFile,
  ) as any;
  const token = { isCancellationRequested: false };
  const start = text.indexOf("urlx");
  const diagnostic = {
    source: "Spook",
    code: "configuration.integration",
    message: "Unknown rest_command option. Did you mean “url”?",
    range: new Range(start, start + 4),
  };
  async function provide() {
    return (
      (await provider.provideCodeActions(
        doc,
        diagnostic.range,
        { diagnostics: [diagnostic] },
        token,
      )) ?? []
    );
  }
  function resolve(action: unknown) {
    return provider.resolveCodeAction(action, token).edit;
  }
  return { state, doc, token, diagnostic, provide, resolve };
}

test("resolve only the named option key, directly or with confirmation", async () => {
  const { doc, diagnostic, provide, resolve } = fixture();
  const actions = await provide();
  assert.deepEqual(
    actions.map((action: { title: string }) => action.title),
    ["Change “urlx” to “url”", "Review “urlx” → “url”…"],
  );
  for (const [index, action] of actions.entries()) {
    assert.equal(action.edit, undefined);
    assert.deepEqual(action.diagnostics, [diagnostic]);
    const edit = resolve(action);
    assert.equal(edit.uri, doc.uri);
    assert.deepEqual(edit.range, diagnostic.range);
    assert.equal(edit.text, "url");
    assert.deepEqual(
      edit.metadata,
      index === 1
        ? { label: action.title, needsConfirmation: true }
        : undefined,
    );
    assert.doesNotMatch(JSON.stringify(action), /private/);
  }
});

test("do not trust a stale, unrelated or forged integration suggestion", async () => {
  for (const patch of [
    { source: "other" },
    { code: "configuration.other" },
    { message: "Unknown rest_command option. Did you mean “method”?" },
    { range: new Range(0, 4) },
  ]) {
    const { diagnostic, provide } = fixture();
    Object.assign(diagnostic, patch);
    assert.deepEqual(await provide(), []);
  }
  const { state, provide } = fixture();
  state.area = "fragment";
  assert.deepEqual(await provide(), []);
  for (const text of [
    "rest_command:\n  porch:\n    urlx: private\n    url: existing",
    "rest_command:\n  porch:\n    urlx: private\n    urly: other",
    "rest_command:\n  porch:\n    urlx: private\n    <<: {}",
    "rest_command:\n  porch:\n    urlx: private\nbroken: [",
  ])
    assert.deepEqual(await fixture(text).provide(), []);
});

test("recheck document, trust and project while waiting and at selection", async () => {
  for (const phase of ["waiting", "selection"]) {
    for (const field of ["version", "closed", "cancel", "trust", "project"]) {
      const { state, doc, token, provide, resolve } = fixture();
      const invalidate = () => {
        if (field === "version") doc.version++;
        if (field === "closed") doc.isClosed = true;
        if (field === "cancel") token.isCancellationRequested = true;
        if (field === "trust") workspace.isTrusted = false;
        if (field === "project") state.current = false;
      };
      if (phase === "waiting") {
        state.during = invalidate;
        assert.deepEqual(await provide(), [], field);
      } else {
        const actions = await provide();
        assert.equal(actions.length, 2);
        invalidate();
        for (const action of actions)
          assert.equal(resolve(action), undefined, field);
      }
    }
  }
});

test("a cancelled repeat resolution clears the previous edit", async () => {
  const { provide, resolve, token } = fixture();
  const actions = await provide();
  for (const action of actions) assert.ok(resolve(action));
  token.isCancellationRequested = true;
  for (const action of actions) assert.equal(resolve(action), undefined);
});
