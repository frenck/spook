import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { pastedYaml } from "../../../../src/editor/yaml/paste/plan.ts";

// ¦ marks the cursor, « and » a selection.
function paste(
  marked: string,
  clipboard: string,
  kind: "automation" | "script" = "automation",
) {
  const text = marked.replace(/[¦«»]/g, "");
  const start = marked.search(/[¦«]/);
  const end = marked.includes("»") ? marked.indexOf("»") - 1 : start;
  const plan = pastedYaml({ text, kind }, { start, end }, clipboard);
  return plan && text.slice(0, plan.start) + plan.text + text.slice(plan.end);
}

const light = `- action: light.turn_on
  target:
    entity_id: light.hall
- delay: 1`;
const steps = light.replace(/^/gm, "  ");
const old = light.replace("action:", "service:");

for (const [name, cursor, clipboard] of [
  ["at the start of the line", "¦", light],
  ["on the right column", "  ¦", light],
  ["too deep", "      ¦", light],
  ["behind a dash", "  - ¦", light],
  ["the old name", "  ¦", old],
  ["indented where it came from", "  ¦", light.replace(/^/gm, "      ")],
  ["without the first indentation", "  ¦", light.replace(/\n/g, "\n    ")],
  ["the section around it", "  ¦", "action:\n" + old.replace(/^/gm, "  ")],
  ["the same without indentation", "  ¦", "actions:\n" + old],
  ["in a code block", "  ¦", "```yaml\n" + light + "\n```\n"],
  [
    "with hard spaces",
    "  ¦",
    light.replace(/^ +/gm, (s) => " ".repeat(s.length)),
  ],
  ["Windows newlines", "  ¦", light.replaceAll("\n", "\r\n")],
])
  test("steps land where they fit: " + name, () => {
    const before = "actions:\n  - delay: 5\n";
    const result = paste(before + cursor + "\nmode: single\n", clipboard);
    assert.equal(result, before + steps + "\nmode: single\n");
  });

test("a single step gets its dash, below its comment", () => {
  assert.equal(
    paste("actions:\n  ¦\n", "# Hall\nservice: light.turn_on\ndata:\n  a: 1"),
    "actions:\n  # Hall\n  - action: light.turn_on\n    data:\n      a: 1\n",
  );
});

test("an empty list in brackets opens up", () => {
  assert.deepEqual(parse(paste("actions: [¦]\nmode: single\n", old)!), {
    actions: parse(light),
    mode: "single",
  });
});

test("triggers and conditions have a place of their own", () => {
  const trigger = "platform: state\nentity_id: light.hall";
  assert.equal(
    paste("triggers:\n  ¦\nactions: []\n", trigger),
    "triggers:\n  - trigger: state\n    entity_id: light.hall\nactions: []\n",
  );
  assert.equal(
    paste("conditions:\n  ¦\nactions: []\n", "condition: state\nstate: x"),
    "conditions:\n  - condition: state\n    state: x\nactions: []\n",
  );
  // A trigger is not a step.
  assert.equal(paste("actions:\n  ¦\n", trigger), undefined);
});

test("nested steps keep to the closest level that fits", () => {
  const before = "actions:\n  - if: []\n    then:\n";
  assert.equal(
    paste(before + "¦\n", "- delay: 1"),
    before + "      - delay: 1\n",
  );
});

test("a whole automation replaces the draft", () => {
  const copied = `- id: "123"
  alias: Hall
  trigger:
    - platform: state
      entity_id: light.hall
  action:
    - service: light.turn_on
`;
  const expected = `alias: Hall
triggers:
  - trigger: state
    entity_id: light.hall
actions:
  - action: light.turn_on
`;
  assert.equal(paste("«alias: New\nactions: []\n»", copied), expected);
  assert.equal(paste("¦", copied), expected);
});

test("a named script loses its name", () => {
  assert.equal(
    paste(
      "¦",
      "hall:\n  alias: Hall\n  sequence:\n    - service: a.b",
      "script",
    ),
    "alias: Hall\nsequence:\n  - action: a.b\n",
  );
});

for (const [name, marked, clipboard] of [
  ["it fits already", "actions:\n  ¦\n", "- delay: 1"],
  ["prose", "actions:\n  ¦\n", "Note: this\nis text"],
  ["other YAML", "actions:\n  ¦\n", "views:\n  - title: x"],
  ["a line with text", "actions:\n  - delay: ¦\n", "- delay: 1\n- delay: 2"],
  ["a template", "actions:\n  - delay: >\n      ¦\n", "- delay: 1\n- delay: 2"],
  ["broken YAML", "actions:\n  ¦\n", "- delay: [1\n- x"],
  ["several automations", "¦", "- alias: a\n  action: []\n- alias: b"],
  ["a selected part", "actions:\n  «- delay: 1»\n", "service: a.b"],
])
  test("an ordinary paste does: " + name, () => {
    assert.equal(paste(marked, clipboard), undefined);
  });
