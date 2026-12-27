import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { parse } from "yaml";

import {
  movedToScript,
  scriptId,
  scriptInputs,
} from "../../../../src/editor/automations/wrap/script.ts";
import { selectedSteps } from "../../../../src/editor/automations/wrap/steps.ts";

// « and » mark the selection.
function plan(marked: string) {
  const text = marked.replace("«", "").replace("»", "");
  const to = marked.indexOf("»") - 1;
  const steps = selectedSteps(text, "automation", marked.indexOf("«"), to);
  assert.ok(steps);
  return { steps, plan: scriptInputs(text, "automation", steps) };
}

test("the ID of a script follows from its name", () => {
  assert.equal(scriptId("Hall lights"), "hall_lights");
  assert.equal(scriptId("Café - 2"), "cafe_2");
  for (const name of ["", "Straße", "玄関", "Mum's", "1,000"])
    assert.equal(scriptId(name), undefined, name);
});

test("variables the steps use become inputs of the script", () => {
  const { steps, plan: result } = plan(
    `variables:
  room: hall
  unused: 1
actions:
  - «action: notify.send
    data:
      message: "{{ room }} at {{ now() }}"
  - delay: 1»
`,
  );
  assert.deepEqual(result, { inputs: ["room"] });
  const { script, call } = movedToScript(steps, "Tell me", "tell_me", ["room"]);
  assert.deepEqual(parse(script), {
    alias: "Tell me",
    fields: { room: { name: "room" } },
    sequence: [
      {
        action: "notify.send",
        data: { message: "{{ room }} at {{ now() }}" },
      },
      { delay: 1 },
    ],
    mode: "single",
  });
  assert.deepEqual(parse(call), [
    { action: "script.tell_me", data: { room: "{{ room }}" } },
  ]);
});

for (const [name, marked, expected] of [
  [
    "the trigger",
    'actions:\n  - «delay: "{{ trigger.id }}"»\n',
    { names: ["trigger"], why: "runtime" },
  ],
  [
    "a wait before them",
    'actions:\n  - wait_template: "{{ x }}"\n  - «delay: "{{ wait.remaining }}"»\n',
    { names: ["wait"], why: "runtime" },
  ],
  [
    "a result for later",
    'actions:\n  - «variables:\n      a: 1»\n  - delay: "{{ a }}"\n',
    { names: ["a"], why: "result" },
  ],
  [
    "the trigger, in a template with a name of its own",
    'actions:\n  - «delay: "{% set x = trigger.id %}{{ x }}"»\n',
    { names: ["trigger"], why: "runtime" },
  ],
  [
    "a wait that later steps look at",
    'actions:\n  - «wait_template: "{{ x }}"»\n  - delay: "{{ wait.remaining }}"\n',
    { names: ["wait"], why: "result" },
  ],
  [
    "a result a later template may read",
    'actions:\n  - «variables:\n      a: 1»\n  - delay: "{% set b = a %}{{ b }}"\n',
    { names: ["a"], why: "result" },
  ],
  [
    "a stop",
    "actions:\n  - «if: []\n    then:\n      - stop: Done»\n",
    { names: ["stop"], why: "stop" },
  ],
] as const)
  test("steps have to stay for " + name, () => {
    assert.deepEqual(plan(marked).plan, expected);
  });

test("a variable in a template with names of its own is passed along", () => {
  const { plan: result } = plan(
    `variables:
  rooms: [hall]
  hint: rooms
actions:
  - «delay: "{% for room in rooms %}{{ room }} 'hint' {{ 'hint' }}{% endfor %}"»
`,
  );
  assert.deepEqual(result, { inputs: ["rooms"] });
});

test("what moves along with the steps is no reason to stay", () => {
  for (const marked of [
    'actions:\n  - «wait_template: "{{ x }}"\n  - delay: "{{ wait.remaining }}"»\n',
    'actions:\n  - «variables:\n      a: 1\n  - delay: "{{ a }}"»\n',
    'actions:\n  - «repeat:\n      count: 2\n      sequence:\n        - delay: "{{ repeat.index }}"»\n',
    // The step after them has a wait of its own.
    'actions:\n  - «wait_template: "{{ x }}"»\n  - wait_template: "{{ y }}"\n  - delay: "{{ wait.remaining }}"\n',
    'actions:\n  - «delay: "{% set x = 1 %}{{ x }} trigger {{ y.trigger }}"»\n',
  ])
    assert.deepEqual(plan(marked).plan, { inputs: [] });
});

test("what cannot come along is told in the order it was declared in", () => {
  const { plan: result } = plan(
    `actions:
  - wait_template: "{{ x }}"
  - «delay: "{{ wait.remaining }} {{ trigger.id }} {{ this.state }}"»
`,
  );
  assert.deepEqual(result, {
    names: ["this", "trigger", "wait"],
    why: "runtime",
  });
});

test("every template only looks for the names in it", () => {
  // Counts the names that are gathered along the way.
  const gathered = (steps: number) => {
    const spy = mock.method(Map.prototype, "set");
    const { plan: result } = plan(
      "actions:\n" +
        Array.from(
          { length: steps },
          (_, index) =>
            `  - variables: {a_${index}: 1}\n  - delay: "{{ a_${index} }}"\n`,
        ).join("") +
        '  - «delay: "{{ a_0 }}"»\n',
    );
    spy.mock.restore();
    assert.deepEqual(result, { inputs: ["a_0"] });
    return spy.mock.callCount();
  };
  assert.ok(gathered(400) < 2.2 * gathered(200));
});
