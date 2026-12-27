import assert from "node:assert/strict";
import test from "node:test";

import type { CompletionSource } from "../../../../src/editor/completion/source.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import {
  memberCard,
  members,
} from "../../../../src/editor/templates/members/catalog.ts";
import { jinjaPosition } from "../../../../src/editor/templates/template-position.ts";

function expression(raw: string) {
  const text = raw.replace("⌖", "");
  const position = jinjaPosition(text, raw.indexOf("⌖"));
  return { text, position };
}

test("replace only a member inside nested calls and retain the enclosing signature", () => {
  for (const raw of [
    'message: "{{ helper(trigger.to_state.st⌖ate) }}"',
    "message: '{{ helper(''a'', trigger . to_state . st⌖ate) }}'",
    'message: "{{ helper(\\"a\\", trigger.to_state.st⌖ate) }}"',
    "message: >-\r\n  👻 {{ helper(trigger.to_state.st⌖ate) }}",
  ]) {
    const { position, text } = expression(raw);
    assert.ok(position);
    assert.deepEqual(position.path, ["trigger", "to_state"]);
    assert.equal(position.call?.name, "helper");
    assert.equal(text.slice(position.start, position.end), "state");
  }
});

test("dotted text is not always a Home Assistant expression", () => {
  for (const snippet of [
    "{{ obj.trigger.i⌖d }}",
    "{{ obj. trigger.i⌖d }}",
    "{{ x | trigger.i⌖d }}",
    "{{ x is not trigger.i⌖d }}",
    "{{ 'trigger.i⌖d' }}",
    "{# {{ trigger.i⌖d }} #}",
    "{% raw %}{{ trigger.i⌖d }}{% endraw %}",
    "{% set trigger = {} %}{{ trigger.i⌖d }}",
    "{% for trigger in xs %}{{ trigger.i⌖d }}{% endfor %}",
    "{% macro foo(states) %}{{ states.⌖ }}{% endmacro %}",
    "{{ loop.⌖ }}",
    "{{ 1.⌖ }}",
  ])
    assert.equal(
      expression("value: |-\n  " + snippet).position?.path,
      undefined,
      snippet,
    );
});

test("loop and assignment locals expire at the end of their Jinja scope", async () => {
  const prefix =
    "value: |-\n  {% set room = 'hall' %}{% for trigger in rooms %}{% set count = 1 %}";
  const inside = expression(prefix + "{{ loop.⌖ }}");
  assert.deepEqual(inside.position?.path, ["loop"]);
  assert.deepEqual(
    [...inside.position.locals!.keys()],
    ["room", "loop", "trigger", "count"],
  );
  const names = await members(
    { text: inside.text, start: 0, current: () => true },
    inside.position.start,
    ["loop"],
  );
  assert.ok(names.some((m) => m.name === "index0"));
  const after = expression(prefix + "{% endfor %}{{ trigger.⌖ }}");
  assert.deepEqual(after.position?.path, ["trigger"]);
  assert.deepEqual([...after.position.locals!.keys()], ["room"]);
});

test("live entity cards use a section-relative cursor and read the states once", async () => {
  let reads = 0;
  const source: CompletionSource = {
    text: 'sequence:\n  - stop: "{{ states.light.desk }}"',
    start: 120,
    kind: "script",
    current: () => true,
    data: {
      entities: async () => {
        reads++;
        return [{ id: "light.desk", state: "on", name: "Desk lamp" }];
      },
      targets: async () => undefined,
    } as Partial<HomeData> as HomeData,
  };
  const path = ["states", "light"];
  const choices = await members(source, source.text.indexOf("desk"), path);
  assert.equal(choices.length, 1);
  const card = memberCard(path, choices[0]);
  assert.equal(card.title, "Desk lamp");
  assert.equal(card.value, "on");
  source.text = "fields:\n  states: {}\n" + source.text;
  assert.deepEqual(
    await members(source, source.text.indexOf("desk"), path),
    [],
  );
  assert.equal(reads, 1);
});

test("trigger attribute suggestions are tied to the explicit trigger sources", async () => {
  const text =
    'triggers:\n  - trigger: state\n    entity_id: light.desk\nactions:\n  - stop: "{{ trigger.to_state.attributes.brightness }}"';
  const source: CompletionSource = {
    text,
    start: 0,
    kind: "automation",
    current: () => true,
    data: {
      entities: async () => [
        {
          id: "light.desk",
          state: "on",
          attributeNames: ["brightness", "items"],
        },
        { id: "light.other", state: "on", attributeNames: ["other"] },
      ],
    } as HomeData,
  };
  const choices = await members(source, text.indexOf("brightness"), [
    "trigger",
    "to_state",
    "attributes",
  ]);
  assert.deepEqual(
    choices.map((m) => m.name),
    ["brightness"],
  );
  assert.match(choices[0].description, /light\.desk/);
});

test("an entity after its domain shows where it is", async () => {
  const id = "light.hue_7";
  const data = {
    entities: async () => [{ id, name: "Ceiling", state: "on" }],
    targets: async () => ({
      lookup: () => ({ id, detail: "Kitchen", labelNames: ["Night light"] }),
    }),
  } as unknown as HomeData;
  const { text, position } = expression('message: "{{ states.light.⌖ }}"');
  const path = ["states", "light"];
  const source = { text, data } as CompletionSource;
  const [member] = await members(source, position!.start, path);
  const card = memberCard(path, member);
  assert.equal(card.title, "Ceiling");
  assert.equal(card.location, "Kitchen");
  assert.equal(card.labels, "Night light");
});
