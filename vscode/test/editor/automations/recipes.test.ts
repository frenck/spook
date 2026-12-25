import assert from "node:assert/strict";
import test from "node:test";

import { parse, parseDocument } from "yaml";

import {
  emptyRecipePosition,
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

test("start managed documents, file lists and keyed scripts with editable defaults", () => {
  function insert(
    text: string,
    kind: "automation" | "script" | "package",
    managed = false,
  ) {
    const target = recipePosition(text, text.length, kind, managed)!;
    const indent = text.slice(text.lastIndexOf("\n") + 1, target.start);
    const body = target.recipes[0].snippet
      .replace(/\$\{\d+:([^}]+)\}/g, "$1")
      .replaceAll("\n", "\n" + indent);
    return parse(text.slice(0, target.start) + body);
  }
  const automation = insert("new", "automation", true);
  assert.equal("initial_state" in automation, false);
  assert.equal(automation.triggers[0].trigger, "state");
  assert.deepEqual(insert("- ne", "automation"), [automation]);
  assert.deepEqual(insert("automation kitchen:\n  - ", "package"), {
    "automation kitchen": [automation],
  });
  assert.deepEqual(
    recipePosition("", 0, "script", false)?.recipes.map((item) => item.label),
    ["New script with ID"],
  );
  assert.deepEqual(
    recipePosition("", 0, "script", true)?.recipes.map((item) => item.label),
    ["New script"],
  );
  const script = insert("", "script", true);
  assert.equal(script.sequence[0].action, "light.turn_on");
  assert.deepEqual(insert("new", "script"), { hall_lights: script });
  assert.deepEqual(
    insert("script:\n  other:\n    sequence: []\n  ", "package").script
      .hall_lights,
    script,
  );
});

test("document recipes respect ownership and existing keys", () => {
  for (const [source, kind, managed] of [
    ["- ", "automation", true],
    ["sequence:\n  - action: test.test\n    data:\n      ", "script", false],
    ["hall_lights:\n  sequence: []\n", "script", false],
    ["sensor:\n  ", "package", false],
    ["script:\n  ", "script", true],
    ["alias: Hall\n", "script", false],
  ] as const)
    assert.equal(
      recipePosition(source, source.length, kind, managed),
      undefined,
      source,
    );
});

test("a file that was read already gives the same snippets on every line", () => {
  const read = (text: string) =>
    parseDocument(text, { stringKeys: true, logLevel: "error" });
  const automations = `- alias: Hall
  triggers: []
  actions:
    - action: light.turn_on
      data:
        actions:
          - own: data
    - if: []
      then:
        - delay: 1
  description: >
    actions:

    - not a step
- alias: Kitchen
  actions:
  - delay: 1
- use_blueprint: {path: a.yaml}
`;
  const scripts = `hall:
  sequence:
    - delay: 1
  fields:
    lamp:
kitchen:
  sequence: []
`;
  const inside = (text: string) => text.replace(/^(?=.)/gm, "  ");
  const both =
    "automation:\n" + inside(automations) + "script:\n" + inside(scripts);

  let found = 0;
  for (const [kind, file] of [
    ["automation", automations],
    ["script", scripts],
    ["package", both],
  ] as const) {
    const lines = file.split("\n");
    for (let line = 0; line <= lines.length; line++)
      for (let indent = 0; indent <= 10; indent++)
        for (const typed of ["- de", "- ", "de", ""]) {
          const before = [...lines.slice(0, line), " ".repeat(indent) + typed];
          const cursor = before.join("\n").length;
          const text = [...before, ...lines.slice(line)].join("\n");
          const expected = recipePosition(text, cursor, kind);
          assert.deepEqual(
            recipePosition(text, cursor, kind, false, read(text)),
            expected,
            text.slice(0, cursor),
          );
          if (expected) found++;
        }
  }
  assert.ok(found > 50);
});

test("offer common patterns in their own sections", () => {
  for (const [section, labels] of Object.entries({
    triggers: [
      "Template trigger",
      "Time pattern trigger",
      "Conversation trigger",
      "Event trigger",
    ],
    conditions: ["Time condition", "Sun condition", "Logical condition"],
    actions: ["Wait for template", "If then else", "Parallel actions"],
  })) {
    const options = snippet(section + ":\n  - |")!.recipes.map(
      (recipe) => recipe.label,
    );
    for (const label of labels) assert.ok(options.includes(label), label);
  }
});

test("trigger ID conditions use a quoted implicit ID only in automation branches", () => {
  const label = "Trigger ID condition";
  const text = "actions:\n  - if:\n      - tri";
  const target = recipePosition(text, text.length, "automation")!;
  assert.equal(text.slice(target.start, target.end), "- tri");
  const recipe = target.recipes.find((item) => item.label === label)!;
  assert.deepEqual(parse(recipe.snippet.replace("${1:0}", "0")), [
    { condition: "trigger", id: "0" },
  ]);
  for (const [prefix, expected] of [
    ["automation:\n  - actions:", true],
    ["script:\n  hall:\n    sequence:", false],
  ] as const) {
    const source = prefix + "\n      - if: []";
    const options = emptyRecipePosition(source, source.length, "package")!;
    assert.equal(
      options.recipes.some((item) => item.label === label),
      expected,
    );
  }
});

test("repeat recipes have finite waits and bounded loops in script sequences", () => {
  const text = "sequence: [] # keep\r\nmode: single";
  const target = emptyRecipePosition(text, text.indexOf("]"), "script")!;
  function repeat(label: string) {
    const recipe = target.recipes.find((item) => item.label === label)!;
    const yaml =
      text.slice(0, target.start) +
      recipe.snippet.replace(/\$\{\d+:([^}]+)\}/g, "$1") +
      text.slice(target.end);
    assert.ok(yaml.startsWith("sequence: # keep\r\n  - repeat:"));
    assert.equal(parse(yaml).mode, "single");
    return parse(yaml).sequence[0].repeat;
  }
  const each = repeat("Repeat for each");
  assert.equal(each.for_each.length, 2);
  assert.match(each.sequence[0].wait_template, /repeat\.item/);
  assert.equal(each.sequence[0].timeout, "00:01:00");
  assert.equal(each.sequence[0].continue_on_timeout, false);
  for (const [key, bound] of [
    ["while", "and repeat.index <= 3"],
    ["until", "or repeat.index >= 3"],
  ]) {
    const loop = repeat("Repeat " + key);
    assert.ok(loop[key][0].value_template.includes(bound));
    assert.equal(loop.sequence[0].delay, "00:00:05");
  }
});

test("single-document recipes preserve headings and commented examples", () => {
  const header = "# Hallway 🌙\r\n  # example: {}\r\n";
  const footer = "\r\n# More notes";
  const text = header + "ne" + footer;
  for (const kind of ["automation", "script"] as const) {
    const target = recipePosition(text, header.length + 2, kind, true)!;
    assert.equal(target.recipes[0].label, "New " + kind);
    assert.equal(text.slice(0, target.start), header);
    assert.equal(text.slice(target.end), footer);
    const existing = "alias: Existing # keep\n";
    assert.equal(
      recipePosition(existing, existing.length, kind, true),
      undefined,
    );
  }
});

test("offer recipes in inline Home Assistant packages without reading arbitrary nested data", () => {
  const base = "homeassistant:\n  packages:\n    hall:\n      ";
  for (const [section, label] of [
    ["automation entry:\n        - triggers:\n            - ", "State trigger"],
    ["automation:\n        - ", "New automation"],
    ["script:\n        ", "New script with ID"],
    [
      "script:\n        lights:\n          sequence:\n            - ",
      "Perform action",
    ],
  ]) {
    const text = base + section;
    assert.equal(
      recipePosition(text, text.length, "package")?.recipes[0].label,
      label,
    );
    const unrelated = text.replace("homeassistant:", "custom:");
    assert.equal(
      recipePosition(unrelated, unrelated.length, "package"),
      undefined,
    );
  }
});

test("populate empty draft lists with tab stops, preserving inline comments and CRLF", () => {
  const text =
    "alias: Hall\r\ntriggers:  [ ]  # keep\r\nconditions: []\r\nactions: []";
  for (const token of ["triggers", ":", "[", "]", "] "]) {
    const offset = text.indexOf(token, text.indexOf("triggers")) + token.length;
    const target = emptyRecipePosition(text, offset, "automation")!;
    assert.equal(text.slice(target.start, target.end), "  [ ]  # keep");
    assert.equal(target.recipes[0].label, "State trigger");
    assert.equal(
      target.recipes[0].snippet,
      '  # keep\r\n  - trigger: state\r\n    entity_id: ${1:binary_sensor.motion}\r\n    to: "${2:on}"',
    );
  }
  assert.equal(
    emptyRecipePosition(text, text.indexOf("keep"), "automation"),
    undefined,
  );
  assert.equal(
    emptyRecipePosition(text, text.indexOf("conditions"), "automation")
      ?.recipes[0].label,
    "State condition",
  );
  assert.equal(
    emptyRecipePosition(text, text.length, "automation")?.recipes[0].label,
    "Perform action",
  );
  const script = "sequence: [] # ${1} \\path";
  assert.ok(
    emptyRecipePosition(
      script,
      script.indexOf("]"),
      "script",
    )?.recipes[0].snippet.startsWith(" # \\${1\\} \\\\path\n  - action:"),
  );
});

test("indent empty-list recipes relative to the parent line inside branches and packages", () => {
  for (const [text, kind, expected] of [
    ["sequence: []", "script", "  - action:"],
    ["sequence:\n  - if: []", "script", "      - condition:"],
    [
      "actions:\n  - repeat:\n      sequence: []",
      "automation",
      "        - action:",
    ],
    ["- triggers: []", "automation", "    - trigger:"],
    [
      "automation hall:\n  - actions:\n      - wait_for_trigger: []",
      "package",
      "          - trigger:",
    ],
    ["script:\n  hall:\n    sequence: []", "package", "      - action:"],
  ] as const) {
    const target = emptyRecipePosition(text, text.length, kind)!;
    assert.equal(text.slice(target.start, target.end), " []");
    const indent = text.split("\n").at(-1)!.match(/^ */)![0];
    const expanded = target.recipes[0].snippet
      .replace(/\$\{\d+:([^}]+)\}/g, "$1")
      .replaceAll("\n", "\n" + indent);
    assert.ok(expanded.startsWith("\n" + expected), text);
    parse(text.slice(0, target.start) + expanded);
  }
});

test("leave nonempty, unrelated and ambiguous list lookalikes alone", () => {
  for (const text of [
    "actions: [one]",
    "actions: []\nactions: []",
    "actions: &shared []",
    "actions: [] # comment",
    "actions:\n  - action: demo.test\n    data:\n      conditions: []",
    "variables:\n  actions: []",
    "use_blueprint: {}\nactions: []",
    "description: |\n  triggers: []",
    "sequence: []",
    "actions: [] trailing",
  ])
    assert.equal(
      emptyRecipePosition(text, text.length, "automation"),
      undefined,
      text,
    );
  const text = "sensor:\n  actions: []";
  assert.equal(emptyRecipePosition(text, text.length, "package"), undefined);
});
