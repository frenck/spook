import assert from "node:assert/strict";
import test from "node:test";

import {
  fixedValue,
  missingInput,
  namedValue,
  type Section,
  suggestedName,
} from "../../../../src/editor/scripts/inputs/plan.ts";

type Edits = { start: number; end: number; text: string }[] | undefined;

function apply(source: string, edits: Edits) {
  return edits?.reduce(
    (result, { start, end, text }) =>
      result.slice(0, start) + text + result.slice(end),
    source,
  );
}

// ¦ marks the cursor.
function named(marked: string, section: Section, name?: string) {
  const cursor = marked.indexOf("¦");
  const text = marked.replace("¦", "");
  const kind = /^ *(?:- )?sequence:/m.test(text) ? "script" : "automation";
  const found = fixedValue(text, kind, cursor);
  if (!found) return;
  const edits = namedValue(text, found, section, name ?? suggestedName(found));
  return apply(text, edits);
}

const script = `alias: Lamps
sequence:
  - action: light.turn_on
    target:
      entity_id: light.a
    data:
      brightness_pct: ¦50
  - delay: "00:05:00"
  - action: light.turn_on
    target:
      entity_id: light.b
    data:
      brightness_pct: 50
      transition: 50
`;

test("a fixed value becomes a script input with a default", () => {
  assert.equal(
    named(script, "fields"),
    `alias: Lamps
fields:
  brightness_pct:
    name: Brightness pct
    default: 50
    selector:
      number:
        mode: box
sequence:
  - action: light.turn_on
    target:
      entity_id: light.a
    data:
      brightness_pct: "{{ brightness_pct | default(50) }}"
  - delay: "00:05:00"
  - action: light.turn_on
    target:
      entity_id: light.b
    data:
      brightness_pct: "{{ brightness_pct | default(50) }}"
      transition: 50
`,
  );
});

test("the selector follows the value", () => {
  const lamp = script.replace("¦", "").replace("light.a", "li¦ght.a");
  assert.match(
    named(lamp, "fields")!,
    /light:\n {4}name: Light\n {4}default: light\.a\n {4}selector:\n {6}entity:\n {8}domain: light\n[\s\S]*entity_id: "{{ light \| default\('light\.a'\) }}"/,
  );
  const wait = script.replace("¦", "").replace('"00:', '"¦00:');
  assert.match(
    named(wait, "fields")!,
    /delay:\n {4}name: Delay\n {4}default: "00:05:00"\n {4}selector:\n {6}duration:\n/,
  );
});

test("a variable goes before the steps, or behind the others", () => {
  assert.match(
    named(script, "variables", "level")!,
    /^alias: Lamps\nvariables:\n {2}level: 50\nsequence:[\s\S]*pct: "{{ level }}"/,
  );
  const existing = "variables:\n  a: |\n    text\n\n" + script;
  assert.match(
    named(existing, "variables", "level")!,
    /^variables:\n {2}a: \|\n {4}text\n {2}level: 50\n\nalias/,
  );
  const empty = "variables: {}\n" + script;
  assert.match(
    named(empty, "variables", "level")!,
    /^variables:\n {2}level: 50/,
  );
});

test("a name that a template reads already is taken", () => {
  const names = (template: string) => {
    const text = `sequence:
  - action: notify.a
    data:
      message: hello
  - action: notify.b
    data:
      title: "${template}"
`;
    const found = fixedValue(text, "script", text.indexOf("hello"))!;
    return { name: suggestedName(found), taken: found.taken };
  };
  assert.equal(names("{{ message | default('bye') }}").name, "message_2");
  assert.equal(names("{% set x = message %}{{ x }}").name, "message_2");
  assert.equal(names("{{ x.message }} message").name, "message");
  assert.ok(names("{{ area_name('a') }}").taken.has("area_name"));
});

test("a section of a file keeps its own columns", () => {
  const text = `  actions:
    - action: a.b
      data:
        level: ¦5
`;
  assert.equal(
    named(text, "variables"),
    `  variables:
    level: 5
  actions:
    - action: a.b
      data:
        level: "{{ level }}"
`,
  );
});

test("what cannot be a name stays a value", () => {
  for (const value of ['"{{ a¦ }}"', "!secret ¦a", '"it\'s ¦"', "[a¦, b]"]) {
    const text = `sequence:\n  - action: a.b\n    data:\n      level: ${value}\n`;
    assert.equal(named(text, "fields"), undefined, value);
  }
  assert.equal(named("alias: ¦x\nsequence: []\n", "fields"), undefined);
});

function missing(marked: string) {
  const text = marked.replace("¦", "");
  const found = missingInput(text, "script", marked.indexOf("¦"));
  return apply(text, found?.edits);
}

test("a name nothing provides can become a script input", () => {
  const text = `fields:
  title:
    selector:
      text:
sequence:
  - action: a.b
    data:
      message: "{{ title }} {{ mes¦sage }}"
`;
  assert.match(
    missing(text)!,
    /text:\n {2}message:\n {4}name: Message\n {4}selector:\n {6}text:\nsequence:/,
  );
  assert.equal(
    missing(text.replace("¦", "").replace("{{ t", "{{ ¦t")),
    undefined,
  );
  for (const known of ["{{ st¦ates('a.b') }}", "{{ x.na¦me }}", "wo¦rd"])
    assert.equal(
      missing(`sequence:\n  - delay: "${known}"\n`),
      undefined,
      known,
    );
});
