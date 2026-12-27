import assert from "node:assert/strict";
import test from "node:test";

import {
  doesTheSame,
  filledIn,
} from "../../../../src/editor/blueprints/make/proof.ts";
import { make } from "./making.ts";

const { source, made } = make(`alias: Hall
variables: {on_now: "{{ is_state('light.hall', 'on') }}"}
triggers:
  - trigger: state
    entity_id: light.hall
actions:
  - action: test.do
    enabled: "{{ is_state('light.hall', 'on') }}"
    data: {message: "{{ states('light.hall') }}"}
`);
type Config = Record<string, unknown>;
const filled = () => structuredClone(filledIn(source, made)) as Config;

test("sees that a blueprint does the same", () => {
  assert.ok(doesTheSame(source, made, filled()));
  // Home Assistant gives settings their newer names.
  const { triggers, ...rest } = filled();
  assert.ok(doesTheSame(source, made, { ...rest, trigger: triggers }));
});

test("sees every other thing that a blueprint does", () => {
  const actions = (step: Config) => ({
    ...filled(),
    actions: [{ ...(filled().actions as Config[])[0], ...step }],
  });
  const others: Config[] = [
    { ...filled(), mode: "restart" },
    { ...filled(), triggers: [] },
    // Without its variable, or after what needs it.
    { ...filled(), variables: { on_now: "{{ is_state(light, 'on') }}" } },
    {
      ...filled(),
      variables: {
        on_now: "{{ is_state(light, 'on') }}",
        light: "light.hall",
      },
    },
    { ...filled(), variables: { light: "light.stairs" } },
    actions({ data: { message: "{{ states(lamp) }}" } }),
    actions({ data: { message: "{{ states('light.stairs') }}" } }),
    // There are no variables yet when Home Assistant looks at this.
    actions({ enabled: "{{ is_state(light, 'on') }}" }),
  ];
  for (const other of others)
    assert.ok(!doesTheSame(source, made, other), JSON.stringify(other));
});

test("cannot fill in a blueprint without all of its values", () => {
  assert.equal(filledIn(source, { ...made, values: {} }), undefined);
  assert.equal(filledIn(source, { ...made, text: "a: [" }), undefined);
});
