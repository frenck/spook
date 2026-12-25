// A rejected first save must not overwrite newer staged edits of a reopened tab.
import assert from "node:assert/strict";
import test from "node:test";

import { waitFor } from "../../wait-for.ts";
import { draftHouse, home, workspace } from "./draft-window.ts";

const { firstSave } = await import("../../../src/editor/drafts/first-save.ts");

test("a rejected creation keeps newer edits staged in the reopened tab", async () => {
  const house = draftHouse();
  const { files } = house.start();
  const first = "alias: Hall\ntriggers: []\nactions: []\n";
  const doc: any = await files.openNew(home, "automation", first);
  const draft = files.lookup(doc.uri)!;

  let reject: ((error: Error) => void) | undefined;
  const remote = {
    home,
    address: home,
    client: {
      result: {
        capabilities: [
          "automation.open",
          "automation.create",
          "automation.save",
        ],
      },
      request: () =>
        new Promise((_, no) => {
          reject = no;
        }),
    },
  };
  // save() in save-editor.ts: persist is bound to the tab and its draft.
  const saving = firstSave({
    draft,
    remote: remote as never,
    submitted: first,
    current: () => true,
    persist: () => files.persist(doc.uri, draft),
    rejected: () => files.creationRejected(doc.uri, draft),
  });
  saving.catch(() => {});
  await waitFor("the request to create it", () => reject);

  // Close the tab while Home Assistant is busy, reopen it from Local Drafts, edit, Ctrl+S.
  doc.close();
  const { found } = await files.localChanges();
  const again: any = await files.reopenLocal(found[0]);
  const newer = first.replace("Hall", "Hall with an hour of work");
  again.type(newer);
  assert.ok(await again.save());

  reject!(Object.assign(new Error("Invalid"), { code: "invalid_config" }));
  await assert.rejects(saving, /Invalid/);

  // Window reload. The tab was clean, so only the recovery copy remains.
  const next = house.start();
  const restored = await workspace.openTextDocument(doc.uri);
  assert.ok(next.files.lookup(doc.uri));
  assert.equal(restored.getText(), newer);
});
