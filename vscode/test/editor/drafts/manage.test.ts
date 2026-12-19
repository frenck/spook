import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  Draft,
  parseDraft,
  type EditorAPI,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import {
  renameAlias,
  renameDashboard,
  requireSaved,
  deleteDocument,
  savedName,
} from "../../../src/editor/drafts/manage.ts";

test("rename only changes the top-level alias, preserving the rest of the text", () => {
  for (const text of [
    "# Living room\nalias: Old # keep\nsequence:\n  - alias: Light\n",
    "alias: >-\n  Old\nsequence:\n  - alias: Light\n",
    "---\n# Living room\nsequence:\n  - alias: Light\n",
  ]) {
    const name = 'New: "lights" # 💡';
    const { start, end, text: value } = renameAlias(text, name);
    const changed = text.slice(0, start) + value + text.slice(end);
    assert.deepEqual(parseDraft(changed), { ...parseDraft(text), alias: name });
    assert.ok(changed.endsWith("sequence:\n  - alias: Light\n"));
    if (text.includes("# keep")) assert.ok(changed.includes("# keep"));
  }
});

const home = "https://one.example/";
const saved: ManagedDocument = {
  key: "dash-home",
  revision: "one",
  config: { views: [] },
  ownership: "managed",
};
function fixture() {
  const calls: unknown[] = [];
  const draft = new Draft(home, { kind: "dashboard", id: saved.key }, saved);
  const remote = {
    home,
    client: {
      result: { capabilities: ["dashboard.rename", "dashboard.delete"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        return { ...saved, revision: "two" };
      },
    },
  } as unknown as Remote;
  return { draft, remote, calls };
}

test("delete and rename refuse a different home, an unsupported command or a local draft", () => {
  const { remote, draft, calls } = fixture();
  assert.throws(
    () => deleteDocument({ ...remote, home: "https://other.example/" }, draft),
    /Connect/,
  );
  remote.client.result.capabilities.pop();
  assert.throws(() => deleteDocument(remote, draft), /Update/);
  draft.text += "# pending";
  assert.throws(() => requireSaved(remote, draft, "rename"), /local draft/);
  assert.throws(() => deleteDocument(remote, draft), /local draft/);
  assert.deepEqual(calls, []);
});

test("reject a changed revision before asking for deletion", async () => {
  const { remote, draft, calls } = fixture();
  const api = {
    open: async () => ({ ...saved, revision: "changed" }),
  } as unknown as EditorAPI;
  await assert.rejects(savedName(api, remote, draft), { code: "conflict" });
  assert.deepEqual(calls, []);
});

test("dashboard rename preserves local YAML and deletion uses the new revision", async () => {
  const { remote, draft, calls } = fixture();
  const text = draft.text;
  await renameDashboard(remote, draft, "Kitchen");
  assert.equal(draft.text, text);
  assert.equal(draft.snapshot, undefined);
  await deleteDocument(remote, draft);
  assert.deepEqual(calls, [
    [
      "spook/editor/rename_dashboard",
      { key: "dash-home", revision: "one", title: "Kitchen" },
    ],
    ["spook/editor/delete_dashboard", { key: "dash-home", revision: "two" }],
  ]);
});
