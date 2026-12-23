import { useDutch } from "../../../dutch.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { studioHome } from "../../../../src/connection/home.ts";
import type { LocalDraft } from "../../../../src/editor/drafts/restore.ts";
import { draftGroups } from "../../../../src/editor/workspace/changes/model.ts";

function draft(fields: Partial<LocalDraft> = {}): LocalDraft {
  return {
    id: "opaque-digest",
    key: "stored-key",
    home: "https://kitchen.local:8123/",
    ref: { kind: "automation", id: "automation.lights" },
    dirty: false,
    ...fields,
  };
}

test("group by exact home and put the active home first without changing the input", () => {
  const studio = draft({ home: studioHome });
  const first = draft();
  const another = draft({ home: first.home + "nested/" });
  const found = [studio, another, first];
  const groups = draftGroups(found, another.home);
  assert.deepEqual(
    groups.map((g) => g.label),
    ["kitchen.local:8123 (2)", "kitchen.local:8123", "Studio Code Server"],
  );
  assert.equal(groups[0].children[0].entry, another);
  assert.deepEqual(found, [studio, another, first]);
  assert.deepEqual(draftGroups([]), []);
});

test("prioritize unconfirmed creation and unsaved buffers before staged edits", () => {
  const pending = draft({
    key: "new:opaque",
    creationPending: true,
    ref: { kind: "script", id: "Blueprint name" },
  });
  const dirty = draft({
    dirty: true,
    name: "Porch lights",
    hasOriginal: false,
  });
  const staged = draft({
    ref: { kind: "dashboard", id: "lights-overview" },
    name: "All lights",
  });
  const [group] = draftGroups([staged, dirty, pending]);
  const [a, b, c] = group.children;
  assert.deepEqual(
    group.children.map((item) => item.label),
    ["Blueprint name", "Porch lights", "All lights"],
  );
  assert.match(a.description, /^Creation unconfirmed.*New script/);
  assert.match(a.detail, /Check Home Assistant/);
  assert.match(b.description, /Unsaved.*Automation/);
  assert.match(b.detail, /automation.lights/);
  assert.match(b.detail, /No local original/);
  assert.match(c.description, /Kept as a draft.*Dashboard/);
  assert.doesNotMatch(c.detail, /original/);
});

test("keep credentials, opaque identifiers and control characters out of sidebar text", () => {
  const found = [
    draft({
      home: "https://hidden:password@example.org/private/?token=secret",
      key: "new:internal",
      ref: { kind: "script", id: "new:internal" },
    }),
    draft({
      home: "malformed:secret",
      name: "https://hidden:password@home/",
      ref: { kind: "script", id: "stored-key" },
    }),
    draft({ name: "  Hall\nlights\u202e " }),
  ];
  const groups = draftGroups(found);
  const visible = groups.flatMap(({ label, children }) => [
    label,
    ...children.flatMap((child) => [
      child.label,
      child.description,
      child.detail,
    ]),
  ]);
  assert.ok(visible.includes("example.org"));
  assert.ok(visible.includes("New script"));
  assert.ok(visible.includes("Halllights"));
  assert.doesNotMatch(
    visible.join(" "),
    /hidden|password|token|secret|private|internal|stored-key|opaque-digest|\u202e/,
  );
});

test("keep unsaved changes visible while creation remains unconfirmed", () => {
  const entry = draft({
    key: "new:opaque",
    creationPending: true,
    dirty: true,
    name: "Night light",
    ref: { kind: "script", id: "New script" },
  });
  const [item] = draftGroups([entry])[0].children;
  assert.equal(item.label, "Night light");
  assert.equal(
    item.description,
    "Creation unconfirmed · Unsaved changes · New script",
  );
  assert.doesNotMatch(item.detail, /Kept as a draft|original/);
});

test("prioritize unconfirmed creations, then changed and replaced originals before other drafts", () => {
  const pending = draft({
    id: "pending",
    key: "new:night",
    creationPending: true,
  });
  const local = draft({ id: "local", dirty: true, name: "A" });
  const changed = draft({ id: "changed", conflict: true, name: "B" });
  const replaced = draft({ id: "replaced", name: "C" });
  const [group] = draftGroups(
    [local, replaced, changed, pending],
    local.home,
    new Map([["replaced", "replaced"]]),
  );
  assert.deepEqual(
    group.children.map((row) => row.entry.id),
    ["pending", "changed", "replaced", "local"],
  );
  const [, b, c] = group.children;
  assert.equal(b.revisionState, "changed");
  assert.match(b.description, /Changed in Home Assistant · Kept as a draft/);
  assert.equal(c.revisionState, "replaced");
  assert.match(c.description, /Replaced in Home Assistant/);
  assert.match(c.detail, /different document/);
});

test("explicit checks replace stale conflict hints without claiming local edits are saved remotely", () => {
  const entry = draft({
    dirty: true,
    conflict: true,
    revision: "private-token",
  });
  const [current] = draftGroups(
    [entry],
    entry.home,
    new Map([[entry.id, "current"]]),
  )[0].children;
  assert.equal(current.revisionState, "current");
  assert.match(current.description, /Original unchanged · Unsaved changes/);
  assert.match(current.detail, /edits are local/);
  assert.doesNotMatch(current.detail, /private-token|saved to Home Assistant/);
  const [unknown] = draftGroups(
    [entry],
    entry.home,
    new Map([[entry.id, "unavailable"]]),
  )[0].children;
  assert.equal(unknown.revisionState, "unavailable");
  assert.match(unknown.description, /Check unavailable/);
  assert.doesNotMatch(unknown.description, /Changed in Home Assistant/);
});

test("hide revision state for inactive homes, disconnected drafts and new creations", () => {
  const entry = draft({ conflict: true });
  for (const [home, item] of [
    [studioHome, entry],
    [undefined, entry],
    [entry.home, draft({ key: "new:example" })],
  ] as const) {
    const [row] = draftGroups([item], home, new Map([[item.id, "replaced"]]))[0]
      .children;
    assert.equal(row.revisionState, undefined);
    assert.doesNotMatch(row.description, /Changed|Replaced/);
  }
});

test("only the connected home shows access issues and explicit checks take precedence", () => {
  const entry = draft({ accessIssue: "inaccessible", conflict: true });
  const [row] = draftGroups([entry], entry.home)[0].children;
  assert.equal(row.revisionState, "inaccessible");
  assert.match(row.description, /No longer editable/);
  assert.match(row.detail, /Duplicate this draft/);
  assert.doesNotMatch(row.detail, /deleted/i);
  assert.equal(
    draftGroups([entry], studioHome)[0].children[0].revisionState,
    undefined,
  );
  for (const state of [
    "current",
    "changed",
    "unavailable",
    "replaced",
  ] as const) {
    const [checked] = draftGroups(
      [entry],
      entry.home,
      new Map([[entry.id, state]]),
    )[0].children;
    assert.equal(checked.revisionState, state);
  }
});

test("recovery groups translate missing home labels without displaying malformed addresses", (context) => {
  useDutch(context);
  const groups = draftGroups([
    draft({ home: "invalid" }),
    draft({ home: "unknown" }),
  ]);
  assert.deepEqual(
    groups.map((group) => group.label),
    ["Onbekend huis", "Onbekend huis (2)"],
  );
});
