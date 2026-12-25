import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import { Draft } from "../../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = { isTrusted: true }, window = {};
  export const FilePermission = { Readonly: 1 }, FileType = {};
  export class FileSystemError extends Error {}
  export class Uri {}
  export const languages = {
    registerRenameProvider(selector, provider) { this.provider = provider }
  };
  export class Range { constructor(start, end) { this.start = start; this.end = end } }
  export class WorkspaceEdit {
    changes = [];
    constructor() { workspace.edits.push(this) }
    replace(uri, range, text) { this.changes.push({ uri, range, text }) }
  }
`);
const { workspace, window, languages, Range, WorkspaceEdit, FilePermission } =
  await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerViewRename } =
  await import("../../../../src/editor/dashboards/editing/rename-editor.ts");
hooks.deregister();

function fixture() {
  const drafts = new Map<string, Draft>();
  function document(id: string, text: string) {
    drafts.set(
      id,
      new Draft(
        "one",
        { kind: "dashboard", id },
        {
          key: id,
          snapshot: { revision: "saved", text, base: text },
        },
      ),
    );
    return {
      uri: { scheme: "spook", path: id },
      version: 1,
      getText: () => text,
      offsetAt: Number,
      positionAt(offset: number) {
        const lines = text.slice(0, offset).split("\n");
        return { line: lines.length - 1, character: lines.at(-1)!.length };
      },
    };
  }
  const main = document(
    "main",
    `views:
  - path: old
  - subview: true
    back_path: /main/old
`,
  );
  const linked = document(
    "linked",
    `views:
  - subview: true
    back_path: '/main/old?tab=1'
    cards:
      - type: area
        navigation_path: /main/old#panel
`,
  );
  const state = {
    remote: {
      home: "one",
      address: "one",
      client: {
        result: { capabilities: ["editor.search"] },
        request: async () => ({ files: [], truncated: false }),
      },
    } as unknown as Remote,
    prompts: 0,
    confirm: () => true,
  };
  workspace.textDocuments = [main, linked];
  workspace.edits = [];
  workspace.fs = {
    isWritableFileSystem: () => true,
    stat: async () => ({}),
  };
  window.showWarningMessage = async (
    message: string,
    options: { modal: boolean },
    action: string,
  ) => {
    state.prompts++;
    assert.equal(options.modal, true);
    assert.match(message, /update 3 links/);
    return state.confirm() ? action : undefined;
  };
  registerViewRename(
    { get: async () => assert.fail("Unexpected project lookup") },
    {
      lookup: (uri) => drafts.get(uri.path),
      dashboardCopies: async () => new Map(),
      referenceUri: async () => assert.fail("Both dashboards are open"),
    },
    () => state.remote,
  );
  const rename = () =>
    languages.provider.provideRenameEdits(
      main,
      main.getText().indexOf("old"),
      "kitchen",
      {},
    );
  return { state, main, linked, rename };
}

test("dismissing the modal cancels the entire rename", async () => {
  const { state, rename } = fixture();
  state.confirm = () => false;
  assert.equal(await rename(), undefined);
  assert.equal(state.prompts, 1);
  assert.deepEqual(workspace.edits, []);
});

for (const change of ["main", "linked", "home"] as const) {
  test(`refuses the rename if ${change} changes during confirmation`, async () => {
    const context = fixture();
    const { state, rename } = context;
    state.confirm = () => {
      if (change === "home") state.remote = { ...state.remote, home: "two" };
      else context[change].version++;
      return true;
    };
    await assert.rejects(rename(), /Try the rename again/);
    assert.equal(state.prompts, 1);
    assert.deepEqual(workspace.edits, []);
  });
}

test("a read-only linked dashboard blocks the rename before confirmation", async () => {
  const { state, linked, rename } = fixture();
  workspace.fs.stat = async (uri: Uri) =>
    uri === linked.uri ? { permissions: FilePermission.Readonly } : {};
  await assert.rejects(rename(), /read-only/);
  assert.equal(state.prompts, 0);
  assert.deepEqual(workspace.edits, []);
});

test("confirmation returns one workspace edit for the declaration and every link", async () => {
  const { state, main, linked, rename } = fixture();
  const edit = await rename();
  assert.equal(state.prompts, 1);
  assert.ok(edit instanceof WorkspaceEdit);
  assert.deepEqual(workspace.edits, [edit]);
  function replacement(
    doc: typeof main,
    line: number,
    character: number,
    original: string,
  ) {
    return {
      uri: doc.uri,
      range: new Range(
        { line, character },
        { line, character: character + original.length },
      ),
      text: original.replace("old", "kitchen"),
    };
  }
  assert.deepEqual(edit.changes, [
    replacement(main, 1, 10, "old"),
    replacement(main, 3, 15, "/main/old"),
    replacement(linked, 2, 16, "/main/old"),
    replacement(linked, 5, 25, "/main/old"),
  ]);
});
