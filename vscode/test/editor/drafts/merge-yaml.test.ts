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
  assert.match(result, /lamp: on # default/);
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
