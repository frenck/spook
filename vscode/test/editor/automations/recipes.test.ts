import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import {
  idPosition,
  recipePosition,
} from "../../../src/editor/automations/recipes.ts";

function snippet(source: string, kind: "script" | "automation" = "automation") {
  const cursor = source.indexOf("|");
  return recipePosition(source.replace("|", ""), cursor, kind);
}

test("scope trigger, condition and action snippets to real lists", () => {
  assert.equal(
    snippet("triggers:\n  - st|")?.recipes[0].label,
    "State trigger",
  );
  assert.equal(
    snippet("conditions:\n  |")?.recipes[0].label,
    "State condition",
  );
  assert.equal(
    snippet("actions:\n  - choose:\n      - conditions:\n          - |")
      ?.recipes[0].label,
    "State condition",
  );
  assert.equal(
    snippet("- alias: test\n  action:\n    - |")?.recipes[0].label,
    "Perform action",
  );
  assert.equal(
    snippet("automation:\n  - triggers:\n      - |")?.recipes[0].label,
    "State trigger",
  );
  assert.equal(
    snippet(
      "hall:\n  sequence:\n    - wait_for_trigger:\n        - |",
      "script",
    )?.recipes[0].label,
    "State trigger",
  );
  assert.equal(
    snippet(
      "sequence:\r\n  - repeat:\r\n      sequence:\r\n        - |\r\n",
      "script",
    )?.recipes[0].label,
    "Perform action",
  );
});

test("snippets never turn nested data or existing rows into new steps", () => {
  for (const source of [
    "actions:\n  - action: test.test\n    data:\n      actions:\n        - |",
    "actions:\n  - |\n    target: {}",
    "actions:\n  - ac|tion: light.turn_on",
    "actions:\n  - | # note",
    "use_blueprint: {}\nactions:\n  - |",
    "description: >\n  actions:\n    - |",
    "actions:\n  - action: light.turn_on\n    |",
  ])
    assert.equal(snippet(source), undefined, source);
});

test("every recipe inserts one valid YAML row with editable tab stops", () => {
  for (const section of ["actions", "conditions", "triggers"]) {
    const text = section + ":\n  - ";
    const target = recipePosition(text, text.length, "automation")!;
    for (const recipe of target.recipes) {
      assert.match(recipe.snippet, /\$\{1[:|]/);
      const expanded = recipe.snippet
        .replace(/\$\{\d+:([^}]+)\}/g, "$1")
        .replace(/\$\{\d+\|([^,]+),[^}]+\}/g, "$1")
        .replaceAll("\n", "\n  ");
      const rows = parse(text.slice(0, target.start) + expanded)[section];
      assert.equal(rows.length, 1, recipe.label);
      assert.ok(rows[0] && typeof rows[0] === "object", recipe.label);
    }
  }
});

function generate(
  text: string,
  managed = false,
  kind: "automation" | "script" = "automation",
) {
  const target = idPosition(text, text.indexOf("id:"), kind, managed);
  return (
    target &&
    text.slice(0, target.offset) +
      target.prefix +
      "generated" +
      text.slice(target.offset)
  );
}

test("generate an ID only in an empty field and keep comments and quotes", () => {
  assert.equal(
    generate("- id:\n  alias: Hall"),
    "- id: generated\n  alias: Hall",
  );
  assert.equal(generate("id: # note\r\n"), "id: generated # note\r\n");
  assert.equal(
    generate("triggers:\n  - id: '' # note\n    trigger: state", true),
    "triggers:\n  - id: 'generated' # note\n    trigger: state",
  );
  assert.equal(
    generate(
      'sequence:\n  - wait_for_trigger:\n      - id: ""',
      true,
      "script",
    ),
    'sequence:\n  - wait_for_trigger:\n      - id: "generated"',
  );
});

test("never overwrite existing, managed, unrelated or ambiguous IDs", () => {
  assert.equal(generate("id: ", true), undefined);
  assert.equal(generate("id: ", false, "script"), undefined);
  for (const text of [
    "id: abc",
    "id: 'abc'",
    "id: null",
    "id: 0",
    "id: \n  existing",
    "id: \nid: other",
    "actions:\n  - action: test.test\n    data:\n      id: ",
    "conditions:\n  - condition: trigger\n    id: ",
    "description: >\n  id: ",
    "# id: ",
  ])
    assert.equal(generate(text), undefined, text);
});

test("use the owning domain inside a mixed package", () => {
  const text =
    "automation kitchen:\n  - id: \n    actions: []\nscript:\n  hall:\n    sequence:\n      - ";
  assert.ok(idPosition(text, text.indexOf("id:"), "package", false));
  assert.equal(
    recipePosition(text, text.length, "package")?.recipes[0].label,
    "Perform action",
  );
  const unrelated = "sensor:\n  - id: ";
  assert.equal(
    idPosition(unrelated, unrelated.length, "package", false),
    undefined,
  );
});
