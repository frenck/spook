import assert from "node:assert/strict";
import test from "node:test";
import { jinjaPosition } from "../../../src/editor/templates/template-position.ts";

import { argumentChoices } from "../../../src/editor/templates/arguments/choices.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { Callable } from "../../../src/editor/templates/template-functions.ts";

async function entityChoice(
  text: string,
  offset: number,
  functions: () => Promise<Callable[]>,
) {
  const position = jinjaPosition(text, offset);
  if (!position) return;
  const data = {
    functions,
    targets: async () => undefined,
    entities: async () => [{ id: "light.room", state: "on" }],
  } as HomeData;
  const candidates = await argumentChoices(
    { text, start: 0, current: () => true, data },
    position,
  );
  const match = candidates.find((item) => item.value === "light.room");
  if (match) return { ...position, insert: match.insert };
}

async function complete(draft: string) {
  const text = draft.replace("⌖", "");
  const span = await entityChoice(text, draft.indexOf("⌖"), async () => []);
  if (!span) return;
  return text.slice(0, span.start) + span.insert + text.slice(span.end);
}

test("complete the whole entity ID inside a Jinja argument without changing YAML quoting", async () => {
  for (const draft of [
    `value: "{{ states('light.⌖old') }}"`,
    `value: '{{ state_attr("light.⌖old", "color") }}'`,
    `value: '{{ is_state(''light.⌖old'', ''on'') }}'`,
    String.raw`value: "{{ is_state_attr(\"light.⌖old\", 'name', 'x') }}"`,
    `value: >-\r\n  👻 {% if has_value(\r\n    'light.⌖old') %}ok{% endif %}`,
    `value: |\n  {{ 'quoted }}' }} {{ states('light.⌖old') }}`,
    `value: "Status {{ states('light.⌖old`,
  ])
    assert.equal(
      await complete(draft),
      draft.replace("light.⌖old", "light.room"),
    );
});

test("offer suggestions immediately after the opening quote", async () => {
  const yaml = `value: "{{ states('⌖`;
  assert.equal(await complete(yaml), yaml.replace("⌖", "light.room"));
});

test("ignore comments, unrelated helpers, plain text, string contents and other arguments", async () => {
  for (const draft of [
    `# {{ states('⌖') }}`,
    `value: >- # {{ states('⌖') }}\n  abc`,
    `value: "states('⌖')"`,
    `value: "{# {{ states('⌖') }} #}"`,
    `value: |\n  {% raw %}{{ states('⌖') }}{% endraw %}`,
    `value: |\n  {{ "states('⌖')" }}`,
    `value: "{{ foo.states('⌖') }}"`,
    `value: "{{ custom_states('⌖') }}"`,
    `value: "{{ is_state('light.x', '⌖') }}"`,
    `value: "{{ true }} states('⌖')"`,
    `"{{ states('⌖') }}": value`,
  ])
    assert.equal(await complete(draft), undefined, draft);
});

function inspect(source: string) {
  const text = source.replace("⌖", "");
  const result = jinjaPosition(text, source.indexOf("⌖"));
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, replaced: text.slice(start, end) };
}

test("complete identifiers in expressions and statements, filters and tests", () => {
  for (const [source, kind] of [
    ["{{ sta⌖tes() }}", "function"],
    ["{% if sta⌖tes('sensor.hall') %}", "function"],
    ["{{ 1 | sta⌖tes }}", "filter"],
    ["{{ a is sta⌖tes }}", "test"],
    ["{{ a is not sta⌖tes }}", "test"],
  ])
    assert.deepEqual(inspect(`value: |\n  👻 ${source}`), {
      kind,
      replaced: "states",
    });
});

test("commas in nested calls, quoted strings, and collections leave the outer index intact", () => {
  const value = inspect(`value: >-
  {{ outer(inner(1, 'a, b'), [1,2], {'key':(0,1)},
     flag=true, next=fo⌖o) }}`);
  assert.equal(value?.call?.name, "outer");
  assert.equal(value?.call?.index, 4);
  assert.equal(value?.call?.keyword, "next");
  assert.deepEqual(value?.call?.used, ["flag"]);
  assert.equal(value?.call?.argumentStart, false);
  assert.equal(value?.replaced, "foo");
});

test("show active parameters in incomplete calls, filters and tests", () => {
  for (const [source, kind] of [
    ["{{ outer(fn(a, b⌖", "function"],
    ["{{ a | fn(42, b⌖", "filter"],
    ["{{ a is not fn(42, b⌖", "test"],
  ]) {
    const call = inspect('value: "' + source)?.call;
    assert.equal(call?.kind, kind);
    assert.equal(call?.name, "fn");
    assert.equal(call?.index, 1);
    assert.equal(call?.argumentStart, true);
  }
});

test("string arguments preserve original quote spans after decoding the YAML prefix", () => {
  for (const source of [
    `value: '{{ state_attr(''light.a'', ''br⌖ightness'') }}'`,
    String.raw`value: "{{ state_attr(\"light.a\", \"br⌖ightness\") }}"`,
    `value: |\r\n  👻 {{ state_attr("light.a", 'br⌖ightness') }}`,
  ]) {
    const value = inspect(source);
    assert.equal(value?.call?.firstArgument, "light.a");
    assert.equal(value?.call?.index, 1);
    assert.equal(value?.replaced, "brightness");
    assert.ok(value?.quote);
  }
});

test("ignore non-code regions, member names and unrelated string literals", () => {
  for (const source of [
    'value: "sta⌖"',
    'value: "{{ obj.sta⌖ }}"',
    "value: \"{{ 'sta⌖' }}\"",
    'value: "{# sta⌖ #}"',
    'value: "{% raw %}{{ sta⌖ }}{% endraw %}"',
    "value: test # {{ sta⌖ }}",
    'value: "{{ fn() }} sta⌖"',
    'value: |\n  {{ obj.method("sta⌖") }}',
  ])
    assert.equal(inspect(source), undefined, source);
});

test("an incomplete argument leaves trailing Jinja syntax and YAML intact", async () => {
  const yaml = "value: >-\n  {{ states('light.⌖) }}\nother: hello";
  assert.equal(await complete(yaml), yaml.replace("light.⌖", "light.room"));
});

test("integration helpers identify entity arguments by signature", async () => {
  for (const [args, expected] of [
    ["1, '⌖'", true],
    ["entity_id='⌖'", true],
    ["'⌖'", false],
  ] as const) {
    const yaml = `value: "{{ custom(${args}) }}"`;
    const span = await entityChoice(
      yaml.replace("⌖", ""),
      yaml.indexOf("⌖"),
      async () => [
        {
          name: "custom",
          kind: "function",
          parameters: [
            { name: "value", kind: "both", required: true },
            { name: "entity_id", kind: "both", required: false },
          ],
        },
      ],
    );
    assert.equal(Boolean(span), expected, args);
  }
});

test("attribute comparisons retain both literals and the quoted YAML value range", () => {
  const result = inspect(
    "value: '{{ is_state_attr(''light.hall'', ''effect'', ''ra⌖inbow'') }}'",
  );
  assert.equal(result?.call?.firstArgument, "light.hall");
  assert.equal(result?.call?.attribute, "effect");
  assert.equal(result?.replaced, "rainbow");
});

test("state lists keep YAML quote offsets and exclude nested expressions and subscripts", () => {
  const position = inspect(
    "value: '{{ is_state(''light.room'', [''on'', ''of⌖f'']) }}'",
  );
  assert.equal(position?.replaced, "off");
  assert.equal(position?.call?.index, 1);
  for (const raw of [
    "is_state('light.room', states['⌖'])",
    "is_state('light.room', [['⌖']])",
    "is_state('light.room', [key ~ '⌖'])",
    "is_state('light.room', other=['⌖'])",
    "is_state(entity, ['⌖'])",
    "state_attr('light.room', ['⌖'])",
    "'light.room' | is_state(['⌖'])",
  ])
    assert.equal(inspect(`value: "{{ ${raw} }}"`), undefined, raw);
});

test("comparison replacements preserve YAML quoting and skip unrelated literals", () => {
  const match = inspect(
    "value: '{{ states(''select.mode'') in [''Ni⌖ght''] }}'",
  );
  assert.equal(match?.replaced, "Night");
  assert.equal(match?.yamlQuote, "'");
  for (const expression of [
    "other.states('select.mode') == '⌖'",
    "states(entity) == '⌖'",
    "states('select.mode') | lower == '⌖'",
    "states('select.mode') in [['⌖']]",
    "states('select.mode') in [prefix ~ '⌖']",
    "states('select.mode') in ['Night'] and '⌖'",
    "state_attr('climate.hall', name) == '⌖'",
  ])
    assert.equal(
      inspect('value: "{{ ' + expression + ' }}"'),
      undefined,
      expression,
    );
});

test("expand uses the enclosing parameter and YAML offsets only for direct list items", () => {
  const item = inspect(
    "value: '{{ expand(''group.house'', [''light.ha⌖ll'', ''switch.desk'']) }}'",
  );
  assert.equal(item?.replaced, "light.hall");
  assert.equal(item?.call?.name, "expand");
  assert.equal(item?.call?.index, 1);
  assert.equal(
    inspect("value: \"{{ expand(['light.hall', 'light.⌖")?.replaced,
    "light.",
  );
  for (const expression of [
    "other.expand(['⌖'])",
    "expand(items['⌖'])",
    "expand(args=['⌖'])",
    "expand([prefix ~ '⌖'])",
    "expand(['⌖' ~ suffix])",
    "items is expand(['⌖'])",
    "other(['⌖'])",
  ])
    assert.equal(
      inspect('value: "{{ ' + expression + ' }}"'),
      undefined,
      expression,
    );
});

test("an unclosed entity quote never consumes another call", async () => {
  const source = `value: >-
  {{ states('light.⌖old) }} {{ states('sensor.other') }}`;
  assert.equal(
    await complete(source),
    source.replace("light.⌖old", "light.room"),
  );
});

test("secret and input names never supply a Jinja position", () => {
  for (const tag of ["!secret", "!input"])
    assert.equal(
      inspect(`value: ${tag} "{{ sta⌖tes('sensor.one') }}"`),
      undefined,
    );
});

test("decline deeply nested incomplete expressions", () => {
  assert.equal(
    inspect("value: |-\n  {{ " + "[".repeat(16000) + "sta⌖"),
    undefined,
  );
});

test("with bindings and assignments have block scope", () => {
  const start = `{%- with message="a, trigger=foo", nested=call(x, states=1), trigger={} -%}{% set hello${" ".repeat(16000)}= 1 %}`;
  const inside = inspect(`value: >-\n  ${start}{{ he⌖llo }}`);
  assert.deepEqual(
    [...inside!.locals!.keys()],
    ["message", "nested", "trigger", "hello"],
  );
  const outside = inspect(`value: >-\n  ${start}{% endwith %}{{ he⌖llo }}`);
  assert.equal(outside?.locals, undefined);
});
