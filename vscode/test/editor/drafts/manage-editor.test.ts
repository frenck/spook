import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { Draft, type EditorAPI } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, workspace = {};
  export class Range {}
  export class TabInputText {}
  export class WorkspaceEdit {}
`);
const { window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { documentManagement } =
  await import("../../../src/editor/drafts/manage-editor.ts");
hooks.deregister();

const home = "https://one.example/";
const ref = { kind: "script", id: "script.hall" } as const;

function fixture(
  reply: unknown,
  confirm = true,
  failUnpin = false,
  beforeWrite?: (draft: Draft) => void,
) {
  const item = {
    key: "hall",
    revision: "one",
    config: { alias: "Hall" },
    ownership: "managed",
  } as const;
  const draft = new Draft(home, { ...ref }, item);
  const doc = { getText: () => draft.text, version: 1 } as TextDocument;
  const calls: unknown[] = [];
  const warnings: string[] = [];
  const remote = {
    home,
    client: {
      result: { capabilities: ["script.delete"] },
      async request(type: string) {
        calls.push(type);
        if (reply instanceof Error) throw reply;
        return reply;
      },
    },
  } as unknown as Remote;
  window.showWarningMessage = (
    message: string,
    options?: { modal: boolean },
  ) => {
    if (options?.modal) return confirm ? { id: "delete" } : undefined;
    warnings.push(message);
  };
  window.setStatusBarMessage = () => {};
  window.tabGroups = { all: [] };
  const { remove } = documentManagement(
    { open: async () => item } as unknown as EditorAPI,
    () => remote,
    async () => assert.fail("Unexpected save"),
    async () => assert.fail("Unexpected review"),
    async (address, target) => {
      calls.push([address, target]);
      if (failUnpin) throw Error("Storage unavailable");
    },
    beforeWrite,
  );
  return { run: () => remove(doc, draft), calls, warnings, draft };
}

test("confirmed deletion clears only the deleted document pin even if reloading failed", async () => {
  for (const loaded of [true, false]) {
    const { run, calls } = fixture({ deleted: true, loaded });
    await run();
    assert.deepEqual(calls, ["spook/editor/delete_script", [home, ref]]);
  }
});

test("cancelled or unconfirmed deletions leave pins alone", async () => {
  const cancelled = fixture({ deleted: true, loaded: true }, false);
  await cancelled.run();
  assert.deepEqual(cancelled.calls, []);
  for (const reply of [
    new Error("lost reply"),
    null,
    { deleted: false },
    { loaded: true },
  ]) {
    const { run, calls } = fixture(reply);
    await assert.rejects(run());
    assert.deepEqual(calls, ["spook/editor/delete_script"]);
  }
});

test("a local pin storage failure does not turn a successful deletion into an error", async () => {
  const { run, calls, warnings } = fixture(
    { deleted: true, loaded: true },
    true,
    true,
  );
  await run();
  assert.deepEqual(calls, ["spook/editor/delete_script", [home, ref]]);
  assert.match(warnings[0], /local pin/);
});

test("a write guard can veto a confirmed deletion without changing the draft or its pin", async () => {
  const veto = (target: Draft) => {
    assert.equal(target, draft);
    throw new Error("Write blocked");
  };
  const { run, draft, calls, warnings } = fixture(
    { deleted: true },
    true,
    false,
    veto,
  );
  const original = draft.text;
  await assert.rejects(run(), /Write blocked/);
  assert.equal(draft.text, original);
  assert.equal(draft.snapshot, undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(warnings, []);
  await fixture({ deleted: true }, false, false, veto).run();
});

test("rename prefills the saved name and refuses changes to the draft or connection during input", async () => {
  for (const change of ["dirty", "edit", "reconnect", "cancel"]) {
    const item = {
      key: "hall",
      revision: "one",
      config: { alias: "Hall" },
      ownership: "managed",
    } as const;
    const draft = new Draft(home, { ...ref }, item);
    const doc = {
      getText: () => draft.text,
      version: 1,
      isDirty: change === "dirty",
    };
    let remote = {
      home,
      client: { result: { capabilities: ["script.save"] } },
    } as unknown as Remote;
    let prompts = 0;
    window.showInputBox = ({ value }: { value: string }) => {
      prompts++;
      assert.equal(value, "Hall");
      if (change === "edit") doc.version++;
      if (change === "reconnect") remote = { ...remote };
      return change === "cancel" ? undefined : "New name";
    };
    const { rename } = documentManagement(
      { open: async () => item } as unknown as EditorAPI,
      () => remote,
      async () => assert.fail("Unexpected save"),
      async () => assert.fail("Unexpected review"),
      async () => assert.fail("Unexpected pin change"),
    );
    const run = rename(doc as TextDocument, draft);
    if (change === "cancel") await run;
    else
      await assert.rejects(
        run,
        change === "dirty" ? /local draft/ : /draft changed/,
      );
    assert.equal(prompts, change === "dirty" ? 0 : 1);
    assert.equal(draft.ref.id, "script.hall");
    assert.equal(draft.key, "hall");
  }
});

test("a failed reference check offers to check again before deleting", async () => {
  const { run, calls } = fixture({ deleted: true, loaded: true });
  const dialogs: { detail: string; titles: string[] }[] = [];
  window.showWarningMessage = (
    _message: string,
    options: { detail: string },
    ...buttons: { title: string; id: string }[]
  ) => {
    dialogs.push({
      detail: options.detail,
      titles: buttons.map(({ title }) => title),
    });
    return dialogs.length === 1 ? { id: "again" } : undefined;
  };
  await run();
  assert.equal(dialogs.length, 2);
  assert.match(dialogs[0].detail, /Could not check references/);
  assert.deepEqual(dialogs[0].titles, ["Delete", "Check Again"]);
  assert.deepEqual(calls, []);
});
