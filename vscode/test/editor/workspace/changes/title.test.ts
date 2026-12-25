import assert from "node:assert/strict";
import test from "node:test";

import { draftTitle } from "../../../../src/editor/workspace/changes/title.ts";

test("read only the root display field for each document kind", () => {
  const text = `alias: '  Kitchen: evening  '
title: Wall panel
actions:
  - alias: Inner
    data: {message: "{{ trigger.id }}"}
views:
  - title: Child`;
  assert.equal(draftTitle(text, "automation"), "Kitchen: evening");
  assert.equal(draftTitle(text, "script"), "Kitchen: evening");
  assert.equal(draftTitle(text, "dashboard"), "Wall panel");
  assert.equal(
    draftTitle("views: [{title: Child}]\nalias: Other", "dashboard"),
    undefined,
  );
  assert.equal(
    draftTitle("actions: [{alias: Child}]\ntitle: Other", "automation"),
    undefined,
  );
  assert.equal(draftTitle("description: private_value", "script"), undefined);
});

test("sanitize control and icon syntax and bound the rendered name", () => {
  assert.equal(
    draftTitle("alias: '  $(zap)Run\u202e now  '", "script"),
    "zap)Run now",
  );
  assert.equal(
    draftTitle("title: " + "x".repeat(160), "dashboard"),
    "x".repeat(120),
  );
  assert.equal(draftTitle("alias: '   '", "automation"), undefined);
});

test("skip indirect, templated, malformed, multiline and oversize drafts", () => {
  for (const text of [
    "alias: !secret private",
    "alias: '!secret private'",
    "alias: !!str private",
    "!custom {alias: private}",
    "alias: &name private",
    "name: &name private\nalias: *name",
    "alias: *unknown",
    "alias: public\n<<: {alias: private}",
    "alias: '{{ hidden }}'",
    "alias: '{% if hidden %}yes{% endif %}'",
    "alias: '{# hidden #}'",
    "alias: '[[[ return hidden ]]]'",
    "alias: true",
    "alias: 1",
    "alias: [private]",
    "- alias: private",
    "alias: private\nalias: other",
    "alias: private\nsequence: [",
    "alias: first\n---\nalias: second",
    "alias: first\n  second",
    "alias: 'first\n  second'",
    'alias: "first\\nsecond"',
    "alias: >-\n  first",
    "alias: |\n  first",
    "alias: large\n#" + "x".repeat(256_000),
  ])
    assert.equal(draftTitle(text, "automation"), undefined, text.slice(0, 40));
});
