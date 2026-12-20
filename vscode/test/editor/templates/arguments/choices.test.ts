import assert from "node:assert/strict";
import test from "node:test";
import { homeData } from "../../../../src/editor/home/home-data.ts";
import { argumentChoices } from "../../../../src/editor/templates/arguments/choices.ts";
import { jinjaPosition } from "../../../../src/editor/templates/template-position.ts";
import { templateHover } from "../../../../src/editor/templates/template-hover.ts";

function fixture(extra: unknown[] = [], language?: string) {
  const requests: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        requests.push(type);
        switch (type) {
          case "frontend/get_translations":
            return {
              resources: {
                "component.select.entity_component._.state.Night": "Nacht",
              },
            } as T;
          case "spook/editor/target_registry":
            return {
              devices: [{ id: "d1", name: "Lamp", integrations: ["hue"] }],
              areas: [{ id: "office", name: "Jo's office" }],
              floors: [{ id: "down", name: "Downstairs" }],
              labels: [{ id: "garden", name: "Outdoor lights" }],
              entities: [],
            } as T;
          case "get_states":
            return [
              ...extra,
              {
                entity_id: "select.mode",
                state: "Night",
                attributes: {
                  friendly_name: "Evening mode",
                  options: ["Night", "Jo's day"],
                },
              },
            ] as T;
          case "config_entries/get":
            return [
              {
                entry_id: "abc",
                domain: "zha",
                title: "Jo's Zigbee",
                data: "private",
              },
              { entry_id: "def", domain: "zha", title: "Second bridge" },
              { entry_id: "bad entry", domain: "private", title: "Ignored" },
            ] as T;
          case "spook/editor/template_functions":
            return [
              {
                kind: "function",
                name: "area_name",
                description: "Find the area.",
                parameters: [
                  { name: "lookup_value", kind: "both", required: true },
                ],
              },
            ] as T;
          default:
            throw Error(type);
        }
      },
    },
    ["template.functions", "target.registry"],
    language,
  );
  function source(raw: string) {
    const text = "sequence:\n  - stop: >-\n      " + raw.replace("⌖", "");
    const offset = text.length - (raw.length - raw.indexOf("⌖") - 1);
    return {
      text,
      start: 87,
      kind: "script" as const,
      current: () => true,
      data,
      offset,
    };
  }
  async function choices(raw: string) {
    const section = source(raw);
    const position = jinjaPosition(section.text, section.offset);
    assert.ok(position, raw);
    return argumentChoices(section, position);
  }
  return { requests, choices, source };
}
test("a helper's actual argument determines which IDs and names to insert", async () => {
  const { choices } = fixture();
  assert.deepEqual(
    (await choices("{{ area_name('⌖') }}")).map((item) => item.value),
    ["office", "d1", "select.mode"],
  );
  assert.deepEqual(
    (await choices("{{ area_id('⌖') }}")).map((item) => item.insert),
    ["Jo\\'s office", "d1", "select.mode"],
  );
  assert.deepEqual(
    (await choices("{{ label_id('⌖') }}")).map((item) => item.value),
    ["Outdoor lights"],
  );
  assert.deepEqual(
    (await choices("{{ floor_areas(floor_id_or_name='⌖') }}")).map(
      (item) => item.value,
    ),
    ["down"],
  );
  assert.deepEqual(
    await choices("{% set area_name = false %}{{ area_name('⌖') }}"),
    [],
  );
});
test("configuration entries are lazy, deduplicated and never include private entry data", async () => {
  const { choices, requests } = fixture();
  assert.deepEqual(requests, []);
  const options = await choices("{{ integration_entities('⌖') }}");
  assert.deepEqual(
    options.map((x) => x.value),
    ["zha", "Jo's Zigbee", "Second bridge", "hue"],
  );
  const entries = await choices("{{ config_entry_attr('⌖', 'state') }}");
  assert.deepEqual(
    entries.map((x) => x.value),
    ["abc", "def"],
  );
  assert.doesNotMatch(JSON.stringify(entries), /private/);
  assert.equal(
    requests.filter((name) => name === "config_entries/get").length,
    1,
  );
});
test("attribute and comparison arguments follow function, test and filter syntax", async () => {
  const { choices } = fixture();
  for (const expression of [
    "{{ state_attr('select.mode', '⌖') }}",
    "{{ 'select.mode' | state_attr('⌖') }}",
    "{{ 'select.mode' is is_state_attr('⌖', 'x') }}",
  ])
    assert.ok(
      (await choices(expression)).some((item) => item.value === "options"),
      expression,
    );
  assert.ok(
    (await choices("{{ is_state('select.mode','⌖') }}")).some(
      (item) => item.insert === "Jo\\'s day",
    ),
  );
  assert.ok(
    (await choices("{{ device_attr(device,attr_name='⌖') }}")).some(
      (item) => item.value === "manufacturer",
    ),
  );
  assert.deepEqual(
    await choices("{{ state_attr('select.mode',state='⌖') }}"),
    [],
  );
  assert.deepEqual(
    await choices("{{ is_device_attr(device,'name','⌖') }}"),
    [],
  );
});
test("Jinja state choices show their source and translation while inserting literal states", async () => {
  const { choices } = fixture([], "nl");
  for (const expression of [
    "{{ is_state('select.mode', '⌖') }}",
    "{{ states('select.mode') == '⌖' }}",
  ]) {
    const items = await choices(expression);
    const night = items.find((item) => item.value === "Night");
    assert.ok(night);
    assert.equal(night.insert, "Night");
    assert.match(night.detail, /select\.mode/);
    assert.match(night.detail, /Nacht/);
    assert.match(night.detail, /current/i);
    const day = items.find((item) => item.value === "Jo's day");
    assert.ok(day);
    assert.equal(day.insert, "Jo\\'s day");
    assert.match(day.detail, /select\.mode/);
    assert.match(day.detail, /option/i);
  }
  const fields = await choices("{{ state_attr('select.mode', '⌖') }}");
  assert.equal(
    fields.find((item) => item.value === "options")?.detail,
    "select.mode",
  );
});

test("hover matches the argument or helper, respects the current source, and preserves offsets", async () => {
  const { source } = fixture();
  for (const [raw, title] of [
    ["{{ area_name('off⌖ice') }}", "Jo's office"],
    ["{{ are⌖a_name('office') }}", "area_name(lookup_value)"],
  ]) {
    const section = source(raw);
    const hover = await templateHover(section, section.offset);
    assert.equal(hover?.card.title, title);
    assert.equal(
      section.text.slice(hover!.start, hover!.end),
      title.startsWith("area_name") ? "area_name" : "office",
    );
    assert.equal(
      await templateHover({ ...section, current: () => false }, section.offset),
      undefined,
    );
  }
});

test("is_state_attr offers only advertised literal comparison values in functions and tests", async () => {
  const { choices, source } = fixture([
    {
      entity_id: "climate.hall",
      state: "heat",
      attributes: {
        fan_modes: ["auto", "Jo's mode", "auto"],
        hvac_modes: ["heat"],
        preset_modes: ["away"],
        token: "private",
      },
    },
  ]);
  for (const raw of [
    "{{ is_state_attr('climate.hall','fan_mode','⌖') }}",
    "{{ is_state_attr('climate.hall', name='fan_mode', value='⌖') }}",
    "{{ is_state_attr(name='fan_mode', entity_id='climate.hall', value='⌖') }}",
    "{{ 'climate.hall' is not is_state_attr('fan_mode','⌖') }}",
  ])
    assert.deepEqual(
      (await choices(raw)).map((item) => item.insert),
      ["auto", "Jo\\'s mode"],
      raw,
    );
  const section = source(
    "{{ is_state_attr('climate.hall','fan_mode','au⌖to') }}",
  );
  assert.equal(
    (await templateHover(section, section.offset))?.card.title,
    "auto",
  );
  for (const raw of [
    "{{ is_state_attr(entity,'fan_mode','⌖') }}",
    "{{ is_state_attr('climate.hall',attribute,'⌖') }}",
    "{{ is_state_attr('climate.hall','fan_mode' ~ extra,'⌖') }}",
    "{{ is_state_attr('climate.hall','token','⌖') }}",
    "{{ is_state_attr('climate.hall','hvac_mode','⌖') }}",
    "{{ is_state_attr('select.mode','option','⌖') }}",
    "{{ is_state_attr('climate.hall','fan_mode',other='⌖') }}",
    "{{ 'climate.hall' | is_state_attr('fan_mode','⌖') }}",
    "{% set is_state_attr = false %}{{ is_state_attr('climate.hall','fan_mode','⌖') }}",
  ])
    assert.deepEqual(await choices(raw), [], raw);
});

test("complete quoted states in is_state lists without advancing the call signature", async () => {
  const { choices, source } = fixture();
  for (const raw of [
    "{{ is_state('select.mode', ['⌖', 'other']) }}",
    "{{ is_state('select.mode', state=['other', '⌖']) }}",
    "{{ is_state(entity_id='select.mode', state=[other, '⌖']) }}",
    "{{ 'select.mode' is not is_state(['other', '⌖']) }}",
  ]) {
    const values = await choices(raw);
    assert.ok(
      values.some((item) => item.insert === "Jo\\'s day"),
      raw,
    );
  }
  const section = source("{{ is_state('select.mode', ['other', 'Ni⌖ght']) }}");
  assert.equal(
    (await templateHover(section, section.offset))?.card.title,
    "Night",
  );
  assert.deepEqual(
    await choices(
      "{% set is_state = false %}{{ is_state('select.mode', ['⌖']) }}",
    ),
    [],
  );
});

test("direct state and attribute comparisons complete quoted equality and membership values", async () => {
  const { choices, source } = fixture([
    {
      entity_id: "climate.hall",
      state: "heat",
      attributes: { fan_modes: ["auto", "high"], token: "private" },
    },
  ]);
  for (const raw of [
    "{{ states('select.mode') == '⌖' }}",
    "{% if states('select.mode') != '⌖' %}",
    "{{ states('select.mode') in ['Night', '⌖'] }}",
    "{{ states('select.mode') not in ('⌖', 'Night') }}",
  ])
    assert.ok(
      (await choices(raw)).some((item) => item.insert === "Jo\\'s day"),
      raw,
    );
  for (const raw of [
    "{{ state_attr('climate.hall', 'fan_mode') == '⌖' }}",
    "{{ ok and state_attr('climate.hall', 'fan_mode') not in ['auto', '⌖'] }}",
  ])
    assert.deepEqual(
      (await choices(raw)).map((item) => item.value),
      ["auto", "high"],
      raw,
    );
  for (const raw of [
    "{% set states = other %}{{ states('select.mode') == '⌖' }}",
    "{{ state_attr('climate.hall', 'token') == '⌖' }}",
  ])
    assert.deepEqual(await choices(raw), [], raw);
  const section = source("{{ states('select.mode') in ['Ni⌖ght'] }}");
  assert.equal(
    (await templateHover(section, section.offset))?.card.title,
    "Night",
  );
});

test("expand completes entity list items and suppresses literal siblings without hiding hover", async () => {
  const { choices, source } = fixture([
    { entity_id: "light.hall", state: "on", attributes: {} },
  ]);
  for (const raw of [
    "{{ expand(['select.mode', '⌖']) }}",
    "{{ expand('group.house', ['⌖', 'select.mode']) }}",
    "{{ group | expand(['select.mode', 'li⌖ght']) }}",
    "{{ expand([some_function('a', 'b'), 'select.mode', '⌖']) }}",
  ])
    assert.deepEqual(
      (await choices(raw)).map((item) => item.insert),
      ["light.hall"],
      raw,
    );
  const hover = source("{{ expand(['select.mode', 'select.mo⌖de']) }}");
  assert.ok(await templateHover(hover, hover.offset));
  assert.deepEqual(
    await choices("{% set expand = false %}{{ expand(['⌖']) }}"),
    [],
  );
  assert.ok(
    (await choices("{{ expand([states('select.mode'), '⌖']) }}")).some(
      (item) => item.value === "select.mode",
    ),
  );
});
