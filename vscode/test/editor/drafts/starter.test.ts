import assert from "node:assert/strict";
import test from "node:test";

import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import { starter } from "../../../src/editor/drafts/starter.ts";
import { useDutch } from "../../dutch.ts";

test("blank drafts select a title and start without executable actions", () => {
  for (const kind of ["automation", "script", "dashboard"] as const) {
    const { text, start, end, label } = starter(kind);
    assert.equal(label, "New " + kind);
    assert.equal(text.slice(start, end), kind === "dashboard" ? "Home" : label);
    const config = parseDraft(text, kind);
    if (kind === "dashboard")
      assert.deepEqual(config, { views: [{ title: "Home", cards: [] }] });
    else if (kind === "script")
      assert.deepEqual(config, {
        alias: label,
        description: "",
        sequence: [],
        mode: "single",
      });
    else
      assert.deepEqual(config, {
        alias: label,
        description: "",
        triggers: [],
        conditions: [],
        actions: [],
        mode: "single",
      });
  }
});

test("copies change only top-level alias and startup state, keeping local edits and CRLF", () => {
  const text = `# settings
initial_state: true # enabled
alias: 'Hall: lights' # title
description: |-
  initial_state: true
  alias: unchanged
actions:
  - alias: "do not change"
    action: light.turn_on
    data: {brightness_pct: 10}
`.replaceAll("\n", "\r\n");
  const copy = starter("automation", { text, name: "automation.old" });
  assert.equal(
    copy.text,
    text.replace("true", "false").replace("Hall: lights", "Hall: lights copy"),
  );
  assert.equal(copy.text.slice(copy.start, copy.end), "Hall: lights copy");
  assert.equal(copy.label, "Hall lights copy");
});

test("keep existing scalars and add missing top-level keys, including flow maps", () => {
  for (const text of [
    "---\r\n  alias: Evening\r\n  actions: []",
    "alias: >- # name\n  Evening\nactions: []\n",
    '{alias: "Evening", actions: []}',
    "actions: []\n",
    "{actions: []}",
  ]) {
    const copy = starter("automation", { text, name: "Evening" });
    assert.deepEqual(parseDraft(copy.text), {
      alias: "Evening copy",
      initial_state: false,
      actions: [],
    });
    assert.equal(copy.text.slice(copy.start, copy.end), "Evening copy");
    if (text.includes("# name"))
      assert.ok(copy.text.includes("alias: >- # name\n  Evening copy\n"));
  }
});

test("preserve block scalar style, comments and trailing line breaks", () => {
  const text = "alias: | # name\n  Evening\nsequence: []\n";
  const copy = starter("script", { text, name: "Evening" });
  assert.equal(copy.text, text.replace("Evening", "Evening copy"));
  assert.equal(copy.text.slice(copy.start, copy.end), "Evening copy");
});

test("scripts keep their arguments and dashboards keep the exact YAML", () => {
  const text = "# script\nsequence: []\n";
  const script = starter("script", { text, name: "Hall / Night #1" });
  assert.deepEqual(parseDraft(script.text, "script"), {
    alias: "Hall / Night #1 copy",
    sequence: [],
  });
  assert.equal(script.label, "Hall Night 1 copy");
  const dashboard = "views:\n  - title: 'Home' # UI\n    cards: []\n";
  const copy = starter("dashboard", {
    text: dashboard,
    name: "../test\\panel",
  });
  assert.equal(copy.text, dashboard);
  assert.equal(copy.label, "test panel copy");
});

test("refuse unsafe or ambiguous transformations", () => {
  for (const text of [
    "alias: [wrong]",
    "alias: one\nalias: two",
    "alias: &title Hall\ndescription: *title",
    "id: abc\nactions: []",
    "initial_state: {unexpected: true}",
    "initial_state: |\n  true",
    "actions: [",
  ])
    assert.throws(() => starter("automation", { text, name: "Unsafe" }), text);
});

test("scene starters select the name and copies preserve entity settings and comments", () => {
  const blank = starter("scene");
  assert.equal(blank.text.slice(blank.start, blank.end), "New scene");
  assert.deepEqual(parseDraft(blank.text, "scene"), {
    name: "New scene",
    entities: {},
  });
  const text =
    "name: 'Movie night' # title\nicon: mdi:movie\nentities:\n  light.hall:\n    state: 'on'\n    brightness: 17\n";
  const copy = starter("scene", { text, name: "scene.movie" });
  assert.equal(copy.text, text.replace("Movie night", "Movie night copy"));
  assert.equal(copy.text.slice(copy.start, copy.end), "Movie night copy");
  assert.equal(copy.label, "Movie night copy");
});

test("Dutch drafts select the translated title and preserve literal YAML when copying", (context) => {
  useDutch(context);
  const draft = starter("automation");
  assert.equal(
    draft.text.slice(draft.start, draft.end),
    "Nieuwe automatisering",
  );
  const copy = starter("automation", {
    name: "Evening",
    text: "alias: 'Evening' # keep\nactions: []\n",
  });
  assert.equal(copy.label, "Evening kopie");
  assert.match(copy.text, /alias: 'Evening kopie' # keep/);
  assert.equal(parseDraft(copy.text, "automation").initial_state, false);
});
