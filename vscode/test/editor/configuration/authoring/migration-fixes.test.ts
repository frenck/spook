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
  export const migrationsAt = (doc, source) => source.matches();
`);
const { workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name === "./migration-check.ts"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerMigrationFixes } =
  await import("../../../../src/editor/configuration/authoring/migration-fixes.ts").finally(
    () => hooks.deregister(),
  );

function fixture(text = "old:\n  token: !secret private\nscript: {}") {
  workspace.isTrusted = true;
  const doc = {
    uri: "file:///configuration.yaml",
    version: 1,
    isClosed: false,
    positionAt: (i: number) => i,
    getText: () => text,
  };
  const state = {
    linked: true,
    eligible: true,
    source: true,
    checks: 0,
    during: () => {},
  };
  const source = {
    current: () => state.source,
    async matches() {
      state.checks++;
      state.during();
      return state.eligible
        ? [{ start: 0, end: 3, domain: "old", current: () => state.linked }]
        : [];
    },
  };
  const local = { doc, selector: "yaml", source: async () => source };
  const provider = registerMigrationFixes(
    local as unknown as ConfigurationFile,
    async () => undefined,
  ) as any;
  const token = { isCancellationRequested: false };
  const diagnostic = {
    source: "Spook",
    code: "configuration.migrated" as
      string | { value: string; target: string },
    range: new Range(0, 3),
  };
  async function provide() {
    const actions = await provider.provideCodeActions(
      doc,
      diagnostic.range,
      { diagnostics: [diagnostic] },
      token,
    );
    return actions?.[0];
  }
  function resolve(action: unknown) {
    return provider.resolveCodeAction(action, token).edit;
  }
  return { state, doc, token, diagnostic, provide, resolve };
}

test("a confirmed migration offers only a preview of the exact old section", async () => {
  const { doc, diagnostic, provide, resolve } = fixture();
  const action = await provide();
  assert.match(
    action.title,
    /Remove obsolete old YAML.*verify settings in Home Assistant/,
  );
  assert.deepEqual(action.diagnostics, [diagnostic]);
  assert.equal(action.edit, undefined);
  assert.equal(action.command, undefined);
  const edit = resolve(action);
  assert.equal(edit.uri, doc.uri);
  assert.deepEqual(edit.range, new Range(0, doc.getText().indexOf("script")));
  assert.equal(edit.text, "");
  assert.deepEqual(edit.metadata, {
    label: action.title,
    needsConfirmation: true,
  });
  assert.doesNotMatch(JSON.stringify(action), /private/);
});

test("accept the object form of a migration diagnostic code", async () => {
  const { doc, diagnostic, provide, resolve } = fixture();
  diagnostic.code = {
    value: "configuration.migrated",
    target: "https://spook.boo/migrations",
  };
  const action = await provide();
  assert.match(action.title, /Remove obsolete old YAML/);
  assert.deepEqual(action.diagnostics, [diagnostic]);
  const edit = resolve(action);
  assert.equal(edit.uri, doc.uri);
  assert.deepEqual(edit.range, new Range(0, doc.getText().indexOf("script")));
  assert.equal(edit.text, "");

  diagnostic.code = {
    value: "configuration.other",
    target: "https://spook.boo",
  };
  assert.equal(await provide(), undefined);
});

test("reject unrelated, stale or unsafe migrations", async () => {
  for (const patch of [
    { source: "other" },
    { code: "other" },
    { range: new Range(0, 2) },
  ]) {
    const { diagnostic, state, provide } = fixture();
    Object.assign(diagnostic, patch);
    assert.equal(await provide(), undefined);
    if (!patch.range) assert.equal(state.checks, 0);
  }
  const { state, provide } = fixture();
  state.eligible = false;
  assert.equal(await provide(), undefined);
  assert.equal(
    await fixture("old: &ref {}\nscript: *ref").provide(),
    undefined,
  );
});

test("a confirmed removal cannot expose an inherited option or discard merged settings", async () => {
  for (const text of [
    "old: {}\n<<: {old: {enabled: true}}",
    "old:\n  <<: {enabled: true}\nscript: {}",
  ]) {
    const { provide } = fixture(text);
    assert.equal(await provide(), undefined, text);
  }
});

test("check document, project and connection while waiting and at selection", async () => {
  for (const phase of ["waiting", "selection"]) {
    for (const field of [
      "version",
      "closed",
      "cancel",
      "trust",
      "project",
      "link",
    ]) {
      const { state, doc, token, provide, resolve } = fixture();
      const invalidate = () => {
        if (field === "version") doc.version++;
        if (field === "closed") doc.isClosed = true;
        if (field === "cancel") token.isCancellationRequested = true;
        if (field === "trust") workspace.isTrusted = false;
        if (field === "project") state.source = false;
        if (field === "link") state.linked = false;
      };
      if (phase === "waiting") {
        state.during = invalidate;
        assert.equal(await provide(), undefined, field);
      } else {
        const action = await provide();
        invalidate();
        assert.equal(resolve(action), undefined, field);
      }
    }
  }
});
