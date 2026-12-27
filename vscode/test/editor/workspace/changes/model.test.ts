import assert from "node:assert/strict";
import test from "node:test";

import { studioHome } from "../../../../src/connection/home.ts";
import type { LocalDraft } from "../../../../src/editor/drafts/restore.ts";
import { draftGroups } from "../../../../src/editor/workspace/changes/model.ts";
import type { RevisionState } from "../../../../src/editor/workspace/changes/revisions.ts";
import { useDutch } from "../../../dutch.ts";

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

const now = Date.parse("2026-12-23T12:00:00");
const day = 86_400_000;

function answered(id: string, state: RevisionState, at = now) {
  return new Map([[id, { state, at }]]);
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

test("say how far each draft is", () => {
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
  const [c, a, b] = group.children;
  assert.deepEqual(
    group.children.map((item) => item.label),
    ["All lights", "Blueprint name", "Porch lights"],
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

test("the newest edit comes first, and a draft without a time comes last", () => {
  const found = [
    draft({ id: "unknown", name: "A", conflict: true }),
    draft({ id: "month", name: "B", edited: now - 40 * day }),
    draft({ id: "today", name: "C", edited: now - 60_000 }),
    draft({ id: "weeks", name: "D", edited: now - 22 * day, dirty: true }),
    draft({ id: "other", name: "Other unknown" }),
  ];
  const [group] = draftGroups(
    found,
    found[0].home,
    answered("month", "replaced"),
    false,
    now,
  );
  assert.deepEqual(
    group.children.map(({ entry, description }) => [entry.id, description]),
    [
      ["today", "1 minute ago · Kept as a draft · Automation"],
      ["weeks", "3 weeks ago · Unsaved changes · Automation"],
      [
        "month",
        "1 month ago · Replaced in Home Assistant · Kept as a draft · Automation",
      ],
      ["unknown", "Changed in Home Assistant · Kept as a draft · Automation"],
      ["other", "Kept as a draft · Automation"],
    ],
  );
});

test("the hover keeps the edit, the original and the question to the home apart", () => {
  const entry = draft({ name: "Porch", edited: now - 21 * day });
  const answers = answered(entry.id, "current", now - 3_600_000);
  const [row] = draftGroups([entry], entry.home, answers, false, now)[0]
    .children;
  const lines = row.detail.replaceAll("\u202f", " ").split("\n");
  assert.ok(lines.includes("Last edited: Dec 2, 2026, 12:00 PM"));
  assert.ok(
    lines.includes(
      "Home Assistant still has the version this draft started from. Your edits are local.",
    ),
  );
  assert.ok(lines.includes("Spook last asked the home at 11:00 AM."));
  assert.match(row.spoken, /^Last edited: 3 weeks ago · Original unchanged/);
});

test("an unknown time stays unknown, and so does one that is still to come", () => {
  for (const edited of [undefined, now + 3_600_000]) {
    const entry = draft({ name: "Porch", edited });
    const [row] = draftGroups([entry], entry.home, undefined, false, now)[0]
      .children;
    assert.equal(row.description, "Kept as a draft · Automation");
    assert.doesNotMatch(row.detail, /Last edited|asked/);
  }
});

test("an answer from before a lost connection is not how it is now", () => {
  const entry = draft({ name: "Porch", conflict: true });
  const answers = answered(entry.id, "current", now - 3_600_000);
  const other = draft({ id: "other", home: "https://attic.local/" });
  const groups = draftGroups([other, entry], entry.home, answers, true, now);
  assert.equal(groups[0].home, entry.home, "The home keeps its place");
  const [row] = groups[0].children;
  assert.equal(row.revisionState, undefined);
  assert.equal(row.description, "Kept as a draft · Automation");
  assert.match(
    row.detail,
    /last asked the home at 11:00\sAM\. The answer was: Original unchanged\./,
  );
  assert.doesNotMatch(row.detail, /still has the version/);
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
    answered(entry.id, "current"),
  )[0].children;
  assert.equal(current.revisionState, "current");
  assert.match(current.description, /Original unchanged · Unsaved changes/);
  assert.match(current.detail, /edits are local/);
  assert.doesNotMatch(current.detail, /private-token|saved to Home Assistant/);
  const [unknown] = draftGroups(
    [entry],
    entry.home,
    answered(entry.id, "unavailable"),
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
    const [row] = draftGroups([item], home, answered(item.id, "replaced"))[0]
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
      answered(entry.id, state),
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
