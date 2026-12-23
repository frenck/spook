import assert from "node:assert/strict";
import test from "node:test";
import {
  Draft,
  render,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import {
  accessIssue,
  affectsDraft,
} from "../../../src/editor/drafts/incoming.ts";

const home = "https://home.example/";
const item: ManagedDocument = {
  ownership: "managed",
  config: { alias: "Light" },
  revision: "A",
  key: "light",
};
const changed = { ...item, revision: "B", config: { alias: "Room" } };
function open() {
  return new Draft(home, { kind: "script", id: "script.renamed" }, item);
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
  assert.equal(affectsDraft("scene_reloaded", {}, draft), false);
  assert.ok(
    affectsDraft(
      "scene_reloaded",
      {},
      new Draft(draft.home, { kind: "scene", id: "scene.hall" }, item),
    ),
  );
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

test("registry changes match current and previous entity IDs, not storage keys", () => {
  for (const kind of ["automation", "script"] as const) {
    const id = kind + ".hall";
    const draft = new Draft(home, { kind, id }, item);
    const changed = (data: unknown) =>
      affectsDraft("entity_registry_updated", { data }, draft);
    assert.ok(changed({ action: "remove", entity_id: id }));
    assert.ok(changed({ entity_id: id, old_entity_id: kind + ".old" }));
    assert.ok(changed({ entity_id: kind + ".other", old_entity_id: id }));
    assert.equal(changed({ entity_id: kind + "." + item.key }), false);
    assert.equal(changed(null), false);
  }
  const dashboard = new Draft(home, { kind: "dashboard", id: "light" }, item);
  assert.equal(
    affectsDraft(
      "entity_registry_updated",
      { data: { entity_id: "light" } },
      dashboard,
    ),
    false,
  );
});

test("only disappearance of the draft entity merits a read on state changes", () => {
  const draft = open();
  const changed = (entity_id: string, new_state: unknown) =>
    affectsDraft("state_changed", { data: { entity_id, new_state } }, draft);
  assert.ok(changed(draft.ref.id, null));
  assert.equal(changed("script.other", null), false);
  assert.equal(changed(draft.ref.id, undefined), false);
  assert.equal(changed(draft.ref.id, { state: "off" }), false);
});

test("only explicit document access errors signal replacement or lost access", () => {
  const issue = (code: string) =>
    accessIssue(Object.assign(new Error(), { code }));
  assert.equal(issue("document_replaced"), "replaced");
  assert.equal(issue("not_editable"), "inaccessible");
  assert.equal(issue("not_found"), "inaccessible");
  for (const code of [
    "timeout",
    "disconnected",
    "storage_error",
    "conflict",
    "error",
  ])
    assert.equal(issue(code), undefined);
  for (const error of [null, undefined, "not_found", new Error("not_editable")])
    assert.equal(accessIssue(error), undefined);
});
