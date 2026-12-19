import assert from "node:assert/strict";
import test from "node:test";
import {
  Draft,
  render,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import { affectsDraft } from "../../../src/editor/drafts/incoming.ts";

const item: ManagedDocument = {
  ownership: "managed",
  config: { alias: "Light" },
  revision: "A",
  key: "light",
};
const changed = { ...item, revision: "B", config: { alias: "Room" } };
function open() {
  return new Draft(
    "https://home.example/",
    { kind: "script", id: "script.renamed" },
    item,
  );
}

test("the base advances only when VS Code accepts the incoming contents", () => {
  const draft = open();
  assert.equal(draft.receive(changed, draft.text, false), true);
  assert.equal(draft.revision, "A");
  const contents = draft.fileText;
  assert.equal(contents, render(changed.config));
  draft.editorChanged(contents, false);
  assert.equal(draft.revision, "B");
  assert.equal(draft.snapshot, undefined);
  assert.equal(draft.text, contents);
});

test("typing during an incoming read keeps the previous revision", () => {
  const draft = open();
  draft.receive(changed, draft.text, false);
  draft.editorChanged("alias: Mine", true);
  assert.ok(draft.conflict);
  assert.equal(draft.fileText, render(item.config));
  assert.equal(draft.revision, "A");
});

test("never replace dirty, staged or recovered edits", () => {
  for (const local of ["dirty", "staged", "recovered"]) {
    const draft = open();
    if (local === "staged") draft.text = "alias: Draft";
    const current =
      local === "recovered"
        ? new Draft(draft.home, draft.ref, {
            key: item.key,
            snapshot: { revision: "A", text: "alias: Draft" },
          })
        : draft;
    const before = current.text;
    assert.equal(current.receive(changed, before, local === "dirty"), false);
    assert.ok(current.conflict);
    assert.equal(current.fileText, before);
    assert.equal(current.revision, "A");
    current.reset(changed);
    assert.equal(current.conflict, false);
  }
});

test("ignore another identity or an operation in progress and handle metadata-only revisions", () => {
  const draft = open();
  assert.equal(
    draft.receive({ ...changed, key: "other" }, draft.text, false),
    false,
  );
  draft.busy = true;
  assert.equal(draft.receive(changed, draft.text, false), false);
  draft.busy = false;
  assert.equal(draft.revision, "A");
  assert.equal(
    draft.receive({ ...item, revision: "B" }, draft.text, false),
    false,
  );
  assert.equal(draft.revision, "B");
});

test("match Home Assistant changes to the right document", () => {
  const draft = open();
  const event = (service: string) => ({ data: { domain: "script", service } });
  assert.ok(affectsDraft("service_registered", event("light"), draft));
  assert.equal(affectsDraft("service_removed", event("renamed"), draft), false);
  assert.equal(affectsDraft("automation_reloaded", {}, draft), false);
  const dashboard = new Draft(
    draft.home,
    { kind: "dashboard", id: "my-home" },
    { ...item, key: "my-home" },
  );
  assert.ok(
    affectsDraft(
      "lovelace_updated",
      { data: { url_path: "my-home" } },
      dashboard,
    ),
  );
  assert.equal(
    affectsDraft(
      "lovelace_updated",
      { data: { url_path: "other" } },
      dashboard,
    ),
    false,
  );
  assert.ok(
    affectsDraft(
      "automation_reloaded",
      {},
      new Draft(
        draft.home,
        { kind: "automation", id: "automation.hall" },
        item,
      ),
    ),
  );
});
