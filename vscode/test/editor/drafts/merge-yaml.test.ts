import assert from "node:assert/strict";
import test from "node:test";

import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import { mergeYaml } from "../../../src/editor/drafts/merge-yaml.ts";

test("patch nested fields without losing local comments, quotes or block strings", () => {
  const text =
    "# night\nalias: 'Lights'\ndescription: |\n  Before\nvariables:\n  lamp: off # default\n  old: true\n";
  const config = {
    alias: "Lights",
    description: "Before\n",
    variables: { lamp: "on", level: null },
    actions: [{ action: "light.turn_on" }],
  };
  const result = mergeYaml(text, "automation", config);
  assert.deepEqual(parseDraft(result), config);
  assert.match(result, /# night\nalias: 'Lights'/);
  assert.match(result, /description: \|/);
  assert.match(result, /lamp: "on" # default/);
});
test("no edits preserve exact bytes, even without a final newline", () => {
  const text = "id: 'yes'\nviews: []";
  assert.equal(
    mergeYaml(text, "dashboard", parseDraft(text, "dashboard")),
    text,
  );
});
test("replace an entire sequence and keep string values distinct from booleans", () => {
  const config = { sequence: [{ action: "script.second" }], enabled: "true" };
  assert.deepEqual(
    parseDraft(mergeYaml("sequence: []\nenabled: true\n", "script", config)),
    config,
  );
});

test("move variable pairs with their local quotes and comments as dependencies change", () => {
  const text =
    "alias: 'Local'\nvariables:\n  result: '{{ source }}' # output\n  source: 1 # input\n";
  const config = {
    alias: "Local",
    variables: { source: 1, result: "{{ source }}" },
  };
  const merged = mergeYaml(text, "automation", config);
  assert.equal(
    merged,
    "alias: 'Local'\nvariables:\n  source: 1 # input\n  result: '{{ source }}' # output\n",
  );
  assert.equal(mergeYaml(merged, "automation", config), merged);
});

test("insert a new dependency before its consumer and handle nested sequence order", () => {
  const text =
    "trigger_variables: {result: '{{ source }}', old: 1}\nactions:\n  - variables: {y: '{{ x }}', x: 1}\n";
  const config = {
    trigger_variables: { source: 1, result: "{{ source }}" },
    actions: [{ variables: { x: 1, y: "{{ x }}" } }],
  };
  const result = mergeYaml(text, "automation", config);
  assert.equal(JSON.stringify(parseDraft(result)), JSON.stringify(config));
});

test("merge next to and into text of only spaces, tabs and line breaks", () => {
  const text = "alias: Local\ndescription: |2+\n\n    \t\nactions: []\n";
  const { description } = parseDraft(text);
  assert.equal(description, "\n  \t\n");
  const config = { alias: " \n  \n", description, actions: [] };
  assert.deepEqual(parseDraft(mergeYaml(text, "automation", config)), config);
});
