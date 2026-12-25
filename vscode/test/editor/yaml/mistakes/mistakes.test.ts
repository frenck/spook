import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { parsed } from "../../../../src/editor/yaml/mistakes/find.ts";
import type { Shape } from "../../../../src/editor/yaml/mistakes/fits.ts";
import {
  type Mistake,
  yamlMistakes,
} from "../../../../src/editor/yaml/mistakes/mistakes.ts";

function fixed(text: string, mistakes: Mistake[]) {
  const edits = mistakes.flatMap(({ fix }) => fix?.edits ?? []);
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce(
      (text, { start, end, text: next }) =>
        text.slice(0, start) + next + text.slice(end),
      text,
    );
}

// What somebody sees: the line, the message and what the fix says.
function seen(text: string, shape: Shape = "automation") {
  return yamlMistakes(text, shape).map(({ start, message, fix }) => [
    text.slice(0, start).split("\n").length,
    message,
    fix?.title,
  ]);
}

function check(
  wrong: string,
  right: string,
  expected: [number, string, string][],
  shape: Shape = "automation",
) {
  assert.deepEqual(seen(wrong, shape), expected);
  const result = fixed(wrong, yamlMistakes(wrong, shape));
  assert.equal(result, right);
  assert.deepEqual(yamlMistakes(result, shape), []);
}

const head = `triggers:
  - trigger: state
    entity_id: light.hall
actions:
`;

test("a space too many says where the line belongs, and its children move along", () => {
  check(
    `${head}  - action: light.turn_on
     target:
       entity_id: light.hall
`,
    `${head}  - action: light.turn_on
    target:
      entity_id: light.hall
`,
    [
      [
        6,
        "This line has 1 space too many. Line it up with “action”, at 4 spaces.",
        "Take away 1 space",
      ],
    ],
  );
});

test("a child that is right already stays where it is", () => {
  check(
    `${head}  - action: light.turn_on
     target:
      entity_id: light.hall
`,
    `${head}  - action: light.turn_on
    target:
      entity_id: light.hall
`,
    [
      [
        6,
        "This line has 1 space too many. Line it up with “action”, at 4 spaces.",
        "Take away 1 space",
      ],
    ],
  );
});

test("a space too few, also for the row of a list", () => {
  check(
    `${head}  - delay: 1
 - delay: 5
`,
    `${head}  - delay: 1
  - delay: 5
`,
    [
      [
        6,
        "This line has 1 space too few. It belongs under “actions”, at 2 spaces.",
        "Add 1 space",
      ],
    ],
  );
});

test("a dash gets its space, and so do the rows below it", () => {
  check(
    `triggers:
  -trigger: state
    entity_id: light.hall
  -trigger: time
    at: "17:30"
actions: []
`,
    `triggers:
  - trigger: state
    entity_id: light.hall
  - trigger: time
    at: "17:30"
actions: []
`,
    [
      [
        2,
        "Put a space after the dash. The same goes for 1 line below it.",
        "Add a space after the dash",
      ],
    ],
  );
  check(
    `${head}  - action: light.turn_on
    target:
      entity_id:
        - light.hall
        -light.desk
`,
    `${head}  - action: light.turn_on
    target:
      entity_id:
        - light.hall
        - light.desk
`,
    [[9, "Put a space after the dash.", "Add a space after the dash"]],
  );
});

test("a missing dash says what kind of row it starts", () => {
  const right = `${head}  - delay: 5
  - action: light.turn_on
    target:
      entity_id: light.hall
mode: single
`;
  const message: [number, string, string][] = [
    [6, "Start this action with a dash.", "Add the dash"],
  ];
  // Everything at the left, only the first line, or right below the last one.
  for (const wrong of [
    "  action: light.turn_on\n  target:\n    entity_id: light.hall\n",
    "  action: light.turn_on\n    target:\n      entity_id: light.hall\n",
  ])
    check(`${head}  - delay: 5\n${wrong}mode: single\n`, right, message);

  check(
    `${head}  - action: light.turn_on
    target:
      entity_id: light.hall
    action: light.turn_off
    target:
      entity_id: light.desk
`,
    `${head}  - action: light.turn_on
    target:
      entity_id: light.hall
  - action: light.turn_off
    target:
      entity_id: light.desk
`,
    [[8, "Start this action with a dash.", "Add the dash"]],
  );
  check(
    `triggers:
  trigger: state
    entity_id: light.hall
actions: []
`,
    `triggers:
  - trigger: state
    entity_id: light.hall
actions: []
`,
    [[2, "Start this trigger with a dash.", "Add the dash"]],
  );
});

test("a target that ended up next to its fields is not empty", () => {
  check(
    `${head}  - action: light.turn_on
    target:
    entity_id: light.hall
`,
    `${head}  - action: light.turn_on
    target:
      entity_id: light.hall
`,
    [
      [
        7,
        "This line has 2 spaces too few. It belongs under “target”, at 6 spaces.",
        "Add 2 spaces",
      ],
    ],
  );
  check(
    `${head}  - action: light.turn_on
    data:
    brightness: 5
    transition: 2
    enabled: true
`,
    `${head}  - action: light.turn_on
    data:
      brightness: 5
      transition: 2
    enabled: true
`,
    [
      [
        7,
        "This line has 2 spaces too few. It belongs under “data”, at 6 spaces. The same goes for 1 line below it.",
        "Add 2 spaces",
      ],
    ],
  );
  // An empty one with nothing below it that could be part of it is fine.
  assert.deepEqual(
    seen(`${head}  - action: light.turn_on\n    target:\n    enabled: true\n`),
    [],
  );
});

test("two sensible readings keep the message of the parser, without a fix", () => {
  const text = `${head}  - action: light.turn_on
    data:
      brightness: 5
     enabled: false
`;
  const [mistake, ...others] = yamlMistakes(text, "automation");
  assert.deepEqual(others, []);
  assert.equal(mistake.fix, undefined);
  assert.match(mistake.message, /start at the same column/);
});

test("without knowing what a file is, there is only the parser", () => {
  const text = "a:\n  - b: 1\n     c: 2\n";
  const [mistake] = yamlMistakes(text, undefined);
  assert.equal(mistake.fix, undefined);
});

test("two mistakes each have their own message and fix", () => {
  const wrong = `${head}  - action: light.turn_on
     target:
       entity_id: light.hall
  # The desk comes later.
  -delay: 5
`;
  check(
    wrong,
    `${head}  - action: light.turn_on
    target:
      entity_id: light.hall
  # The desk comes later.
  - delay: 5
`,
    [
      [
        6,
        "This line has 1 space too many. Line it up with “action”, at 4 spaces.",
        "Take away 1 space",
      ],
      [9, "Put a space after the dash.", "Add a space after the dash"],
    ],
  );
  // One fix leaves the other mistake as it is.
  const [first] = yamlMistakes(wrong, "automation");
  const [left, ...others] = seen(fixed(wrong, [first]));
  assert.deepEqual(others, []);
  assert.equal(left[1], "Put a space after the dash.");
});

test("line endings of Windows, a comment and a last line without its end stay", () => {
  check(
    `${head}  - delay: 1\n  # Wait\n   - delay: 5\n     # longer\n     enabled: true`.replaceAll(
      "\n",
      "\r\n",
    ),
    `${head}  - delay: 1\n  # Wait\n  - delay: 5\n    # longer\n    enabled: true`.replaceAll(
      "\n",
      "\r\n",
    ),
    [
      [
        7,
        "This line has 1 space too many. It belongs under “actions”, at 2 spaces.",
        "Take away 1 space",
      ],
    ],
  );
  check(
    `${head}  - delay: 1\n    enabled: true\n     alias: Wait`,
    `${head}  - delay: 1\n    enabled: true\n    alias: Wait`,
    [
      [
        7,
        "This line has 1 space too many. Line it up with “enabled”, at 4 spaces.",
        "Take away 1 space",
      ],
    ],
  );
});

test("the text of a template keeps every space it has", () => {
  const template = `      message: >-
          {% if true %}
             - oddly placed
          -x:  y
          {% endif %}
`;
  assert.deepEqual(
    seen(`${head}  - action: notify.notify\n    data:\n${template}`),
    [],
  );
  check(
    `${head}  - action: notify.notify\n    data:\n${template}   enabled: true\n`,
    `${head}  - action: notify.notify\n    data:\n${template}    enabled: true\n`,
    [
      [
        12,
        "This line has 1 space too few. Line it up with “data”, at 4 spaces.",
        "Add 1 space",
      ],
    ],
  );
  // When the template itself is off, nobody knows what was meant.
  const text = `${head}  - action: notify.notify
    data:
      message: >-
        {% if true %}
     yes
        {% endif %}
`;
  assert.ok(yamlMistakes(text, "automation").every(({ fix }) => !fix));
});

test("a tab and a quote that never ends keep the message of the parser", () => {
  for (const text of [
    `${head}  - action: light.turn_on\n\ttarget:\n      entity_id: light.hall\n`,
    `${head}  - action: "light.turn_on\n    enabled: true\n`,
  ]) {
    const mistakes = yamlMistakes(text, "automation");
    assert.ok(mistakes.length);
    assert.ok(mistakes.every(({ fix }) => !fix));
  }
});

test("a branch of choose, and a list in a list", () => {
  check(
    `${head}  - choose:
      - conditions:
          - condition: state
            entity_id: light.hall
             state: "on"
        sequence:
          - delay: 5
`,
    `${head}  - choose:
      - conditions:
          - condition: state
            entity_id: light.hall
            state: "on"
        sequence:
          - delay: 5
`,
    [
      [
        9,
        "This line has 1 space too many. Line it up with “entity_id”, at 12 spaces.",
        "Take away 1 space",
      ],
    ],
  );
  // Halfway between the two lists, so it can be a row of either one.
  const [mistake] = yamlMistakes(
    `${head}  - parallel:\n      - - delay: 1\n        - delay: 2\n       - delay: 3\n`,
    "automation",
  );
  assert.equal(mistake.fix, undefined);
});

test("scenes, scripts, dashboards, packages and the whole configuration", () => {
  const cases: [Shape, string, string, string][] = [
    [
      "scenes",
      '- name: Evening\n  entities:\n    light.hall: "on"\n     light.desk: "off"\n',
      '- name: Evening\n  entities:\n    light.hall: "on"\n    light.desk: "off"\n',
      "Line it up with “light.hall”, at 4 spaces.",
    ],
    [
      "scripts",
      "hall:\n  sequence:\n    - delay: 5\n     - delay: 6\n",
      "hall:\n  sequence:\n    - delay: 5\n    - delay: 6\n",
      "It belongs under “sequence”, at 4 spaces.",
    ],
    [
      "dashboard",
      "views:\n  - cards:\n      - type: vertical-stack\n        cards:\n          - type: tile\n            entity: light.hall\n           - type: tile\n             entity: light.desk\n",
      "views:\n  - cards:\n      - type: vertical-stack\n        cards:\n          - type: tile\n            entity: light.hall\n          - type: tile\n            entity: light.desk\n",
      "It belongs under “cards”, at 10 spaces.",
    ],
    [
      "configuration",
      "automation: !include automations.yaml\n script: !include scripts.yaml\n",
      "automation: !include automations.yaml\nscript: !include scripts.yaml\n",
      "It belongs at the beginning of the line.",
    ],
    [
      "package",
      "automation:\n  - alias: Hall\n    triggers: []\n     actions: []\n",
      "automation:\n  - alias: Hall\n    triggers: []\n    actions: []\n",
      "Line it up with “triggers”, at 4 spaces.",
    ],
  ];
  for (const [shape, wrong, right, belongs] of cases) {
    const line = wrong
      .split("\n")
      .findIndex((line, index) => line !== right.split("\n")[index]);
    check(
      wrong,
      right,
      [
        [
          line + 1,
          `This line has 1 space too many. ${belongs}`,
          "Take away 1 space",
        ],
      ],
      shape,
    );
  }
  const card = `views:
  - cards:
      - type: grid
        cards:
          - type: tile
            entity: light.hall
          type: tile
          entity: light.desk
`;
  assert.deepEqual(seen(card, "dashboard"), [
    [7, "Start this card with a dash.", "Add the dash"],
  ]);
});

test("a long dashboard says the same as a short one, and is not tried forever", () => {
  const cards = Array.from(
    { length: 3000 },
    (_, index) =>
      `      - type: tile\n        entity: light.lamp_${index}\n        name: Lamp\n`,
  );
  cards[1500] = cards[1500].replace("        name", "         name");
  const text = `views:\n  - cards:\n${cards.join("")}`;
  assert.deepEqual(seen(text, "dashboard"), [
    [
      4505,
      "This line has 1 space too many. Line it up with “entity”, at 8 spaces.",
      "Take away 1 space",
    ],
  ]);
});

// Whatever goes wrong with one line: the fix gives back what it was, or there
// is no fix at all. A wrong one is worse than none.
test("no fix ever makes something else of it", () => {
  const samples: [Shape, string][] = [
    [
      "automation",
      `alias: Hall
triggers:
  - trigger: state
    entity_id:
      - light.hall
      - light.desk
    to: "on"
  - trigger: time
    at: "17:30"
conditions:
  - condition: or
    conditions:
      - condition: state
        entity_id: light.hall
        state: "on"
actions:
  - choose:
      - conditions:
          - condition: trigger
            id: hall
        sequence:
          - action: light.turn_on
            target:
              area_id: hall
            data:
              brightness: 5
    default:
      - delay: 5
  - action: notify.notify
    data:
      title: Hall
      message: >-
        {{ states("light.hall") }}
          is on
    response_variable: sent
  - if:
      - condition: state
        entity_id: light.desk
        state: "on"
    then:
      - action: light.turn_off
        target:
          entity_id: light.desk
mode: single
`,
    ],
    [
      "dashboard",
      `title: Home
views:
  - title: Hall
    cards:
      - type: entities
        entities:
          - light.hall
          - entity: light.desk
            name: Desk
      - type: grid
        columns: 2
        cards:
          - type: tile
            entity: light.hall
            tap_action:
              action: perform-action
              perform_action: light.turn_on
              target:
                entity_id: light.hall
  - title: Desk
    sections:
      - type: grid
        cards:
          - type: tile
            entity: light.desk
`,
    ],
  ];

  let right = 0;
  for (const [shape, text] of samples) {
    const meant = JSON.stringify(parse(text));
    const lines = text.trimEnd().split("\n");
    for (const [index, line] of lines.entries()) {
      const content = line.trimStart();
      const wrong = [" " + line, "  " + line];
      if (line.startsWith(" ")) wrong.push(line.slice(1));
      if (line.startsWith("  ")) wrong.push(line.slice(2));
      if (content.startsWith("- "))
        wrong.push(line.replace("- ", ""), line.replace("- ", "-"));

      for (const other of wrong) {
        const broken = lines
          .map((line, at) => (at === index ? other : line) + "\n")
          .join("");
        const mistakes = yamlMistakes(broken, shape);
        if (!mistakes.length || mistakes.some(({ fix }) => !fix)) continue;
        const result = JSON.stringify(parse(fixed(broken, mistakes)));
        assert.equal(result, meant, broken);
        right++;
      }
    }
  }
  // Most of what goes wrong has a fix. This is no use when none of it has.
  assert.ok(right > 200, String(right));
});

test("only the first of many errors is worked out", () => {
  const row = "- triggers:\n\t- trigger: state\n\t\tentity_id: light.hall\n";
  const text = row.repeat(100);
  const doc = parsed(text);
  let looks = 0;
  doc.errors = doc.errors.map(
    (error) =>
      new Proxy(error, {
        get(target, name) {
          if (name === "pos") looks++;
          return Reflect.get(target, name) as unknown;
        },
      }),
  );
  const { length } = doc.errors;
  assert.ok(length > 100);

  assert.ok(yamlMistakes(text, "automations", doc).length);
  // Once to find the first one, and once to leave out what it caused.
  assert.ok(looks < 3 * length, `${looks} looks at ${length} errors`);
});

test("a mistake is found with any number of aliases beside it", () => {
  const steps = "  - delay: *wait\n";
  for (const count of [90, 120, 180]) {
    const text = `${head.replace("hall", "hall\n    for: &wait 5")}  - action: light.turn_on
     target:
       entity_id: light.hall
${steps.repeat(count)}`;
    assert.equal(seen(text)[0][0], 7);
  }
});

test("a mistake is found when an anchor is in another automation", () => {
  const text = `- triggers:
    - trigger: state
      entity_id: light.hall
      for: &wait 5
  actions: []
- id: "2"
  triggers: []
  actions:
    - action: light.turn_on
       target:
         entity_id: light.hall
    - delay: *wait
`;
  assert.equal(seen(text, "automations")[0][0], 10);
});
