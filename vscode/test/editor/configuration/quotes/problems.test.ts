import assert from "node:assert/strict";
import test from "node:test";

import { quoteProblems } from "../../../../src/editor/configuration/quotes/problems.ts";
import { fakeDocument } from "../../../document.ts";

// The words that get a warning, in a file that is all of this.
function found(
  text: string,
  area?: string,
  domain = area === "root" || area === "package" ? undefined : area,
) {
  const doc = fakeDocument(text);
  return quoteProblems(doc, area, domain).map(({ start, end, ...rest }) => ({
    word: text.slice(start, end),
    ...rest,
  }));
}
const words = (...args: Parameters<typeof found>) =>
  found(...args).map(({ word }) => word);

const hall = `- alias: Hall
  triggers:
    - trigger: state
      entity_id: light.hall
      from: Off
      to: [on, unavailable, "off"]
      for: 17:30
    - trigger: state
      entity_id: light.hall
      attribute: is_dimmed
      to: on
    - trigger: time
      at: 17:30
    - trigger: time
      at: 07:30
  conditions:
    - condition: state
      entity_id: light.hall
      state: no
    - condition: state
      entity_id: light.hall
      attribute: is_dimmed
      state: on
  actions:
    - action: light.turn_on
      enabled: yes
      data:
        effect: on
    - choose:
        - conditions:
            - condition: time
              after: 9:15
          sequence:
            - action: select.select_option
              data:
                option: off
`;

test("only a word that has to be text gets a warning", () => {
  assert.deepEqual(words(hall, "automation"), [
    "Off",
    "on",
    "17:30",
    "no",
    "9:15",
    "off",
  ]);
  assert.deepEqual(words(hall.replaceAll("\n", "\r\n"), "automation"), [
    "Off",
    "on",
    "17:30",
    "no",
    "9:15",
    "off",
  ]);
});

test("the message says what Home Assistant reads", () => {
  const messages = found(hall, "automation").map(({ message }) => message);
  assert.deepEqual(messages.slice(0, 3), [
    "Home Assistant reads this as false, not as the text Off.",
    "Home Assistant reads this as true, not as the text on.",
    "Home Assistant reads this as the number 1050, not as the text 17:30.",
  ]);
});

test("the quotes go around what somebody wrote", () => {
  assert.deepEqual(
    found(hall, "automation").map(({ text }) => text),
    ['"Off"', '"on"', '"17:30"', '"no"', '"9:15"', '"off"'],
  );
});

test("no state is true, so nobody guesses which one it is", () => {
  const [problem] = found(
    "- triggers:\n    - trigger: state\n      to: true\n",
    "automation",
  );
  assert.equal(problem.text, undefined);
  assert.match(problem.message, /reads this as true.*write "on" in quotes/);
});

test("the root of a configuration, a package and a template are read too", () => {
  const rows = `
  - triggers:
      - trigger: state
        to: on
`;
  for (const [text, area] of [
    [`automation:${rows}`, "root"],
    [`automation kitchen:${rows}`, "package"],
    [`template:${rows}    sensor: []\n`, "root"],
    [
      `homeassistant:\n  packages:\n    a:\n      input_text: {x: {initial: on}}`,
    ],
  ] as const)
    assert.deepEqual(words(text, area ?? "root"), ["on"], text);
});

test("a scene knows on and off, but not a number", () => {
  const scene = `- name: Evening
  entities:
    light.desk: on
    light.hall:
      state: off
    input_number.level: 5
    input_text.day: 2026-01-01
`;
  assert.deepEqual(words(scene, "scene", "fragment"), ["5", "2026-01-01"]);
  const script = `movie:
  sequence:
    - action: scene.apply
      data:
        entities:
          light.desk: on
          input_select.mode:
            state: 12:30
`;
  assert.deepEqual(words(script, "script"), ["12:30"]);
});

test("the options of a helper become another text, but a number does not", () => {
  const helper = "options: [on, 5, 010, idle]\ninitial: on\n";
  const named = "mode:\n  " + helper.replaceAll("\n", "\n  ");
  assert.deepEqual(words(named, "input_select", "fragment"), [
    "on",
    "010",
    "on",
  ]);
  assert.deepEqual(words(helper, "input_select:named", "fragment"), [
    "on",
    "010",
    "on",
  ]);
});

test("a card compares the exact text of a state", () => {
  const dashboard = `views:
  - cards:
      - type: tile
        visibility:
          - condition: state
            entity: light.hall
            state: on
          - condition: state
            entity: light.hall
            attribute: dimmed
            state_not: true
      - type: conditional
        conditions:
          - entity: light.hall
            state_not: off
        card:
          type: button
          show_name: on
`;
  const problems = found(dashboard, "dashboard", "fragment");
  assert.deepEqual(
    problems.map(({ word, text }) => [word, text]),
    [
      ["on", '"on"'],
      ["true", '"true"'],
      ["off", '"off"'],
    ],
  );
});

test("a tag, an anchor and a blueprint are left alone", () => {
  assert.deepEqual(
    words(
      `- triggers:
    - trigger: state
      from: &from on
      to: !secret on
- use_blueprint:
    path: hall.yaml
    input:
      to: on
`,
      "automation",
    ),
    [],
  );
  // Which section a file belongs to is not always known.
  assert.deepEqual(words("input_text: {x: {initial: on}}\n"), []);
});
