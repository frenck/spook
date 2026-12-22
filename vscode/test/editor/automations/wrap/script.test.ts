import assert from "node:assert/strict";
import test from "node:test";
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
    "a stop",
    "actions:\n  - «if: []\n    then:\n      - stop: Done»\n",
    { names: ["stop"], why: "stop" },
  ],
] as const)
  test("steps have to stay for " + name, () => {
    assert.deepEqual(plan(marked).plan, expected);
  });

test("what moves along with the steps is no reason to stay", () => {
  for (const marked of [
    'actions:\n  - «wait_template: "{{ x }}"\n  - delay: "{{ wait.remaining }}"»\n',
    'actions:\n  - «variables:\n      a: 1\n  - delay: "{{ a }}"»\n',
    'actions:\n  - «repeat:\n      count: 2\n      sequence:\n        - delay: "{{ repeat.index }}"»\n',
  ])
    assert.deepEqual(plan(marked).plan, { inputs: [] });
});
