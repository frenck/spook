import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  type Block,
  selectedSteps,
  wrapSteps,
} from "../../../../src/editor/automations/wrap/steps.ts";

// « and » mark the selection, ¦ where the cursor ends up.
function select(marked: string, kind: "automation" | "script" = "automation") {
  const from = marked.indexOf("«");
  const to = marked.indexOf("»") - 1;
  const text = marked.replace("«", "").replace("»", "");
  return { text, steps: selectedSteps(text, kind, from, to) };
}

function wrap(marked: string, block: Block) {
  const { text, steps } = select(marked);
  assert.ok(steps);
  const { head, tail, condition } = wrapSteps(steps, block);
  const cursor = condition ? "¦" : "";
  return (
    text.slice(0, steps.start) + head + cursor + tail + text.slice(steps.end)
  );
}

const steps = `actions:
  - delay: 1
  - «action: light.turn_on
    data:
      text: |
        one

        two
  - delay: 2» # two
  - delay: 3
mode: single
`;

test("steps move into the then of an if", () => {
  const wrapped = wrap(steps, "if");
  assert.equal(
    wrapped,
    `actions:
  - delay: 1
  - if:
      - ¦
    then:
      - action: light.turn_on
        data:
          text: |
            one

            two
      - delay: 2 # two
  - delay: 3
mode: single
`,
  );
  const [, block] = parse(wrapped.replace("¦", "a")).actions;
  const original = parse(steps.replace(/[«»]/g, "")).actions;
  assert.deepEqual(block, { if: ["a"], then: original.slice(1, 3) });
});

test("steps move into a choice", () => {
  const { actions } = parse(wrap(steps, "choose").replace("¦", "a"));
  const original = parse(steps.replace(/[«»]/g, "")).actions;
  assert.deepEqual(actions[1], {
    choose: [{ conditions: ["a"], sequence: original.slice(1, 3) }],
  });
});

test("steps run next to each other", () => {
  const { actions } = parse(wrap(steps, "parallel"));
  const original = parse(steps.replace(/[«»]/g, "")).actions;
  assert.deepEqual(actions[1], { parallel: original.slice(1, 3) });
});

test("the cursor alone takes the closest step", () => {
  const nested = "actions:\n  - if: []\n    then:\n      - delay: «»1\n";
  assert.equal(select(nested).steps?.indent, 6);
  const outer = "actions:\n  - i«»f: []\n    then:\n      - delay: 1\n";
  assert.equal(select(outer).steps?.indent, 2);
});

test("a selection over two levels takes the outer steps", () => {
  const { steps } = select(
    "actions:\n  - if: []\n    then:\n      - del«ay: 1\n  - del»ay: 2\n",
  );
  assert.equal(steps?.indent, 2);
  assert.equal(steps?.rows.length, 2);
});

for (const [name, text] of [
  ["a trigger", "triggers:\n  - trigger: «»state\nactions:\n  - delay: 1"],
  ["steps in brackets", "actions: [{delay: «»1}]"],
  [
    "action data",
    "actions:\n  - action: a.b\n    data:\n      - delay: 1\nx: «»1",
  ],
  ["a blueprint", "use_blueprint:\n  path: a.yaml\nactions:\n  - delay: «»1"],
  ["an anchor", "actions: &a\n  - delay: «»1"],
  [
    "a list on the dash",
    "actions:\n  - parallel:\n    - - delay: 1\n      - «»x: 1",
  ],
  ["broken YAML", "actions:\n  - delay: «»1\n x: 1"],
])
  test("nothing to wrap: " + name, () => {
    const { steps } = select(text);
    // The step around a nested list can still be wrapped as a whole.
    assert.ok(!steps || (name === "a list on the dash" && steps.indent < 7));
  });
